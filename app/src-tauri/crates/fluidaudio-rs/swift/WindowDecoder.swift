import Foundation

@testable import FluidAudio

// Decodes FluidAudio's long-audio windows one at a time.
//
// Ported from FluidAudio 0.14.1
// `ASR/Parakeet/SlidingWindow/TDT/ChunkProcessor.swift` (Apache-2.0,
// FluidInference), whose window functions are private. `layout`, `decode` and
// `result` follow its `process` and `transcribeChunk`; everything from
// `mergeChunks` down is unchanged apart from being static. The text must equal
// `AsrManager.transcribe` exactly: see README.md before bumping FluidAudio.

typealias WindowToken = (token: Int, timestamp: Int, confidence: Float, duration: Int)

enum WindowDecoder {
    struct Window {
        let index: Int
        /// The window's samples, starting with its left context.
        let range: Range<Int>
        let isLast: Bool
    }

    private struct IndexedToken {
        let index: Int
        let token: WindowToken
        let start: Double
        let end: Double
    }

    private static let frame = ASRConstants.samplesPerEncoderFrame
    private static let overlapSeconds: Double = 2.0
    /// One frame of the previous window, for a stable mel spectrogram.
    private static let contextSamples = frame
    private static let chunkSamples =
        (ASRConstants.maxModelSamples - contextSamples - ASRConstants.melHopSize) / frame * frame
    private static let strideSamples =
        chunkSamples - Int(overlapSeconds * Double(ASRConstants.sampleRate)) / frame * frame

    private static func context(index: Int) -> Int { index > 0 ? contextSamples : 0 }

    /// Samples a window that is not the last one is decoded from.
    static func inputCount(index: Int) -> Int { context(index: index) + chunkSamples }

    static func windows(total: Int) -> [Window] {
        var windows: [Window] = []
        var start = 0
        while start < total {
            let isLast = start + chunkSamples >= total
            let end = isLast ? total : start + chunkSamples
            let index = windows.count
            windows.append(
                Window(index: index, range: (start - context(index: index))..<end, isLast: isLast))
            if isLast { break }
            start += strideSamples
        }
        return windows
    }

    static func decode(
        index: Int, samples: [Float], isLast: Bool, using manager: AsrManager
    ) async throws -> [WindowToken] {
        var decoderState = TdtDecoderState.make(decoderLayers: await manager.decoderLayerCount)
        decoderState.reset()
        let context = context(index: index)
        let (hypothesis, encoderSequenceLength) = try await manager.executeMLInferenceWithTimings(
            manager.padAudioIfNeeded(samples, targetLength: ASRConstants.maxModelSamples),
            originalLength: samples.count,
            actualAudioFrames: ASRConstants.calculateEncoderFrames(from: samples.count - context),
            decoderState: &decoderState,
            contextFrameAdjustment: context / frame,
            isLastChunk: isLast,
            globalFrameOffset: index * strideSamples / frame
        )
        if hypothesis.isEmpty || encoderSequenceLength == 0 { return [] }

        let tokens = hypothesis.ySequence
        guard
            tokens.count == hypothesis.timestamps.count
                && tokens.count == hypothesis.tokenConfidences.count
        else {
            throw ASRError.processingFailed("Token, timestamp, and confidence arrays are misaligned")
        }
        let durations =
            hypothesis.tokenDurations.count == tokens.count
            ? hypothesis.tokenDurations : Array(repeating: 0, count: tokens.count)
        return tokens.indices.map {
            (
                token: tokens[$0], timestamp: hypothesis.timestamps[$0],
                confidence: hypothesis.tokenConfidences[$0], duration: durations[$0]
            )
        }
    }

    /// Decodes `windows` with as many workers as FluidAudio uses for a long clip.
    static func decodeAll(
        _ windows: [(index: Int, samples: [Float], isLast: Bool)], using manager: AsrManager
    ) async throws -> [[WindowToken]] {
        let workerCount = min(windows.count, await manager.parallelChunkConcurrency)
        var workers = [manager]
        while workers.count < workerCount, let clone = await manager.makeWorkerClone() {
            workers.append(clone)
        }
        let stride = workers.count
        return try await withThrowingTaskGroup(of: [(Int, [WindowToken])].self) { group in
            for (offset, worker) in workers.enumerated() {
                group.addTask {
                    var decoded: [(Int, [WindowToken])] = []
                    for position in Swift.stride(from: offset, to: windows.count, by: stride) {
                        let window = windows[position]
                        let tokens = try await decode(
                            index: window.index, samples: window.samples, isLast: window.isLast,
                            using: worker)
                        decoded.append((position, tokens))
                    }
                    return decoded
                }
            }
            var outputs = [[WindowToken]](repeating: [], count: windows.count)
            for try await decoded in group {
                for (position, tokens) in decoded { outputs[position] = tokens }
            }
            return outputs
        }
    }

    static func result(
        _ outputs: [[WindowToken]], started: Date, using manager: AsrManager
    ) async -> ASRResult {
        var merged = outputs.first ?? []
        for window in outputs.dropFirst() {
            merged = mergeChunks(merged, window)
        }
        if merged.count > 1 {
            merged.sort { $0.timestamp < $1.timestamp }
        }
        return await manager.processTranscriptionResult(
            tokenIds: merged.map { $0.token },
            timestamps: merged.map { $0.timestamp },
            confidences: merged.map { $0.confidence },
            tokenDurations: merged.map { $0.duration },
            encoderSequenceLength: 0,
            audioSamples: [],
            processingTime: Date().timeIntervalSince(started)
        )
    }

