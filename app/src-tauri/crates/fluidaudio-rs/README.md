# fluidaudio-rs (in-tree subset)

The speech-to-text and speaker diarization calls Murmur uses from
[FluidInference/fluidaudio-rs](https://github.com/FluidInference/fluidaudio-rs)
at `2d1083314104c812944b5150866d1e334db8eed7` (MIT), plus model selection, a
vocabulary and decoding ahead. FluidAudio itself is not vendored: SwiftPM builds
the unmodified upstream tag pinned in `Package.resolved`, using only its public
API.

SwiftPM also downloads FluidAudio's text normalization binary (94 MB), although
the traits in `Package.swift` leave it out of the build.

When bumping FluidAudio, run the ignored `window_decode` and
`coreml_transcription_integration` tests with the models installed.
