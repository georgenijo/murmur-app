//! The parent side of the decode worker: every way a worker can misbehave ends
//! in a fixed failure, within the deadline, without trusting the child.
//!
//! The lib's test binary doubles as the worker (see `run_test_worker`); the
//! environment variable picks a real decode or a fake misbehaviour.

use super::*;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/audio_decode")
        .join(name)
}

fn limits() -> WorkerLimits {
    WorkerLimits {
        deadline: Duration::from_secs(20),
        memory_bytes: WORKER_MEMORY_LIMIT,
        max_samples: MAX_IMPORT_SAMPLES,
    }
}

#[cfg(target_os = "macos")]
mod with_test_worker {
    use super::*;

    fn run_mode(mode: &str, path: &Path, limits: WorkerLimits) -> WorkerOutcome {
        let (executable, _) = test_worker_spawn();
        run_worker(
            &executable,
            &[(TEST_WORKER_ENV.to_string(), mode.to_string())],
            path,
            limits,
        )
    }

    #[test]
    fn a_real_worker_returns_what_the_in_process_decoder_returns() {
        for name in [
            "robustness/seed.wav",
            "robustness/seed.mp3",
            "robustness/seed-aac.m4a",
            "robustness/seed-alac.m4a",
            "video-first-aac.mov",
        ] {
            let path = fixture(name);
            let expected = crate::audio_decode::decode_to_mono_16k(path.to_str().unwrap()).unwrap();
            match run_mode("decode", &path, limits()) {
                WorkerOutcome::Decoded(samples) => assert_eq!(samples, expected, "{name}"),
                other => panic!("{name}: {other:?}"),
            }
        }
    }

    fn run_streaming(mode: &str, path: &Path, limits: WorkerLimits) -> WorkerOutcome {
        let (executable, _) = test_worker_spawn();
        let environment = [(TEST_WORKER_ENV.to_string(), mode.to_string())];
        run_streaming_worker(&executable, &environment, path, limits)
    }

