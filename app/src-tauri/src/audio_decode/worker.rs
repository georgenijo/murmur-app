//! Runs the file decoder in a sandboxed child process.
//!
//! The parent re-executes the app binary with [`WORKER_ARGUMENT`] (the same
//! pattern as the diarization worker), writes one JSON request line naming the
//! file, and reads one framed response from the child's stdout:
//!
//! ```text
//! "MRMRDEC1" status:u8                       status != 0: a DecodeFailure code
//! "MRMRDEC1" 0 count:u64le samples:f32le*count
//! ```
//!
//! For a disk-backed import the request sets `stream` and the child sends the
//! samples while it decodes, so neither side holds the whole file:
//!
//! ```text
//! "MRMRDEC2" (count:u32le samples:f32le*count)* 0:u32le status:u8
//! ```
//!
//! The child opens the file, then sandboxes itself (no network, no file
//! writes, no process creation) before any parser runs. The parent kills the
//! child's process group when it misses the deadline or its memory footprint
//! passes the ceiling, and turns a crash, a kill or a malformed response into
//! a fixed [`DecodeFailure`]. Nothing the child says reaches the user as text.

use super::{
    decode_file, decode_file_with, open_source, DecodeFailure, Decoded, MAX_IMPORT_SAMPLES,
};
use crate::import_scratch::{PcmWriter, ScratchPcm, MEMORY_SAMPLES};
use crate::managed_child::ManagedChild;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ChildStdout;
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub(crate) const WORKER_ARGUMENT: &str = "--murmur-audio-decode-worker-v1";
const MAGIC: &[u8; 8] = b"MRMRDEC1";
const STREAM_MAGIC: &[u8; 8] = b"MRMRDEC2";
const STATUS_DECODED: u8 = 0;
/// Samples the child collects before it sends them, and the most one frame holds.
const FRAME_SAMPLES: usize = 16 * 1024;
const MAX_REQUEST_BYTES: u64 = 64 * 1024;

/// A tiny damaged file must not block the importer (and live dictation, which
/// waits on it) for long; a large legitimate file gets time in proportion.
const BASE_DEADLINE: Duration = Duration::from_secs(30);
const DEADLINE_PER_MIB: Duration = Duration::from_secs(1);
const MAX_DEADLINE: Duration = Duration::from_secs(30 * 60);

/// A legitimate 4-hour import peaks near 1.6 GB in the child (the output and
/// one growth step of it); the ceiling leaves headroom for the decoder.
const WORKER_MEMORY_LIMIT: u64 = 3 << 30;
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// Limits the parent enforces on one worker run.
#[derive(Debug, Clone, Copy)]
pub(crate) struct WorkerLimits {
    pub deadline: Duration,
    pub memory_bytes: u64,
    pub max_samples: usize,
}

impl WorkerLimits {
    pub(crate) fn for_file(path: &Path) -> Self {
        let mebibytes = std::fs::metadata(path).map(|m| m.len() >> 20).unwrap_or(0);
        let scaled = DEADLINE_PER_MIB.saturating_mul(mebibytes.min(u32::MAX as u64) as u32);
        Self {
            deadline: BASE_DEADLINE.saturating_add(scaled).min(MAX_DEADLINE),
            memory_bytes: WORKER_MEMORY_LIMIT,
            max_samples: MAX_IMPORT_SAMPLES,
        }
    }
}

/// What happened to one worker run, before it is reduced to a user message.
#[derive(Debug)]
pub(crate) enum WorkerOutcome {
    Decoded(Vec<f32>),
    /// Streaming only: a long file, in an unlinked scratch file.
    Scratch(ScratchPcm),
    /// Streaming only: the scratch file could not be created or written.
    ScratchFailed,
    Failed(DecodeFailure),
    /// The child exited without a complete response: a panic (abort), a signal
    /// or a refused start.
    Crashed {
        exit_code: Option<i32>,
        exit_signal: Option<i32>,
        /// Test builds only: where a test worker panicked.
        #[cfg(test)]
        detail: Option<String>,
    },
    /// The child exited cleanly but its response broke the protocol.
    Malformed,
    TimedOut,
    TooMuchMemory,
    Unavailable,
}

