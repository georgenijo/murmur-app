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
