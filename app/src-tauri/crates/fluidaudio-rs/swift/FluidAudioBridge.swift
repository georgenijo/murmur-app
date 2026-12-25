import Darwin
import FluidAudio
import Foundation

// The parts of fluidaudio-rs's bridge that Murmur uses (MIT, FluidInference).

enum BridgeError: Error {
    case notInitialized
    case noResult
    case badWindow
}

/// Runs `operation` to completion on the calling (non-Swift-concurrency) thread.
private func blocking<T>(_ operation: @escaping () async throws -> T) throws -> T {
    let semaphore = DispatchSemaphore(value: 0)
    var result: Result<T, Error>?
    Task {
        do {
            result = .success(try await operation())
        } catch {
            result = .failure(error)
        }
        semaphore.signal()
    }
    semaphore.wait()
    guard let result else { throw BridgeError.noResult }
    return try result.get()
}

final class Bridge {
    private var manager: AsrManager?
    fileprivate var diarizer: OfflineDiarizerManager?

    func initializeAsr() throws {
        manager = try blocking {
            let models = try await AsrModels.downloadAndLoad()
            let manager = AsrManager()
            try await manager.loadModels(models)
            return manager
        }
    }

    var isAsrAvailable: Bool { manager != nil }

    private func ready() throws -> AsrManager {
        guard let manager else { throw BridgeError.notInitialized }
        return manager
    }

    /// One-shot transcription. Each call starts with a fresh decoder state so one
    /// utterance never biases the next.
    func transcribe(_ samples: [Float]) throws -> ASRResult {
        let manager = try ready()
        return try blocking {
            var decoderState = try TdtDecoderState()
            return try await manager.transcribe(samples, decoderState: &decoderState)
        }
    }

    /// `transcribe(samples)` for an audio file, which FluidAudio reads from disk
    /// instead of holding it all in memory.
    func transcribe(path: String) throws -> ASRResult {
        let manager = try ready()
        return try blocking {
            var decoderState = try TdtDecoderState()
            return try await manager.transcribe(
                URL(fileURLWithPath: path), decoderState: &decoderState)
        }
    }

    func decodeWindow(index: Int, samples: [Float]) throws -> [WindowToken] {
        guard samples.count == WindowDecoder.inputCount(index: index) else {
            throw BridgeError.badWindow
        }
        let manager = try ready()
        return try blocking {
            try await WindowDecoder.decode(
                index: index, samples: samples, isLast: false, using: manager)
        }
    }

    /// `transcribe(samples)` with the first `cached.count` windows already decoded.
    func transcribe(
        _ samples: UnsafeBufferPointer<Float>, cached: [[WindowToken]]
    ) throws -> ASRResult {
        let manager = try ready()
        let started = Date()
        let windows = WindowDecoder.windows(total: samples.count)
        // The last window is decoded differently, so it is never cached.
        guard samples.count > ASRConstants.maxModelSamples, cached.count < windows.count else {
            throw BridgeError.badWindow
        }
        let rest = windows[cached.count...].map { ($0.index, Array(samples[$0.range]), $0.isLast) }
        return try blocking {
            let decoded = try await WindowDecoder.decodeAll(rest, using: manager)
            return await WindowDecoder.result(cached + decoded, started: started, using: manager)
        }
    }
}

extension Bridge {
    func initializeDiarization(threshold: Double) throws {
        diarizer = try blocking {
            var config = OfflineDiarizerConfig()
            config.clustering.threshold = threshold
            let manager = OfflineDiarizerManager(config: config)
            try await manager.prepareModels()
            return manager
        }
    }

    func diarize(path: String) throws -> DiarizationResult {
        guard let diarizer else { throw BridgeError.notInitialized }
        return try blocking { try await diarizer.process(URL(fileURLWithPath: path)) }
    }
}

// MARK: - C interface

private func bridge(_ pointer: UnsafeMutableRawPointer) -> Bridge {
    Unmanaged<Bridge>.fromOpaque(pointer).takeUnretainedValue()
}

@_cdecl("fluidaudio_bridge_create")
public func fluidaudio_bridge_create() -> UnsafeMutableRawPointer {
    Unmanaged.passRetained(Bridge()).toOpaque()
}

@_cdecl("fluidaudio_bridge_destroy")
public func fluidaudio_bridge_destroy(_ pointer: UnsafeMutableRawPointer) {
    Unmanaged<Bridge>.fromOpaque(pointer).release()
}

@_cdecl("fluidaudio_is_apple_silicon")
public func fluidaudio_is_apple_silicon() -> Int32 {
    SystemInfo.isAppleSilicon ? 1 : 0
}

@_cdecl("fluidaudio_initialize_asr")
public func fluidaudio_initialize_asr(_ pointer: UnsafeMutableRawPointer) -> Int32 {
    do {
        try bridge(pointer).initializeAsr()
        return 0
    } catch {
        print("ASR init error: \(error)")
        return -1
    }
}

@_cdecl("fluidaudio_is_asr_available")
public func fluidaudio_is_asr_available(_ pointer: UnsafeMutableRawPointer) -> Int32 {
    bridge(pointer).isAsrAvailable ? 1 : 0
}

private func write(
    _ result: ASRResult,
    _ outText: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>,
    _ outConfidence: UnsafeMutablePointer<Float>,
    _ outProcessingTime: UnsafeMutablePointer<Double>
) {
    outText.pointee = strdup(result.text)
    outConfidence.pointee = result.confidence
    outProcessingTime.pointee = result.processingTime
}

