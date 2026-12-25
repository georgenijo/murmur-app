//! Scratch files: private, nameless as soon as possible, gone afterwards, and
//! never a different transcript.

use super::*;
use crate::transcriber::COREML_MODEL_NAME;

/// These tests share `NAMED`, the scratch directory override and the open files.
static SERIAL: Mutex<()> = Mutex::new(());

struct Dir {
    dir: tempfile::TempDir,
    _serial: std::sync::MutexGuard<'static, ()>,
}

impl Dir {
    fn new() -> Self {
        let serial = SERIAL.lock_or_recover();
        let dir = tempfile::tempdir().unwrap();
        // F_GETPATH and the kernel report the resolved path.
        std::env::set_var(
            "MURMUR_TEST_IMPORT_SCRATCH_DIR",
            dir.path().canonicalize().unwrap(),
        );
        Self {
            dir,
            _serial: serial,
        }
    }
    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(self.dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
    fn path(&self) -> PathBuf {
        self.dir.path().canonicalize().unwrap()
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        std::env::remove_var("MURMUR_TEST_IMPORT_SCRATCH_DIR");
    }
}

fn ramp(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| (i % 2_001) as f32 / 1_000.0 - 1.0)
        .collect()
}

fn scratch(samples: &[f32]) -> ScratchPcm {
    let mut writer = PcmWriter::new().unwrap();
    samples.chunks(10_000).for_each(|c| writer.push(c).unwrap());
    writer.finish().unwrap()
}