    #[test]
    fn a_streaming_worker_returns_what_the_in_process_decoder_returns() {
        for name in [
            "robustness/seed.wav",
            "robustness/seed.mp3",
            "robustness/seed-aac.m4a",
            "robustness/seed-alac.m4a",
            "video-first-aac.mov",
        ] {
            let path = fixture(name);
            let expected = crate::audio_decode::decode_to_mono_16k(path.to_str().unwrap()).unwrap();
            match run_streaming("decode", &path, limits()) {
                WorkerOutcome::Decoded(samples) => assert_eq!(samples, expected, "{name}"),
                other => panic!("{name}: {other:?}"),
            }
        }
        // Long audio goes to disk; stereo 48 kHz and a rate that interpolates.
        let dir = tempfile::tempdir().unwrap();
        for (channels, rate) in [(2, 48_000), (1, 44_100)] {
            let path = dir.path().join(format!("{rate}.wav"));
            let spec = hound::WavSpec {
                channels,
                sample_rate: rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut writer = hound::WavWriter::create(&path, spec).unwrap();
            for i in 0..rate * 301 * u32::from(channels) {
                writer
                    .write_sample((i.wrapping_mul(7_919) % 60_000) as i16)
                    .unwrap();
            }
            writer.finalize().unwrap();
            let expected = crate::audio_decode::decode_to_mono_16k(path.to_str().unwrap()).unwrap();
            assert!(expected.len() > MEMORY_SAMPLES);
            match run_streaming("decode", &path, limits()) {
                WorkerOutcome::Scratch(pcm) => assert!(*pcm == *expected, "{rate}"),
                other => panic!("{rate}: {other:?}"),
            }
        }
    }

    #[test]
    fn a_streaming_worker_that_fails_or_lies_is_an_error() {
        let seed = fixture("robustness/seed.wav");
        assert!(matches!(
            run_streaming("decode", &fixture("robustness/seed.aiff"), limits()),
            WorkerOutcome::Failed(DecodeFailure::UnsupportedFormat)
        ));
        assert!(matches!(
            run_streaming("abort", &seed, limits()),
            WorkerOutcome::Crashed { .. }
        ));
        // Any answer in the other protocol breaks this one.
        for mode in ["silent-exit", "lie", "trailing"] {
            assert!(matches!(
                run_streaming(mode, &seed, limits()),
                WorkerOutcome::Malformed
            ));
        }
    }

    #[test]
    fn a_stream_counts_only_with_its_final_status() {
        let stream = |frames: &[&[f32]], end: &[u8]| {
            let mut bytes = STREAM_MAGIC.to_vec();
            for frame in frames {
                write_frames(&mut bytes, frame).unwrap();
            }
            bytes.extend_from_slice(end);
            read_stream(bytes.as_slice(), 4)
        };
        let frames: &[&[f32]] = &[&[0.5, -1.0], &[0.25]];
        assert!(matches!(
            stream(frames, &[0, 0, 0, 0, 0]),
            Ok(WorkerOutcome::Decoded(samples)) if samples == [0.5, -1.0, 0.25]
        ));
        assert!(matches!(
            stream(frames, &[0, 0, 0, 0, DecodeFailure::Damaged as u8]),
            Ok(WorkerOutcome::Failed(DecodeFailure::Damaged))
        ));
        // Cut off, no status, trailing bytes, a parent-only code, no samples,
        // a bad sample, an oversized frame and too many samples.
        assert!(stream(frames, &[]).is_err());
        assert!(stream(frames, &[0, 0, 0, 0]).is_err());
        assert!(stream(frames, &[0, 0, 0, 0, 0, 0]).is_err());
        assert!(stream(frames, &[0, 0, 0, 0, DecodeFailure::TimedOut as u8]).is_err());
        assert!(stream(&[], &[0, 0, 0, 0, 0]).is_err());
        assert!(stream(&[&[f32::NAN]], &[0, 0, 0, 0, 0]).is_err());
        assert!(stream(&[], &u32::MAX.to_le_bytes()).is_err());
        assert!(stream(&[&[0.0; 5]], &[0, 0, 0, 0, 0]).is_err());
    }

    #[test]
    fn a_worker_failure_arrives_as_its_failure() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty.m4a");
        std::fs::write(&empty, b"").unwrap();
        assert!(matches!(
            run_mode("decode", &empty, limits()),
            WorkerOutcome::Failed(DecodeFailure::Empty)
        ));
        assert!(matches!(
            run_mode("decode", dir.path(), limits()),
            WorkerOutcome::Failed(DecodeFailure::NotAFile)
        ));
        assert!(matches!(
            run_mode("decode", &fixture("robustness/seed.aiff"), limits()),
            WorkerOutcome::Failed(DecodeFailure::UnsupportedFormat)
        ));
    }

