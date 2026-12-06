Inputs found by the importer robustness soak (`src/audio_decode_robustness_tests.rs`),
one per distinct failure site in symphonia 0.5.5. Each is a mutation of a
synthetic seed in the parent directory (macOS `say` output or a hound-written
tone); none holds recorded audio.

The file name is the crate, source file and line that panicked when the input
was decoded in-process (a debug build; several are integer-overflow checks
that wrap silently in release). `memory-ceiling.mp4` instead made the decoder
allocate past the worker's memory ceiling. The test
`every_known_decoder_crash_ends_as_a_clear_failure` checks that each one,
decoded through the worker, ends as a fixed failure message.