/// Reads WAVs like FluidAudio: open, copy to its own file, close, map, transcribe.
#[derive(Default)]
struct FakeBackend {
    dir: PathBuf,
    /// What each call was given.
    heard: Vec<(&'static str, Vec<f32>)>,
    texts: Vec<Result<&'static str, String>>,
    names_while_mapped: Vec<String>,
    copy_mode: u32,
}

impl FakeBackend {
    fn next(&mut self) -> Result<String, String> {
        self.texts.remove(0).map(str::to_owned)
    }
}

impl TranscriptionBackend for FakeBackend {
    fn name(&self) -> &str {
        "fake"
    }
    fn load_model(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn is_model_loaded(&self, _: &str) -> bool {
        true
    }
    fn transcribe(
        &mut self,
        samples: &[f32],
        _: &str,
        _: Option<&str>,
        _: bool,
    ) -> Result<String, String> {
        self.heard.push(("samples", samples.to_vec()));
        self.next()
    }
    fn transcribe_wav_file(&mut self, path: &Path, len: usize, _: bool) -> Result<String, String> {
        let mode = std::fs::metadata(path).unwrap().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let input = File::open(path).unwrap();
        let samples: Vec<f32> = hound::WavReader::new(io::BufReader::new(input))
            .unwrap()
            .samples::<f32>()
            .map(Result::unwrap)
            .collect();
        assert_eq!(samples.len(), len);
        let copy = self.dir.join(format!("{FLUID_PREFIX}test.raw"));
        let mut out = File::create(&copy).unwrap();
        for chunk in samples.chunks(1 << 20) {
            write_samples(&mut out, chunk).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        self.copy_mode = std::fs::metadata(&copy).unwrap().mode() & 0o777;
        drop(out);
        std::thread::sleep(Duration::from_millis(20));
        let mapped = File::open(&copy).expect("the copy keeps its name until it is mapped");
        let map = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len * 4,
                libc::PROT_READ,
                libc::MAP_PRIVATE,
                mapped.as_raw_fd(),
                0,
            )
        };
        assert_ne!(map, libc::MAP_FAILED);
        drop(mapped);
        // Both names go while the mapping lives; a busy machine may need a while.
        for _ in 0..1_000 {
            self.names_while_mapped = std::fs::read_dir(&self.dir)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            if self.names_while_mapped.len() == 1 {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        unsafe { libc::munmap(map, len * 4) };
        self.heard.push(("wav", samples));
        self.next()
    }
    fn token_count(&self, _: &str) -> Option<usize> {
        None
    }
    fn model_exists(&self) -> bool {
        true
    }
    fn models_dir(&self) -> Result<PathBuf, String> {
        Err(String::new())
    }
    fn reset(&mut self) {}
}

fn fake(dir: &Dir, texts: &[Result<&'static str, String>]) -> FakeBackend {
    FakeBackend {
        dir: dir.path(),
        texts: texts.to_vec(),
        ..Default::default()
    }
}

#[test]
fn the_real_scratch_directory_is_private() {
    let _serial = SERIAL.lock_or_recover();
    let dir = scratch_dir().unwrap();
    assert_eq!(std::fs::metadata(dir).unwrap().mode() & 0o077, 0);
}

#[test]
fn decoded_audio_never_has_a_name_and_reads_back_exactly() {
    let dir = Dir::new();
    let samples = ramp(100_001);
    let mut writer = PcmWriter::new().unwrap();
    writer.push(&samples[..7]).unwrap();
    assert!(dir.names().is_empty());
    let info = writer.out.get_ref().metadata().unwrap();
    assert_eq!((info.mode() & 0o777, info.nlink()), (0o600, 0));
    writer.push(&samples[7..]).unwrap();
    assert_eq!(*writer.finish().unwrap(), *samples);
}

#[test]
fn core_ml_reads_a_wav_whose_names_go_as_soon_as_it_is_mapped() {
    let dir = Dir::new();
    let samples = ramp(MEMORY_SAMPLES + 50_000);
    let pcm = scratch(&samples);
    let kept = [(3, 20_000), (30_000, samples.len())];
    let expected: Vec<f32> = [&samples[3..20_000], &samples[30_000..]].concat();
    let mut backend = fake(&dir, &[Ok("text")]);
    let run = |backend: &mut FakeBackend| {
        transcribe(
            backend,
            COREML_MODEL_NAME,
            &pcm,
            Some(&kept),
            "en",
            None,
            true,
        )
    };
    assert_eq!(run(&mut backend).unwrap(), "text");
    assert_eq!(backend.heard, [("wav", expected.clone())]);
    assert_eq!(backend.copy_mode, 0o600);
    // Only the empty lock file is left while the audio is being transcribed.
    assert_eq!(
        backend.names_while_mapped.len(),
        1,
        "{backend:?}",
        backend = backend.names_while_mapped
    );
    assert!(backend.names_while_mapped[0].ends_with(".lock"));
    assert!(dir.names().is_empty());

    // A failed file pass is repeated from memory, with the same audio.
    let mut backend = fake(&dir, &[Err("disk full".into()), Ok("again")]);
    assert_eq!(run(&mut backend).unwrap(), "again");
    assert_eq!(backend.heard[1], ("samples", expected));
    assert!(dir.names().is_empty());
}

#[test]
fn an_empty_result_for_trimmed_audio_is_retried_with_everything() {
    let dir = Dir::new();
    let samples = ramp(MEMORY_SAMPLES + 5);
    let pcm = scratch(&samples);
    // Little speech in a long file: that pass is small enough for memory.
    let kept = [(100, 5_000)];
    let mut backend = fake(&dir, &[Ok(" "), Ok("found")]);
    let text = transcribe(
        &mut backend,
        COREML_MODEL_NAME,
        &pcm,
        Some(&kept),
        "en",
        None,
        true,
    );
    assert_eq!(text.unwrap(), "found");
    assert_eq!(backend.heard[0], ("samples", samples[100..5_000].to_vec()));
    assert_eq!(backend.heard[1], ("wav", samples.clone()));

    // Other backends and untrimmed audio are not retried.
    for (model, kept) in [("base.en", Some(&kept[..])), (COREML_MODEL_NAME, None)] {
        let mut backend = fake(&dir, &[Ok("")]);
        assert_eq!(
            transcribe(&mut backend, model, &pcm, kept, "en", None, true).unwrap(),
            ""
        );
        assert_eq!(backend.heard.len(), 1);
    }
}

#[test]
fn other_backends_get_the_same_samples_and_no_named_file() {
    let dir = Dir::new();
    let samples = ramp(MEMORY_SAMPLES + 50_000);
    let pcm = scratch(&samples);
    let kept = [(1, 9), (40_000, samples.len())];
    let mut backend = fake(&dir, &[Ok("a"), Ok("b")]);
    transcribe(&mut backend, "base.en", &pcm, Some(&kept), "en", None, true).unwrap();
    transcribe(&mut backend, "base.en", &pcm, None, "en", None, true).unwrap();
    assert_eq!(
        backend.heard,
        [
            ("samples", [&samples[1..9], &samples[40_000..]].concat()),
            ("samples", samples)
        ]
    );
    assert!(dir.names().is_empty());
}

#[test]
fn the_sweep_removes_a_dead_import_and_spares_a_live_one() {
    let dir = Dir::new();
    let root = dir.path();
    let write = |name: &str| std::fs::write(root.join(name), b"x").unwrap();
    // No lock file: another program's FluidAudio file is not ours to touch.
    write("fluidaudio-streaming-a.raw");
    write("unrelated.raw");
    sweep(&root);
    assert_eq!(dir.names(), ["fluidaudio-streaming-a.raw", "unrelated.raw"]);

    write("murmur-import-1.lock");
    write("murmur-import-2.wav");
    write("murmur-import-3.pcm");
    // Another process's import is running: leave everything.
    let live = File::open(root.join("murmur-import-1.lock")).unwrap();
    assert_eq!(unsafe { libc::flock(live.as_raw_fd(), libc::LOCK_EX) }, 0);
    sweep(&root);
    assert_eq!(dir.names().len(), 5);
    drop(live);

    // The owner is gone. A file that is only mapped is still in use.
    write("fluidaudio-streaming-b.raw");
    let mapped = File::open(root.join("fluidaudio-streaming-b.raw")).unwrap();
    let map = unsafe {
        libc::mmap(
            std::ptr::null_mut(),
            1,
            libc::PROT_READ,
            libc::MAP_PRIVATE,
            mapped.as_raw_fd(),
            0,
        )
    };
    drop(mapped);
    sweep(&root);
    assert_eq!(dir.names(), ["fluidaudio-streaming-b.raw", "unrelated.raw"]);
    unsafe { libc::munmap(map, 1) };
}

#[test]
fn quitting_removes_the_names() {
    let dir = Dir::new();
    let wav = CoreMlWav::write(&ramp(10), &[(0, 10)]).unwrap();
    assert_eq!(dir.names().len(), 2);
    remove_named();
    assert!(dir.names().is_empty());
    drop(wav);
}

#[test]
fn an_unusable_scratch_directory_is_an_error_not_a_panic() {
    let _dir = Dir::new();
    std::env::set_var("MURMUR_TEST_IMPORT_SCRATCH_DIR", "/nonexistent/murmur");
    assert!(PcmWriter::new().is_err());
    assert!(CoreMlWav::write(&[0.0], &[(0, 1)]).is_err());
}

/// Memory, time and exact output of one import, in memory (`memory`) or on disk
/// (`disk`), with the installed models. One mode per process:
/// `IMPORT_WAV=<file> IMPORT_MODE=disk IMPORT_OUT=<json> <test binary> --ignored
/// --exact --nocapture import_scratch::tests::import_probe`.
/// Run it with a temporary home holding copies of the models, inside a sandbox
/// that denies the network and writes to the real `~/Library`.
#[test]
#[ignore = "loads installed speech models; run by hand"]
fn import_probe() {
    use crate::audio_decode::worker::{
        run_streaming_worker, run_worker, test_worker_spawn, WorkerLimits, WorkerOutcome,
    };
    use std::sync::{atomic::AtomicU64, Arc};
    use std::time::Instant;

    extern "C" {
        fn proc_listchildpids(parent: i32, buffer: *mut libc::c_void, size: i32) -> i32;
    }
    /// Physical and Neural Engine footprint (`struct rusage_info_v6`).
    fn footprint(pid: i32) -> u64 {
        let mut info = [0u64; 58];
        match unsafe { libc::proc_pid_rusage(pid, 6, info.as_mut_ptr().cast()) } {
            0 => info[9] + info[46],
            _ => 0,
        }
    }
    let me = std::process::id() as i32;
    let env = |name: &str| std::env::var(name).unwrap();
    let mb = |bytes: u64| (bytes as f64 / 1048576.0).round();
    if env("IMPORT_MODE") == "sweep" {
        return sweep(&scratch_dir().unwrap());
    }
    let disk = env("IMPORT_MODE") == "disk";
    let model = std::env::var("IMPORT_MODEL").unwrap_or(COREML_MODEL_NAME.into());
    let input = PathBuf::from(env("IMPORT_WAV"));
    let free = || free_bytes(&scratch_dir().unwrap()).unwrap();

    // App plus worker, sampled continuously; reset between phases.
    let peak = Arc::new(AtomicU64::new(0));
    let lowest_free = Arc::new(AtomicU64::new(u64::MAX));
    let (sampled, sampled_free) = (Arc::clone(&peak), Arc::clone(&lowest_free));
    std::thread::spawn(move || loop {
        let mut pids = [0i32; 32];
        let count = unsafe { proc_listchildpids(me, pids.as_mut_ptr().cast(), 128) }.max(0);
        let children = pids.iter().take(count as usize).filter(|pid| **pid > 0);
        let total = footprint(me) + children.map(|pid| footprint(*pid)).sum::<u64>();
        sampled.fetch_max(total, Ordering::Relaxed);
        if let Ok(free) = scratch_dir().and_then(|dir| free_bytes(&dir)) {
            sampled_free.fetch_min(free, Ordering::Relaxed);
        }
        std::thread::sleep(Duration::from_millis(3));
    });
    std::thread::sleep(Duration::from_millis(50));
    let base = footprint(me);
    let free_before = free();
    peak.store(0, Ordering::Relaxed);

    let started = Instant::now();
    let (executable, environment) = test_worker_spawn();
    let limits = WorkerLimits::for_file(&input);
    let run = if disk {
        run_streaming_worker
    } else {
        run_worker
    };
    let mut outcome = run(&executable, &environment, &input, limits);
    if matches!(outcome, WorkerOutcome::ScratchFailed) {
        println!("PROBE decode fell back to memory");
        outcome = run_worker(&executable, &environment, &input, limits);
    }
    let (memory, scratch) = match outcome {
        WorkerOutcome::Decoded(samples) => (Arc::new(samples), None),
        WorkerOutcome::Scratch(pcm) => (Arc::new(Vec::new()), Some(Arc::new(pcm))),
        other => panic!("decode: {:?}", other.into_result()),
    };
    let decode_s = started.elapsed().as_secs_f64();
    std::thread::sleep(Duration::from_millis(20));
    let decode_peak = peak.load(Ordering::Relaxed) - base;

    let before_model = footprint(me);
    let mut backend: Box<dyn TranscriptionBackend> = if is_coreml_model(&model) {
        Box::new(crate::transcriber::CoreMlBackend::new())
    } else if model.contains("parakeet") {
        Box::new(crate::transcriber::ParakeetBackend::new())
    } else {
        Box::new(crate::transcriber::WhisperBackend::new())
    };
    backend.load_model(&model).unwrap();
    backend
        .transcribe(&vec![0.0; 32_000], "en", None, true)
        .unwrap();
    let model_bytes = footprint(me).saturating_sub(before_model);
    peak.store(0, Ordering::Relaxed);

    let started = Instant::now();
    let vad = crate::vad::vad_model_path().unwrap();
    let vad = vad.to_str().unwrap();
    let vad_off = std::env::var_os("IMPORT_NO_VAD").is_some();
    let mut segments = None;
    let text = match &scratch {
        Some(pcm) => {
            if !vad_off {
                let shared = Arc::clone(pcm);
                segments = Some(crate::vad::speech_ranges_shared(vad, shared, 0.5).unwrap());
            }
            if segments.as_ref().is_some_and(Vec::is_empty) {
                String::new()
            } else {
                let kept = segments.as_deref();
                transcribe(&mut *backend, &model, pcm, kept, "en", None, true).unwrap()
            }
        }
        None if vad_off => backend.transcribe(&memory, "en", None, true).unwrap(),
        None => match crate::vad::filter_speech_shared(vad, Arc::clone(&memory), 0.5).unwrap() {
            crate::vad::VadResult::NoSpeech => String::new(),
            crate::vad::VadResult::Speech(kept) => {
                let trimmed = kept.len() != memory.len();
                crate::commands::recording::transcribe_with_coreml_vad_retry(
                    &mut *backend,
                    &model,
                    &kept,
                    &memory,
                    trimmed,
                    "en",
                    None,
                    true,
                )
                .unwrap()
            }
        },
    };
    let transcribe_s = started.elapsed().as_secs_f64();
    std::thread::sleep(Duration::from_millis(20));
    let run_peak = peak.load(Ordering::Relaxed);
    let disk_used = free_before.saturating_sub(lowest_free.load(Ordering::Relaxed));

    // Outside the measurement: the segments the in-memory path kept.
    if scratch.is_none() && !vad_off {
        let (_, bounds) = crate::vad::filter_speech_with_segments(vad, &memory, 0.5).unwrap();
        segments = Some(bounds);
    }
    let samples = scratch.as_ref().map_or(memory.len(), |pcm| pcm.len());
    let run_added = run_peak.saturating_sub(base + model_bytes);
    println!(
        "PROBE disk={disk} on_disk={} secs={} model_mb={} decode_mb={} run_mb={} added_mb={} total_mb={} disk_mb={} decode_s={decode_s:.1} run_s={transcribe_s:.1} chars={}",
        scratch.is_some(),
        samples / 16_000,
        mb(model_bytes),
        mb(decode_peak),
        mb(run_added),
        mb(decode_peak.max(run_added)),
        mb(run_peak.max(base + model_bytes + decode_peak)),
        mb(disk_used),
        text.len(),
    );
    let output = serde_json::json!({ "samples": samples, "segments": segments, "text": text });
    std::fs::write(env("IMPORT_OUT"), output.to_string()).unwrap();
}