    #[test]
    fn a_hung_worker_is_killed_at_the_deadline() {
        let limits = WorkerLimits {
            deadline: Duration::from_millis(500),
            ..limits()
        };
        let started = Instant::now();
        let outcome = run_mode("hang", &fixture("robustness/seed.wav"), limits);
        assert!(matches!(outcome, WorkerOutcome::TimedOut), "{outcome:?}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_worker_past_the_memory_ceiling_is_killed() {
        let limits = WorkerLimits {
            memory_bytes: 256 << 20,
            ..limits()
        };
        let outcome = run_mode("hog", &fixture("robustness/seed.wav"), limits);
        assert!(
            matches!(outcome, WorkerOutcome::TooMuchMemory),
            "{outcome:?}"
        );
    }

    #[test]
    fn a_crashed_worker_is_a_crash() {
        let outcome = run_mode("abort", &fixture("robustness/seed.wav"), limits());
        assert!(
            matches!(
                outcome,
                WorkerOutcome::Crashed {
                    exit_signal: Some(libc::SIGABRT),
                    ..
                }
            ),
            "{outcome:?}"
        );
        assert_eq!(
            outcome.into_result().unwrap_err(),
            DecodeFailure::WorkerCrashed
        );
    }

    #[test]
    fn a_worker_that_breaks_the_protocol_is_malformed() {
        for mode in ["silent-exit", "nan", "trailing", "parent-code"] {
            let outcome = run_mode(mode, &fixture("robustness/seed.wav"), limits());
            assert!(
                matches!(outcome, WorkerOutcome::Malformed),
                "{mode}: {outcome:?}"
            );
        }
        let small = WorkerLimits {
            max_samples: 16,
            ..limits()
        };
        let outcome = run_mode("too-many", &fixture("robustness/seed.wav"), small);
        assert!(matches!(outcome, WorkerOutcome::Malformed), "{outcome:?}");
    }

    /// A child that declares the maximum count but sends 40 bytes must not make
    /// the parent allocate for the count it declared.
    #[test]
    fn a_lying_sample_count_does_not_size_the_parents_buffer() {
        let (executable, _) = test_worker_spawn();
        let (outcome, largest_request) = run_worker_measured(
            &executable,
            &[(TEST_WORKER_ENV.to_string(), "lie".to_string())],
            &fixture("robustness/seed.wav"),
            limits(),
        );
        assert!(matches!(outcome, WorkerOutcome::Malformed), "{outcome:?}");
        assert!(
            ((64 << 10)..(1 << 20)).contains(&largest_request),
            "expected the response reader's chunk buffer, got {largest_request} bytes"
        );
    }

    #[test]
    fn the_worker_refuses_to_run_outside_a_managed_process_group() {
        let (executable, _) = test_worker_spawn();
        let status = std::process::Command::new(executable)
            .arg(WORKER_ARGUMENT)
            .env(TEST_WORKER_ENV, "decode")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(64));
    }
}

#[test]
fn a_missing_worker_executable_fails_cleanly() {
    // `ManagedChild` closes every inherited descriptor before exec, std's
    // exec-error pipe included, so a missing executable surfaces as a child
    // that aborted rather than as a spawn error. Either way it is a failure.
    let outcome = run_worker(
        Path::new("/nonexistent/murmur-worker"),
        &[],
        &fixture("robustness/seed.wav"),
        limits(),
    );
    assert!(
        matches!(
            outcome,
            WorkerOutcome::Unavailable | WorkerOutcome::Crashed { .. }
        ),
        "{outcome:?}"
    );
}

#[test]
fn deadlines_scale_with_file_size_within_bounds() {
    let small = WorkerLimits::for_file(&fixture("robustness/seed.wav"));
    assert_eq!(small.deadline, BASE_DEADLINE);
    let missing = WorkerLimits::for_file(Path::new("/nonexistent/file.wav"));
    assert_eq!(missing.deadline, BASE_DEADLINE);
    assert_eq!(small.max_samples, MAX_IMPORT_SAMPLES);
}

#[test]
fn a_response_is_read_without_trusting_its_declared_length() {
    let mut framed = Vec::new();
    write_response(&mut framed, &Ok(vec![0.5, -0.5])).unwrap();
    assert!(matches!(
        read_response(framed.as_slice(), 2),
        Ok(WorkerOutcome::Decoded(samples)) if samples == vec![0.5, -0.5]
    ));
    assert!(read_response(framed.as_slice(), 1).is_err());
    assert!(read_response(&framed[..framed.len() - 1], 2).is_err());
    let mut failed = Vec::new();
    write_response(&mut failed, &Err(DecodeFailure::Damaged)).unwrap();
    assert!(matches!(
        read_response(failed.as_slice(), 2),
        Ok(WorkerOutcome::Failed(DecodeFailure::Damaged))
    ));
    assert!(read_response(&b"NOTMAGIC\x00"[..], 2).is_err());
}
