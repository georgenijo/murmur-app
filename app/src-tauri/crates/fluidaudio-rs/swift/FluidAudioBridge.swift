import Darwin
import FluidAudio
import Foundation

// The parts of fluidaudio-rs's bridge that Murmur uses (MIT, FluidInference).

enum BridgeError: Error {
    case notInitialized
    case noResult
    case unknownModel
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
    /// Windows decoded while the current recording was still growing.
    private var decodedAhead: BatchWindowReuseContext?
    fileprivate var diarizer: OfflineDiarizerManager?

    func initializeAsr(model: String) throws {
        let version: AsrModelVersion
        switch model {
        case "v3": version = .v3
        case "ultra": version = .ultra
        default: throw BridgeError.unknownModel
        }
        decodedAhead = nil
        manager = try blocking {
            let models = try await AsrModels.downloadAndLoad(version: version)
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

    /// Words the decoder should prefer in every later transcription. Empty turns it off.
    func setVocabulary(_ terms: [String]) throws {
        let manager = try ready()
        try blocking {
            await manager.setCustomVocabulary(terms.map { CustomVocabularyTerm(text: $0) })
        }
    }

    /// One-shot transcription. Each call starts with a fresh decoder state so one
    /// utterance never biases the next.
    func transcribe(
        _ samples: [Float], reuse: BatchWindowReuseContext? = nil
    ) throws -> ASRResult {
        let manager = try ready()
        return try blocking {
            var decoderState = try TdtDecoderState()
            return try await manager.transcribe(samples, decoderState: &decoderState, reuse: reuse)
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

    /// Decode the start of a recording that is still growing, keeping each finished
    /// window for `transcribeDecodedAhead`. `first` forgets the previous recording.
    func decodeAhead(_ samples: [Float], first: Bool) throws {
        if first { decodedAhead = BatchWindowReuseContext(maximumEntries: 32) }
        guard let decodedAhead else { throw BridgeError.noResult }
        _ = try transcribe(samples, reuse: decodedAhead)
    }

    /// `transcribe(samples)`, skipping windows `decodeAhead` decoded from identical
    /// audio. Returns how many were skipped.
    func transcribeDecodedAhead(_ samples: [Float]) throws -> (ASRResult, Int) {
        guard let reuse = decodedAhead else { return (try transcribe(samples), 0) }
        decodedAhead = nil
        let before = try blocking { await reuse.statistics().hits }
        let result = try transcribe(samples, reuse: reuse)
        return (result, try blocking { await reuse.statistics().hits } - before)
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
public func fluidaudio_initialize_asr(
    _ pointer: UnsafeMutableRawPointer, _ model: UnsafePointer<CChar>
) -> Int32 {
    do {
        try bridge(pointer).initializeAsr(model: String(cString: model))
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

/// `terms` holds one term per line.
@_cdecl("fluidaudio_set_vocabulary")
public func fluidaudio_set_vocabulary(
    _ pointer: UnsafeMutableRawPointer, _ terms: UnsafePointer<CChar>
) -> Int32 {
    do {
        let terms = String(cString: terms).split(separator: "\n").map(String.init)
        try bridge(pointer).setVocabulary(terms)
        return 0
    } catch {
        print("Set vocabulary error")
        return -1
    }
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

@_cdecl("fluidaudio_decode_ahead")
public func fluidaudio_decode_ahead(
    _ pointer: UnsafeMutableRawPointer,
    _ samples: UnsafePointer<Float>,
    _ sampleCount: Int,
    _ first: Int32
) -> Int32 {
    do {
        let samples = Array(UnsafeBufferPointer(start: samples, count: sampleCount))
        try bridge(pointer).decodeAhead(samples, first: first != 0)
        return 0
    } catch {
        print("Decode ahead error: \(error)")
        return -1
    }
}

@_cdecl("fluidaudio_transcribe_decoded_ahead")
public func fluidaudio_transcribe_decoded_ahead(
    _ pointer: UnsafeMutableRawPointer,
    _ samples: UnsafePointer<Float>,
    _ sampleCount: Int,
    _ outReused: UnsafeMutablePointer<Int>,
    _ outText: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>,
    _ outConfidence: UnsafeMutablePointer<Float>,
    _ outProcessingTime: UnsafeMutablePointer<Double>
) -> Int32 {
    do {
        let samples = Array(UnsafeBufferPointer(start: samples, count: sampleCount))
        let (result, reused) = try bridge(pointer).transcribeDecodedAhead(samples)
        outReused.pointee = reused
        write(result, outText, outConfidence, outProcessingTime)
        return 0
    } catch {
        print("Transcribe decoded ahead error: \(error)")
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