    private static func mergeChunks(
        _ left: [WindowToken],
        _ right: [WindowToken]
    ) -> [WindowToken] {
        if left.isEmpty { return right }
        if right.isEmpty { return left }

        let frameDuration = ASRConstants.secondsPerEncoderFrame
        let overlapDuration = overlapSeconds
        let halfOverlapWindow = overlapDuration / 2

        func startTime(of token: WindowToken) -> Double {
            Double(token.timestamp) * frameDuration
        }

        func endTime(of token: WindowToken) -> Double {
            startTime(of: token) + frameDuration
        }

        let leftEndTime = endTime(of: left.last!)
        let rightStartTime = startTime(of: right.first!)

        if leftEndTime <= rightStartTime {
            return left + right
        }

        let overlapLeft: [IndexedToken] = left.enumerated().compactMap { offset, token in
            let start = startTime(of: token)
            let end = start + frameDuration
            guard end > rightStartTime - overlapDuration else { return nil }
            return IndexedToken(index: offset, token: token, start: start, end: end)
        }

        let overlapRight: [IndexedToken] = right.enumerated().compactMap { offset, token in
            let start = startTime(of: token)
            guard start < leftEndTime + overlapDuration else { return nil }
            return IndexedToken(index: offset, token: token, start: start, end: start + frameDuration)
        }

        guard overlapLeft.count >= 2 && overlapRight.count >= 2 else {
            return mergeByMidpoint(
                left: left, right: right, leftEndTime: leftEndTime, rightStartTime: rightStartTime,
                frameDuration: frameDuration)
        }

        let minimumPairs = max(overlapLeft.count / 2, 1)

        // EXTRACTED: Contiguous matching using SequenceMatcher
        let timeTolerantMatcher: (IndexedToken, IndexedToken) -> Bool = { l, r in
            tokensMatch(l, r, tolerance: halfOverlapWindow)
        }

        let contiguousMatches = SequenceMatcher.findContiguousMatches(
            left: overlapLeft,
            right: overlapRight,
            matcher: timeTolerantMatcher
        )

        // Convert SequenceMatch results to index pairs
        let contiguousPairs = contiguousMatches.map { ($0.leftStartIndex, $0.rightStartIndex) }

        if contiguousPairs.count >= minimumPairs {
            return mergeUsingMatches(
                matches: contiguousPairs,
                overlapLeft: overlapLeft,
                overlapRight: overlapRight,
                left: left,
                right: right
            )
        }

        // EXTRACTED: LCS fallback using SequenceMatcher
        let lcsMatches = SequenceMatcher.findLongestCommonSubsequence(
            left: overlapLeft,
            right: overlapRight,
            matcher: timeTolerantMatcher
        )

        guard !lcsMatches.isEmpty else {
            return mergeByMidpoint(
                left: left, right: right, leftEndTime: leftEndTime, rightStartTime: rightStartTime,
                frameDuration: frameDuration)
        }

        // Map LCS matches directly to pairs (no consolidation)
        // mergeUsingMatches requires one pair per matched element to function correctly
        let lcsPairs = lcsMatches.map { ($0.leftStartIndex, $0.rightStartIndex) }

        return mergeUsingMatches(
            matches: lcsPairs,
            overlapLeft: overlapLeft,
            overlapRight: overlapRight,
            left: left,
            right: right
        )
    }

    private static func tokensMatch(_ left: IndexedToken, _ right: IndexedToken, tolerance: Double) -> Bool {
        guard left.token.token == right.token.token else { return false }
        let timeDifference = abs(left.start - right.start)
        return timeDifference < tolerance
    }

    private static func mergeUsingMatches(
        matches: [(Int, Int)],
        overlapLeft: [IndexedToken],
        overlapRight: [IndexedToken],
        left: [WindowToken],
        right: [WindowToken]
    ) -> [WindowToken] {
        let leftIndices = matches.map { overlapLeft[$0.0].index }
        let rightIndices = matches.map { overlapRight[$0.1].index }

        var result: [WindowToken] = []

        if let firstLeft = leftIndices.first, firstLeft > 0 {
            result.append(contentsOf: left[..<firstLeft])
        }

        for idx in 0..<matches.count {
            let leftIndex = leftIndices[idx]
            let rightIndex = rightIndices[idx]

            result.append(left[leftIndex])

            guard idx < matches.count - 1 else { continue }

            let nextLeftIndex = leftIndices[idx + 1]
            let nextRightIndex = rightIndices[idx + 1]

            let gapLeft = nextLeftIndex > leftIndex + 1 ? Array(left[(leftIndex + 1)..<nextLeftIndex]) : []
            let gapRight = nextRightIndex > rightIndex + 1 ? Array(right[(rightIndex + 1)..<nextRightIndex]) : []

            if gapRight.count > gapLeft.count {
                result.append(contentsOf: gapRight)
            } else {
                result.append(contentsOf: gapLeft)
            }
        }

        if let lastRight = rightIndices.last, lastRight + 1 < right.count {
            result.append(contentsOf: right[(lastRight + 1)...])
        }

        return result
    }

    private static func mergeByMidpoint(
        left: [WindowToken],
        right: [WindowToken],
        leftEndTime: Double,
        rightStartTime: Double,
        frameDuration: Double
    ) -> [WindowToken] {
        let cutoff = (leftEndTime + rightStartTime) / 2
        let trimmedLeft = left.filter { Double($0.timestamp) * frameDuration < cutoff }
        let trimmedRight = right.filter { Double($0.timestamp) * frameDuration >= cutoff }
        return trimmedLeft + trimmedRight
    }
}