impl WorkerOutcome {
    pub(crate) fn into_result(self) -> Result<Vec<f32>, DecodeFailure> {
        match self {
            Self::Decoded(samples) => Ok(samples),
            Self::Failed(failure) => Err(failure),
            Self::Crashed { .. } | Self::Malformed | Self::Scratch(_) | Self::ScratchFailed => {
                Err(DecodeFailure::WorkerCrashed)
            }
            Self::TimedOut => Err(DecodeFailure::TimedOut),
            Self::TooMuchMemory => Err(DecodeFailure::TooMuchMemory),
            Self::Unavailable => Err(DecodeFailure::WorkerUnavailable),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkerRequest {
    path: PathBuf,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    stream: bool,
}

/// [`decode_file_isolated`] for a disk-backed import. Files up to
/// [`MEMORY_SAMPLES`] stay in memory. When the scratch file fails, a second
/// decode takes the in-memory path, so a transcript never misses audio.
pub(crate) fn decode_file_to_scratch(path: &str) -> Result<Decoded, String> {
    match decode_isolated(path, true)? {
        WorkerOutcome::Scratch(pcm) => Ok(Decoded::Scratch(pcm)),
        WorkerOutcome::ScratchFailed => {
            crate::import_scratch::warn_fallback("decode");
            decode_file_isolated(path).map(Decoded::Memory)
        }
        outcome => outcome
            .into_result()
            .map(Decoded::Memory)
            .map_err(|failure| failure.user_message().to_string()),
    }
}

/// Decode a file the user picked, in a worker child. See the module docs.
pub(crate) fn decode_file_isolated(path: &str) -> Result<Vec<f32>, String> {
    decode_isolated(path, false)?
        .into_result()
        .map_err(|failure| failure.user_message().to_string())
}

fn decode_isolated(path: &str, stream: bool) -> Result<WorkerOutcome, String> {
    let message = |failure: DecodeFailure| failure.user_message().to_string();
    // The worker runs with "/" as its working directory.
    let path = std::path::absolute(path).map_err(|_| message(DecodeFailure::NotFound))?;
    let executable =
        std::env::current_exe().map_err(|_| message(DecodeFailure::WorkerUnavailable))?;
    let limits = WorkerLimits::for_file(&path);
    let outcome = if stream {
        run_streaming_worker(&executable, &[], &path, limits)
    } else {
        run_worker(&executable, &[], &path, limits)
    };
    if let WorkerOutcome::Crashed {
        exit_code,
        exit_signal,
        ..
    } = &outcome
    {
        // Content-free: how the worker ended, never the file or its path.
        tracing::warn!(target: "pipeline", ?exit_code, ?exit_signal, "audio decode worker ended without a result");
    }
    Ok(outcome)
}

/// [`run_worker`] for a disk-backed import: long audio ends in a scratch file.
pub(crate) fn run_streaming_worker(
    executable: &Path,
    test_environment: &[(String, String)],
    path: &Path,
    limits: WorkerLimits,
) -> WorkerOutcome {
    run_worker_with_reader(
        executable,
        test_environment,
        path,
        true,
        limits,
        read_stream,
    )
}

/// Run one worker: `executable` must answer [`WORKER_ARGUMENT`] through
/// [`run_cli_if_requested`].
pub(crate) fn run_worker(
    executable: &Path,
    test_environment: &[(String, String)],
    path: &Path,
    limits: WorkerLimits,
) -> WorkerOutcome {
    run_worker_with_reader(
        executable,
        test_environment,
        path,
        false,
        limits,
        read_response,
    )
}

#[cfg(test)]
pub(crate) fn run_worker_measured(
    executable: &Path,
    test_environment: &[(String, String)],
    path: &Path,
    limits: WorkerLimits,
) -> (WorkerOutcome, usize) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let largest_read_request = Arc::new(AtomicUsize::new(0));
    let reader_measurement = Arc::clone(&largest_read_request);
    let (outcome, report) = crate::alloc_watch::watch(|| {
        run_worker_with_reader(
            executable,
            test_environment,
            path,
            false,
            limits,
            move |output, cap| {
                let (response, report) = crate::alloc_watch::watch(|| read_response(output, cap));
                reader_measurement.store(report.largest_request, Ordering::Relaxed);
                response
            },
        )
    });
    (
        outcome,
        report
            .largest_request
            .max(largest_read_request.load(Ordering::Relaxed)),
    )
}

fn run_worker_with_reader(
    executable: &Path,
    test_environment: &[(String, String)],
    path: &Path,
    stream: bool,
    limits: WorkerLimits,
    read: impl FnOnce(ChildStdout, usize) -> Result<WorkerOutcome, ()> + Send + 'static,
) -> WorkerOutcome {
    let started = Instant::now();
    let Ok((mut child, mut input, output)) =
        ManagedChild::spawn_with_arguments(executable, &[WORKER_ARGUMENT], test_environment)
    else {
        return WorkerOutcome::Unavailable;
    };
    let request = WorkerRequest {
        path: path.to_path_buf(),
        stream,
    };
    // A child that died at once is classified by its exit status below.
    let _ = serde_json::to_writer(&mut input, &request)
        .map_err(std::io::Error::from)
        .and_then(|()| input.write_all(b"\n"))
        .and_then(|()| input.flush());

    let max_samples = limits.max_samples;
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("audio-decode-reader".into())
        .spawn(move || {
            let _ = sender.send(read(output, max_samples));
        })
        .ok();

    let deadline = started + limits.deadline;
    let response = loop {
        match receiver.recv_timeout(POLL_INTERVAL) {
            Ok(response) => break Some(response),
            Err(mpsc::RecvTimeoutError::Disconnected) => break None,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if Instant::now() >= deadline {
            let _ = child.hard_kill_confirmed(Instant::now() + Duration::from_secs(2));
            return WorkerOutcome::TimedOut;
        }
        if footprint(child.pid()).is_some_and(|bytes| bytes > limits.memory_bytes) {
            let _ = child.hard_kill_confirmed(Instant::now() + Duration::from_secs(2));
            return WorkerOutcome::TooMuchMemory;
        }
    };

    // The child exits on its own after a complete response. stdin stays open
    // until then: the child treats its closing as the parent going away.
    let termination = child
        .wait_for_exit(Instant::now() + Duration::from_secs(2))
        .or_else(|| child.hard_kill_confirmed(Instant::now() + Duration::from_secs(2)));
    drop(input);
    match response {
        Some(Ok(outcome)) => outcome,
        _ => match termination {
            Some(t) if t.exit_code == Some(0) => WorkerOutcome::Malformed,
            Some(t) => WorkerOutcome::Crashed {
                exit_code: t.exit_code,
                exit_signal: t.exit_signal,
                #[cfg(test)]
                detail: None,
            },
            None => WorkerOutcome::Crashed {
                exit_code: None,
                exit_signal: None,
                #[cfg(test)]
                detail: None,
            },
        },
    }
}

/// Read and validate one response. `Err` means the stream ended early or broke
/// the protocol. Memory grows only with bytes actually received, so a child
/// that declares a huge count cannot make the parent allocate it.
fn read_response(mut output: impl Read, max_samples: usize) -> Result<WorkerOutcome, ()> {
    let mut header = [0u8; 9];
    output.read_exact(&mut header).map_err(|_| ())?;
    if &header[..8] != MAGIC {
        return Err(());
    }
    #[cfg(test)]
    if header[8] == STATUS_TEST_PANIC {
        let mut length = [0u8; 2];
        output.read_exact(&mut length).map_err(|_| ())?;
        let mut report = vec![0u8; u16::from_le_bytes(length) as usize];
        output.read_exact(&mut report).map_err(|_| ())?;
        return Ok(WorkerOutcome::Crashed {
            exit_code: None,
            exit_signal: None,
            detail: Some(String::from_utf8_lossy(&report).into_owned()),
        });
    }
    let outcome = if header[8] == STATUS_DECODED {
        let mut count = [0u8; 8];
        output.read_exact(&mut count).map_err(|_| ())?;
        let count = u64::from_le_bytes(count);
        if count > max_samples as u64 {
            return Err(());
        }
        let count = count as usize;
        let mut samples = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        while samples.len() < count {
            let want = ((count - samples.len()) * 4).min(chunk.len());
            output.read_exact(&mut chunk[..want]).map_err(|_| ())?;
            for bytes in chunk[..want].chunks_exact(4) {
                let sample = f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                if !sample.is_finite() || !(-1.0..=1.0).contains(&sample) {
                    return Err(());
                }
                samples.push(sample);
            }
        }
        if samples.is_empty() {
            return Err(());
        }
        // Release excess geometric-growth doubling capacity (up to ~1x clip
        // size) now that all bytes have arrived.
        samples.shrink_to_fit();
        WorkerOutcome::Decoded(samples)
    } else {
        WorkerOutcome::Failed(DecodeFailure::from_worker_code(header[8]).ok_or(())?)
    };
    // Nothing may follow the response.
    let mut trailing = [0u8; 1];
    match output.read(&mut trailing) {
        Ok(0) => Ok(outcome),
        _ => Err(()),
    }
}

/// Read a streamed response, moving it to a scratch file once it is long. Only
/// the final status makes it a result: a stream that ends early is an error.
fn read_stream(mut output: impl Read, max_samples: usize) -> Result<WorkerOutcome, ()> {
    let mut magic = [0u8; 8];
    output.read_exact(&mut magic).map_err(|_| ())?;
    if &magic != STREAM_MAGIC {
        return Err(());
    }
    let mut memory: Vec<f32> = Vec::new();
    let mut scratch: Option<PcmWriter> = None;
    let mut total = 0usize;
    let mut bytes = vec![0u8; FRAME_SAMPLES * 4];
    let mut frame: Vec<f32> = Vec::with_capacity(FRAME_SAMPLES);
    loop {
        let mut count = [0u8; 4];
        output.read_exact(&mut count).map_err(|_| ())?;
        let count = u32::from_le_bytes(count) as usize;
        if count == 0 {
            break;
        }
        total += count;
        if count > FRAME_SAMPLES || total > max_samples {
            return Err(());
        }
        let bytes = &mut bytes[..count * 4];
        output.read_exact(bytes).map_err(|_| ())?;
        frame.clear();
        frame.extend(
            bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
        );
        if !frame.iter().all(|sample| (-1.0..=1.0).contains(sample)) {
            return Err(());
        }
        if scratch.is_none() && total > MEMORY_SAMPLES {
            let Ok(writer) = PcmWriter::new() else {
                return Ok(WorkerOutcome::ScratchFailed);
            };
            // Release the vector: from here on only the file holds samples.
            let start = std::mem::take(&mut memory);
            if scratch.insert(writer).push(&start).is_err() {
                return Ok(WorkerOutcome::ScratchFailed);
            }
        }
        match &mut scratch {
            Some(writer) => {
                if writer.push(&frame).is_err() {
                    return Ok(WorkerOutcome::ScratchFailed);
                }
            }
            None => memory.extend_from_slice(&frame),
        }
    }
    let mut status = Vec::new();
    // One status byte, and nothing after it.
    output.take(2).read_to_end(&mut status).map_err(|_| ())?;
    match (status.as_slice(), scratch) {
        ([STATUS_DECODED], Some(writer)) => Ok(writer
            .finish()
            .map_or(WorkerOutcome::ScratchFailed, WorkerOutcome::Scratch)),
        ([STATUS_DECODED], None) if !memory.is_empty() => Ok(WorkerOutcome::Decoded(memory)),
        ([code], _) => DecodeFailure::from_worker_code(*code)
            .map(WorkerOutcome::Failed)
            .ok_or(()),
        _ => Err(()),
    }
}

/// The child's physical memory footprint, as Activity Monitor reports it.
fn footprint(pid: u32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
    let result = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V2,
            info.as_mut_ptr() as *mut libc::rusage_info_t,
        )
    };
    (result == 0).then(|| unsafe { info.assume_init() }.ri_phys_footprint)
}

// --- Child side ---------------------------------------------------------------

/// Serve one decode request when the process was started as a decode worker.
/// Called from `main` before anything else starts.
pub fn run_cli_if_requested() -> Option<i32> {
    let mut arguments = std::env::args_os().skip(1);
    if arguments.next().as_deref() != Some(std::ffi::OsStr::new(WORKER_ARGUMENT)) {
        return None;
    }
    if arguments.next().is_some() {
        return Some(64);
    }
    // Only a ManagedChild, which leads its own process group, may be a worker.
    if unsafe { libc::getpgrp() != libc::getpid() } {
        return Some(64);
    }
    let mut reader = std::io::BufReader::new(std::io::stdin());
    let mut encoded = String::new();
    if Read::by_ref(&mut reader)
        .take(MAX_REQUEST_BYTES)
        .read_line(&mut encoded)
        .is_err()
        || !encoded.ends_with('\n')
    {
        return Some(64);
    }
    let Ok(request) = serde_json::from_str::<WorkerRequest>(&encoded) else {
        return Some(64);
    };
    let Some(path) = request
        .path
        .is_absolute()
        .then(|| request.path.to_str())
        .flatten()
    else {
        return Some(64);
    };
    // The parent closing stdin means it is gone or gave up: stop at once.
    std::thread::spawn(move || {
        let mut byte = [0u8; 1];
        loop {
            if !matches!(reader.read(&mut byte), Ok(1)) {
                std::process::exit(70);
            }
        }
    });

    if request.stream {
        return Some(serve_stream(path));
    }
    let result = open_source(path).and_then(|(file, extension)| {
        if !restrict_worker() {
            return Err(DecodeFailure::WorkerUnavailable);
        }
        decode_file(file, extension.as_deref(), MAX_IMPORT_SAMPLES)
    });
    if result == Err(DecodeFailure::WorkerUnavailable) {
        return Some(65);
    }
    let stdout = std::io::stdout();
    let mut stdout = std::io::BufWriter::with_capacity(64 * 1024, stdout.lock());
    if write_response(&mut stdout, &result)
        .and_then(|()| stdout.flush())
        .is_err()
    {
        return Some(74);
    }
    Some(0)
}

/// The child side of a streamed response.
fn serve_stream(path: &str) -> i32 {
    let stdout = std::io::stdout();
    let mut stdout = std::io::BufWriter::with_capacity(64 * 1024, stdout.lock());
    if stdout.write_all(STREAM_MAGIC).is_err() {
        return 74;
    }
    let mut write_failed = false;
    let result = open_source(path).and_then(|(file, extension)| {
        if !restrict_worker() {
            return Err(DecodeFailure::WorkerUnavailable);
        }
        let rest = decode_file_with(file, extension.as_deref(), MAX_IMPORT_SAMPLES, |samples| {
            if samples.len() >= FRAME_SAMPLES {
                if write_frames(&mut stdout, samples).is_err() {
                    write_failed = true;
                    return Err(DecodeFailure::Unreadable);
                }
                samples.clear();
            }
            Ok(())
        })?;
        write_frames(&mut stdout, &rest).map_err(|_| {
            write_failed = true;
            DecodeFailure::Unreadable
        })
    });
    if result == Err(DecodeFailure::WorkerUnavailable) {
        return 65;
    }
    let status = result.map_or_else(|failure| failure as u8, |()| STATUS_DECODED);
    if write_failed
        || stdout.write_all(&0u32.to_le_bytes()).is_err()
        || stdout.write_all(&[status]).is_err()
        || stdout.flush().is_err()
    {
        return 74;
    }
    0
}

fn write_frames(out: &mut impl Write, samples: &[f32]) -> std::io::Result<()> {
    for frame in samples.chunks(FRAME_SAMPLES) {
        out.write_all(&(frame.len() as u32).to_le_bytes())?;
        for sample in frame {
            out.write_all(&sample.to_le_bytes())?;
        }
    }
    Ok(())
}

fn write_response(
    out: &mut impl Write,
    result: &Result<Vec<f32>, DecodeFailure>,
) -> std::io::Result<()> {
    out.write_all(MAGIC)?;
    match result {
        Ok(samples) => {
            out.write_all(&[STATUS_DECODED])?;
            out.write_all(&(samples.len() as u64).to_le_bytes())?;
            #[cfg(target_endian = "little")]
            {
                // SAFETY: `f32` has no padding and matches little-endian wire layout.
                let bytes = unsafe {
                    std::slice::from_raw_parts(
                        samples.as_ptr().cast::<u8>(),
                        std::mem::size_of_val(samples.as_slice()),
                    )
                };
                out.write_all(bytes)?;
            }
            #[cfg(not(target_endian = "little"))]
            {
                for sample in samples {
                    out.write_all(&sample.to_le_bytes())?;
                }
            }
        }
        Err(failure) => out.write_all(&[*failure as u8])?,
    }
    Ok(())
}

/// Confine the worker before any parser runs: the file is already open, and a
/// parser bug gets no network, no file writes and no new processes.
fn restrict_worker() -> bool {
    unsafe extern "C" {
        fn sandbox_init(
            profile: *const std::ffi::c_char,
            flags: u64,
            error: *mut *mut std::ffi::c_char,
        ) -> i32;
        fn sandbox_free_error(error: *mut std::ffi::c_char);
    }
    // Sandboxes do not nest: a test run inside one keeps that one.
    #[cfg(test)]
    {
        unsafe extern "C" {
            fn sandbox_check(pid: i32, operation: *const std::ffi::c_char, kind: i32) -> i32;
        }
        if unsafe { sandbox_check(libc::getpid(), std::ptr::null(), 0) } == 1 {
            return true;
        }
    }
    let profile = c"(version 1) (allow default) (deny network*) (deny file-write*) (deny process-exec*) (deny process-fork)";
    let mut error = std::ptr::null_mut();
    let result = unsafe { sandbox_init(profile.as_ptr(), 0, &mut error) };
    if !error.is_null() {
        unsafe { sandbox_free_error(error) };
    }
    result == 0
}

// --- Test support -------------------------------------------------------------

/// Set on a test binary spawned as a worker; see [`test_worker_spawn`]. The
/// value picks a behaviour: `decode` serves the request like the app, the
/// others fake a misbehaving worker for the parent's tests.
#[cfg(test)]
pub(crate) const TEST_WORKER_ENV: &str = "MURMUR_TEST_AUDIO_DECODE_WORKER";

/// Status byte of a test-only crash location, with no panic payload.
#[cfg(test)]
const STATUS_TEST_PANIC: u8 = 0xFE;

/// The lib's test binary has libtest's `main`, so it answers the worker
/// argument from a static initializer that runs before `main`, exactly as the
/// app's `main` would.
#[cfg(test)]
#[used]
#[link_section = "__DATA,__mod_init_func"]
static RUN_TEST_WORKER: extern "C" fn() = run_test_worker;

#[cfg(test)]
extern "C" fn run_test_worker() {
    let Some(mode) = std::env::var_os(TEST_WORKER_ENV) else {
        return;
    };
    let mut stdout = std::io::stdout();
    let code = match mode.to_str().unwrap_or("") {
        "decode" => {
            std::panic::set_hook(Box::new(|info| {
                let location = info
                    .location()
                    .map(|l| {
                        let file = l
                            .file()
                            .rsplit_once("/registry/src/")
                            .and_then(|(_, rest)| rest.split_once('/').map(|(_, file)| file))
                            .or_else(|| Path::new(l.file()).file_name()?.to_str())
                            .unwrap_or("unknown source");
                        format!("{file}:{}", l.line())
                    })
                    .unwrap_or_default();
                let report = &location.as_bytes()[..location.len().min(1024)];
                let mut out = std::io::stdout();
                let _ = out.write_all(MAGIC);
                let _ = out.write_all(&[STATUS_TEST_PANIC]);
                let _ = out.write_all(&(report.len() as u16).to_le_bytes());
                let _ = out.write_all(report);
                let _ = out.flush();
            }));
            run_cli_if_requested().unwrap_or(64)
        }
        "hang" => loop {
            std::thread::sleep(Duration::from_secs(1));
        },
        "hog" => {
            // Touch every page so the footprint really grows.
            let mut hog: Vec<Vec<u8>> = Vec::new();
            loop {
                hog.push(vec![1u8; 16 << 20]);
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        "abort" => std::process::abort(),
        "silent-exit" => 0,
        "lie" => {
            // Declares the maximum count, sends a few samples, exits cleanly.
            let _ = stdout.write_all(MAGIC);
            let _ = stdout.write_all(&[STATUS_DECODED]);
            let _ = stdout.write_all(&(MAX_IMPORT_SAMPLES as u64).to_le_bytes());
            let _ = stdout.write_all(&[0u8; 40]);
            0
        }
        "nan" => {
            let _ = write_response(&mut stdout, &Ok(vec![0.0, f32::NAN]));
            0
        }
        "trailing" => {
            let _ = write_response(&mut stdout, &Ok(vec![0.5; 4]));
            let _ = stdout.write_all(b"extra");
            0
        }
        "parent-code" => {
            let _ = stdout.write_all(MAGIC);
            let _ = stdout.write_all(&[DecodeFailure::TimedOut as u8]);
            0
        }
        "too-many" => {
            let _ = write_response(&mut stdout, &Ok(vec![0.25; 64]));
            0
        }
        _ => 64,
    };
    let _ = stdout.flush();
    std::process::exit(code);
}

/// The executable and environment that make this test binary a worker.
#[cfg(test)]
pub(crate) fn test_worker_spawn() -> (PathBuf, Vec<(String, String)>) {
    (
        std::env::current_exe().expect("test binary path"),
        vec![(TEST_WORKER_ENV.to_string(), "decode".to_string())],
    )
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
