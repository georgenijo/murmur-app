//! Opt-in FluidAudio model integration test.
//!
//! Run with an installed FluidAudio cache and a 16 kHz mono PCM fixture:
//! `MURMUR_COREML_TEST_WAV=/path/to/prompt.wav cargo test --test coreml_transcription_integration -- --ignored`

#![cfg(all(target_os = "macos", target_arch = "aarch64"))]

use ui_lib::transcriber::{
    coreml, parse_wav_to_samples, CoreMlBackend, TranscriptionBackend, COREML_MODEL_NAME,
    COREML_ULTRA_MODEL_NAME,
};

#[test]
#[ignore = "requires the optional FluidAudio model cache and MURMUR_COREML_TEST_WAV"]
fn transcribes_with_installed_coreml_model() {
    let wav_path = std::env::var("MURMUR_COREML_TEST_WAV")
        .expect("set MURMUR_COREML_TEST_WAV to a 16 kHz mono 16-bit PCM WAV");
    let wav = std::fs::read(&wav_path).expect("failed to read MURMUR_COREML_TEST_WAV");
    let samples = parse_wav_to_samples(&wav).expect("fixture must be 16 kHz mono 16-bit PCM");
    let installed: Vec<_> = [COREML_ULTRA_MODEL_NAME, COREML_MODEL_NAME]
        .into_iter()
        .filter(|model| coreml::specific_model_exists(model))
        .collect();
    assert!(!installed.is_empty(), "no Core ML model is installed");
    let mut backend = CoreMlBackend::new();
    for model in installed {
        backend.load_model(model).unwrap();
        let mut transcribe = |vocabulary: &[&str]| {
            let terms: Vec<_> = vocabulary.iter().map(|term| term.to_string()).collect();
            backend.set_vocabulary(&terms);
            backend
                .transcribe(&samples, "auto", None, true)
                .expect("Core ML transcription failed")
        };
        let first = transcribe(&[]);
        assert!(!first.trim().is_empty(), "{model} returned no text");
        assert_eq!(
            first,
            transcribe(&[]),
            "consecutive one-shot Core ML calls must not leak decoder state"
        );
        assert!(!transcribe(&["Kubernetes", "PostgreSQL"]).trim().is_empty());
        assert_eq!(
            first,
            transcribe(&[]),
            "clearing the vocabulary restores the plain decode"
        );
        println!("{model}: ok");
    }
}
