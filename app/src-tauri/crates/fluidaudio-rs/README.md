# fluidaudio-rs (in-tree subset)

The speech-to-text and speaker diarization calls Murmur uses from
[FluidInference/fluidaudio-rs](https://github.com/FluidInference/fluidaudio-rs)
at `2d1083314104c812944b5150866d1e334db8eed7` (MIT), plus `decode_window` and
`transcribe_with_windows`. FluidAudio itself is not vendored: SwiftPM builds the
unmodified upstream tag pinned in `Package.resolved`.

FluidAudio cuts audio over 15 s into fixed windows but does not expose them. The
types it needs are internal, so `build.rs` passes `-enable-testing` and
`swift/WindowDecoder.swift` uses `@testable import FluidAudio`. The window
layout, merge and result steps in that file are ported from FluidAudio's private
`ChunkProcessor.swift`.

When bumping FluidAudio:

1. Compare `ChunkProcessor.swift` between the two tags and carry changes over.
2. Run the ignored `window_decode` tests, which compare the text with FluidAudio's own.
3. Update the version in `app/src-tauri/src/window_decode_tests.rs`.

If a FluidAudio release exposes window decoding, use that and delete this crate.