@_cdecl("fluidaudio_transcribe_samples")
public func fluidaudio_transcribe_samples(
    _ pointer: UnsafeMutableRawPointer,
    _ samples: UnsafePointer<Float>,
    _ sampleCount: Int,
    _ outText: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>,
    _ outConfidence: UnsafeMutablePointer<Float>,
    _ outProcessingTime: UnsafeMutablePointer<Double>
) -> Int32 {
    do {
        let samples = Array(UnsafeBufferPointer(start: samples, count: sampleCount))
        write(try bridge(pointer).transcribe(samples), outText, outConfidence, outProcessingTime)
        return 0
    } catch {
        print("Transcribe samples error: \(error)")
        return -1
    }
}

@_cdecl("fluidaudio_transcribe_file")
public func fluidaudio_transcribe_file(
    _ pointer: UnsafeMutableRawPointer,
    _ path: UnsafePointer<CChar>,
    _ outText: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>,
    _ outConfidence: UnsafeMutablePointer<Float>,
    _ outProcessingTime: UnsafeMutablePointer<Double>
) -> Int32 {
    do {
        let result = try bridge(pointer).transcribe(path: String(cString: path))
        write(result, outText, outConfidence, outProcessingTime)
        return 0
    } catch {
        print("Transcribe file error")
        return -1
    }
}

/// Four `Int32`s per token: id, frame, confidence bits, duration. The caller
/// frees `outTokens` with `fluidaudio_free`.
@_cdecl("fluidaudio_decode_window")
public func fluidaudio_decode_window(
    _ pointer: UnsafeMutableRawPointer,
    _ index: Int,
    _ samples: UnsafePointer<Float>,
    _ sampleCount: Int,
    _ outTokens: UnsafeMutablePointer<UnsafeMutablePointer<Int32>?>,
    _ outTokenCount: UnsafeMutablePointer<Int>
) -> Int32 {
    do {
        let samples = Array(UnsafeBufferPointer(start: samples, count: sampleCount))
        let tokens = try bridge(pointer).decodeWindow(index: index, samples: samples)
        let words = tokens.flatMap {
            [
                Int32($0.token), Int32($0.timestamp), Int32(bitPattern: $0.confidence.bitPattern),
                Int32($0.duration),
            ]
        }
        let bytes = max(words.count, 1) * MemoryLayout<Int32>.stride
        guard let buffer = malloc(bytes)?.assumingMemoryBound(to: Int32.self) else { return -1 }
        words.withUnsafeBufferPointer { source in
            if let base = source.baseAddress { buffer.update(from: base, count: source.count) }
        }
        outTokens.pointee = buffer
        outTokenCount.pointee = tokens.count
        return 0
    } catch {
        print("Decode window error: \(error)")
        return -1
    }
}

/// `tokens` holds the windows back to back; `tokenCounts` has one entry per window.
@_cdecl("fluidaudio_transcribe_with_windows")
public func fluidaudio_transcribe_with_windows(
    _ pointer: UnsafeMutableRawPointer,
    _ samples: UnsafePointer<Float>,
    _ sampleCount: Int,
    _ tokens: UnsafePointer<Int32>,
    _ tokenCounts: UnsafePointer<Int>,
    _ windowCount: Int,
    _ outText: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>,
    _ outConfidence: UnsafeMutablePointer<Float>,
    _ outProcessingTime: UnsafeMutablePointer<Double>
) -> Int32 {
    var word = tokens
    let cached: [[WindowToken]] = (0..<windowCount).map { window in
        (0..<tokenCounts[window]).map { _ in
            defer { word += 4 }
            return (
                token: Int(word[0]), timestamp: Int(word[1]),
                confidence: Float(bitPattern: UInt32(bitPattern: word[2])), duration: Int(word[3])
            )
        }
    }
    do {
        let samples = UnsafeBufferPointer(start: samples, count: sampleCount)
        let result = try bridge(pointer).transcribe(samples, cached: cached)
        write(result, outText, outConfidence, outProcessingTime)
        return 0
    } catch {
        print("Transcribe with windows error: \(error)")
        return -1
    }
}

@_cdecl("fluidaudio_initialize_diarization")
public func fluidaudio_initialize_diarization(
    _ pointer: UnsafeMutableRawPointer, _ threshold: Double
) -> Int32 {
    do {
        try bridge(pointer).initializeDiarization(threshold: threshold)
        return 0
    } catch {
        print("Diarization init error: \(error)")
        return -1
    }
}

/// Calls `emit` with `context`, the speaker, start, end and quality of each segment.
@_cdecl("fluidaudio_diarize_file")
public func fluidaudio_diarize_file(
    _ pointer: UnsafeMutableRawPointer,
    _ path: UnsafePointer<CChar>,
    _ context: UnsafeMutableRawPointer,
    _ emit: @convention(c) (
        UnsafeMutableRawPointer, UnsafePointer<CChar>, Float, Float, Float
    ) -> Void
) -> Int32 {
    do {
        for segment in try bridge(pointer).diarize(path: String(cString: path)).segments {
            segment.speakerId.withCString {
                emit(
                    context, $0, segment.startTimeSeconds, segment.endTimeSeconds,
                    segment.qualityScore)
            }
        }
        return 0
    } catch {
        print("Diarize error: \(error)")
        return -1
    }
}

@_cdecl("fluidaudio_free")
public func fluidaudio_free(_ pointer: UnsafeMutableRawPointer?) {
    free(pointer)
}
