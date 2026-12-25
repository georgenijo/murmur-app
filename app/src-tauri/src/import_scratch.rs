//! Temporary audio files for the opt-in disk-backed import of long files.
//!
//! Decoded audio is as private as the recording it came from, so it only ever
//! goes to the per-user temporary directory (mode 0700, never synced, backed up
//! or shared), in owner-only files, and a name exists only while a reader needs
//! one:
//!
//! - The decoded audio, and the kept speech for Whisper and sherpa-onnx, are
//!   unlinked before the first sample is written ([`PcmWriter`]). The kernel
//!   frees them when the process ends, however it ends.
//! - FluidAudio only takes a path, and opens it twice, so `/dev/fd` does not
//!   work. It gets a WAV that [`watch`] unlinks once FluidAudio has it open.
//! - FluidAudio then converts that WAV into its own `fluidaudio-streaming-*.raw`,
//!   under a name we do not choose. `watch` makes it owner-only and unlinks it
//!   once FluidAudio has mapped it.
//!
//! The last two can outlive a crash that lands in those moments. A lock file
//! marks them, and [`sweep`] removes what a dead process left at next launch.
//!
//! Any failure here falls back to holding the audio in memory.

use crate::transcriber::{is_coreml_model, TranscriptionBackend};
use crate::MutexExt;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

/// Audio up to 5 minutes (19 MB) stays in memory and never touches the disk.
pub(crate) const MEMORY_SAMPLES: usize = 5 * 60 * 16_000;
/// A 4-hour import writes at most three 0.9 GB files.
const MIN_FREE_BYTES: u64 = 4 << 30;
const OWN_PREFIX: &str = "murmur-import-";
const FLUID_PREFIX: &str = "fluidaudio-streaming-";
const WATCH_INTERVAL: Duration = Duration::from_millis(2);

/// Names that exist right now, for the quit path.
static NAMED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// Remove every scratch name of this process. Also called at quit.
pub(crate) fn remove_named() {
    for path in NAMED.lock_or_recover().drain(..) {
        let _ = std::fs::remove_file(path);
    }
}

/// The per-user temporary directory, if only this user can enter it. This is
/// also where FluidAudio writes; `TMPDIR` could point somewhere shared.
fn scratch_dir() -> io::Result<PathBuf> {
    #[cfg(test)]
    if let Some(dir) = std::env::var_os("MURMUR_TEST_IMPORT_SCRATCH_DIR") {
        return Ok(dir.into());
    }
    let mut buffer = vec![0u8; libc::PATH_MAX as usize];
    let length = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
        )
    };
    if length == 0 || length > buffer.len() {
        return Err(io::Error::last_os_error());
    }
    buffer.truncate(length - 1);
    let dir = PathBuf::from(std::ffi::OsString::from_vec(buffer));
    let metadata = std::fs::metadata(&dir)?;
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(dir)
}

fn min_free_bytes() -> u64 {
    #[cfg(test)]
    if let Some(bytes) = std::env::var_os("MURMUR_TEST_IMPORT_MIN_FREE") {
        return bytes.to_str().unwrap().parse().unwrap();
    }
    MIN_FREE_BYTES
}

fn free_bytes(dir: &Path) -> io::Result<u64> {
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes())?;
    let mut info = std::mem::MaybeUninit::<libc::statvfs>::zeroed();
    if unsafe { libc::statvfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    Ok(u64::from(info.f_bavail) * info.f_frsize)
}

fn create(dir: &Path, extension: &str) -> io::Result<(File, PathBuf)> {
    let path = dir.join(format!("{OWN_PREFIX}{}.{extension}", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)?;
    Ok((file, path))
}

fn write_samples(out: &mut impl Write, samples: &[f32]) -> io::Result<()> {
    // SAFETY: `f32` has no padding; every macOS target is little-endian.
    out.write_all(unsafe {
        std::slice::from_raw_parts(samples.as_ptr().cast(), std::mem::size_of_val(samples))
    })
}

/// Writes samples to a file that has no name.
pub(crate) struct PcmWriter {
    out: BufWriter<File>,
    len: usize,
}

impl PcmWriter {
    pub(crate) fn new() -> io::Result<Self> {
        let dir = scratch_dir()?;
        if free_bytes(&dir)? < min_free_bytes() {
            return Err(io::ErrorKind::StorageFull.into());
        }
        let (file, path) = create(&dir, "pcm")?;
        std::fs::remove_file(path)?;
        Ok(Self {
            out: BufWriter::with_capacity(1 << 16, file),
            len: 0,
        })
    }

    pub(crate) fn push(&mut self, samples: &[f32]) -> io::Result<()> {
        write_samples(&mut self.out, samples)?;
        self.len += samples.len();
        Ok(())
    }

    pub(crate) fn finish(self) -> io::Result<ScratchPcm> {
        let file = self.out.into_inner().map_err(|error| error.into_error())?;
        let map = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                self.len * 4,
                libc::PROT_READ,
                libc::MAP_PRIVATE,
                file.as_raw_fd(),
                0,
            )
        };
        if map == libc::MAP_FAILED {
            return Err(io::Error::last_os_error());
        }
        Ok(ScratchPcm { map, len: self.len })
    }
}

/// Samples in an unlinked file, mapped: file cache the system can drop, not
/// memory the app holds.
#[derive(Debug)]
pub(crate) struct ScratchPcm {
    map: *mut libc::c_void,
    len: usize,
}

// SAFETY: the mapping is private, read-only and lives until drop.
unsafe impl Send for ScratchPcm {}
unsafe impl Sync for ScratchPcm {}

impl std::ops::Deref for ScratchPcm {
    type Target = [f32];
    fn deref(&self) -> &[f32] {
        // SAFETY: the file holds exactly `len` samples and nothing can write or
        // truncate it: it has no name and its descriptor is closed.
        unsafe { std::slice::from_raw_parts(self.map.cast(), self.len) }
    }
}

impl Drop for ScratchPcm {
    fn drop(&mut self) {
        unsafe { libc::munmap(self.map, self.len * 4) };
    }
}

fn kept_len(ranges: &[(usize, usize)]) -> usize {
    ranges.iter().map(|(start, end)| end - start).sum()
}

/// Transcribe `pcm`, or only its `kept` speech, without a second copy in
/// memory. Like the in-memory import, an empty Core ML result for trimmed audio
/// is retried with all of it.
pub(crate) fn transcribe(
    backend: &mut dyn TranscriptionBackend,
    model_name: &str,
    pcm: &ScratchPcm,
    kept: Option<&[(usize, usize)]>,
    language: &str,
    prompt: Option<&str>,
    smart_punctuation: bool,
) -> Result<String, String> {
    let all = [(0, pcm.len())];
    let kept = kept.unwrap_or(&all);
    let mut run = |ranges: &[(usize, usize)]| -> Result<String, String> {
        if kept_len(ranges) > MEMORY_SAMPLES {
            if is_coreml_model(model_name) {
                let result = CoreMlWav::write(pcm, ranges)
                    .map_err(|error| error.kind().to_string())
                    .and_then(|wav| wav.transcribe(backend, smart_punctuation));
                match result {
                    Ok(text) => return Ok(text),
                    Err(_) => warn_fallback("coreml"),
                }
            } else if ranges == all {
                return backend.transcribe(pcm, language, prompt, smart_punctuation);
            } else {
                let kept = PcmWriter::new().and_then(|mut writer| {
                    ranges
                        .iter()
                        .try_for_each(|&(start, end)| writer.push(&pcm[start..end]))?;
                    writer.finish()
                });
                match kept {
                    Ok(kept) => {
                        return backend.transcribe(&kept, language, prompt, smart_punctuation)
                    }
                    Err(_) => warn_fallback("speech"),
                }
            }
        }
        let mut samples = Vec::with_capacity(kept_len(ranges));
        for &(start, end) in ranges {
            samples.extend_from_slice(&pcm[start..end]);
        }
        backend.transcribe(&samples, language, prompt, smart_punctuation)
    };
    let text = run(kept)?;
    if kept_len(kept) != pcm.len()
        && text.trim().is_empty()
        && crate::model_runtime::model_definition(model_name)?.retry_unfiltered_on_empty
    {
        tracing::warn!(
            target: "pipeline",
            filtered_sample_count = kept_len(kept),
            original_sample_count = pcm.len(),
            "coreml_empty_after_vad_retry_original"
        );
        return run(&all);
    }
    Ok(text)
}

/// Content-free: which step went back to holding the audio in memory.
pub(crate) fn warn_fallback(step: &'static str) {
    tracing::warn!(target: "pipeline", step, "import scratch file unavailable, using memory");
}

/// The WAV FluidAudio reads, and the lock file that marks it for [`sweep`].
struct CoreMlWav {
    _lock: File,
    path: PathBuf,
    samples: usize,
}

impl CoreMlWav {
    fn write(pcm: &[f32], ranges: &[(usize, usize)]) -> io::Result<Self> {
        let dir = scratch_dir()?;
        let (lock, lock_path) = create(&dir, "lock")?;
        NAMED.lock_or_recover().push(lock_path);
        let samples = kept_len(ranges);
        // Built first, so every early return below removes the names.
        let mut wav = Self {
            _lock: lock,
            path: PathBuf::new(),
            samples,
        };
        if unsafe { libc::flock(wav._lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let (file, path) = create(&dir, "wav")?;
        NAMED.lock_or_recover().push(path.clone());
        wav.path = path;
        let mut out = BufWriter::with_capacity(1 << 16, file);
        let bytes = u32::try_from(samples * 4).map_err(|_| io::ErrorKind::InvalidInput)?;
        out.write_all(b"RIFF")?;
        out.write_all(&(36 + bytes).to_le_bytes())?;
        out.write_all(b"WAVEfmt ")?;
        out.write_all(&16u32.to_le_bytes())?;
        out.write_all(&3u16.to_le_bytes())?; // IEEE float
        out.write_all(&1u16.to_le_bytes())?;
        out.write_all(&16_000u32.to_le_bytes())?;
        out.write_all(&64_000u32.to_le_bytes())?;
        out.write_all(&4u16.to_le_bytes())?;
        out.write_all(&32u16.to_le_bytes())?;
        out.write_all(b"data")?;
        out.write_all(&bytes.to_le_bytes())?;
        for &(start, end) in ranges {
            write_samples(&mut out, &pcm[start..end])?;
        }
        out.flush()?;
        Ok(wav)
    }

    fn transcribe(
        &self,
        backend: &mut dyn TranscriptionBackend,
        smart_punctuation: bool,
    ) -> Result<String, String> {
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| watch(&done, &self.path, self.samples as u64 * 4));
            let result = backend.transcribe_wav_file(&self.path, self.samples, smart_punctuation);
            done.store(true, Ordering::Relaxed);
            result
        })
    }
}

impl Drop for CoreMlWav {
    fn drop(&mut self) {
        remove_named();
    }
}

/// Unlink `wav` and FluidAudio's converted copy (`converted_bytes` long) as soon
/// as FluidAudio no longer needs their names.
fn watch(done: &AtomicBool, wav: &Path, converted_bytes: u64) {
    let is_converted = |path: &Path| {
        path.file_name()
            .is_some_and(|name| name.as_bytes().starts_with(FLUID_PREFIX.as_bytes()))
    };
    // FluidAudio creates its copy after it opened the WAV for the last time.
    let copy = loop {
        if done.load(Ordering::Relaxed) {
            return;
        }
        if let Some(path) = open_file(is_converted) {
            break path;
        }
        std::thread::sleep(WATCH_INTERVAL);
    };
    NAMED.lock_or_recover().push(copy.clone());
    let _ = std::fs::set_permissions(&copy, std::fs::Permissions::from_mode(0o600));
    let _ = std::fs::remove_file(wav);
    while !done.load(Ordering::Relaxed) {
        // All bytes are written and the writer has closed it, so a use by this
        // process is FluidAudio mapping it, which opens the name just once.
        let written = std::fs::metadata(&copy).is_ok_and(|file| file.len() == converted_bytes);
        if written && open_file(|path| path == copy).is_none() && in_use(&copy, true) {
            let _ = std::fs::remove_file(&copy);
            return;
        }
        std::thread::sleep(WATCH_INTERVAL);
    }
}

/// The first file this process has open whose path matches.
fn open_file(matches: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let mut limit = std::mem::MaybeUninit::<libc::rlimit>::zeroed();
    let limit = unsafe {
        libc::getrlimit(libc::RLIMIT_NOFILE, limit.as_mut_ptr());
        limit.assume_init().rlim_cur.min(4096) as libc::c_int
    };
    (0..limit).find_map(|fd| {
        let mut buffer = [0u8; libc::PATH_MAX as usize];
        if unsafe { libc::fcntl(fd, libc::F_GETPATH, buffer.as_mut_ptr()) } != 0 {
            return None;
        }
        let end = buffer.iter().position(|byte| *byte == 0)?;
        let path = Path::new(std::ffi::OsStr::from_bytes(&buffer[..end]));
        matches(path).then(|| path.to_path_buf())
    })
}

/// Whether this process (or, with `own` false, any process) has `path` open or
/// mapped. Errors count as in use.
fn in_use(path: &Path, own: bool) -> bool {
    extern "C" {
        fn proc_listpidspath(
            kind: u32,
            kind_info: u32,
            path: *const libc::c_char,
            flags: u32,
            buffer: *mut libc::c_void,
            size: libc::c_int,
        ) -> libc::c_int;
    }
    const PROC_ALL_PIDS: u32 = 1;
    const PROC_PGRP_ONLY: u32 = 2;
    // Asking about every process takes long on a busy Mac.
    let (kind, kind_info) = if own {
        (PROC_PGRP_ONLY, unsafe { libc::getpgrp() } as u32)
    } else {
        (PROC_ALL_PIDS, 0)
    };
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return !own;
    };
    let mut pids = [0 as libc::pid_t; 64];
    let bytes = unsafe {
        proc_listpidspath(
            kind,
            kind_info,
            path.as_ptr(),
            0,
            pids.as_mut_ptr().cast(),
            std::mem::size_of_val(&pids) as libc::c_int,
        )
    };
    if bytes < 0 {
        return !own;
    }
    let pids = &pids[..bytes as usize / std::mem::size_of::<libc::pid_t>()];
    if own {
        pids.contains(&(std::process::id() as libc::pid_t))
    } else {
        !pids.is_empty()
    }
}

/// Remove what an import left behind when its process died. Runs once at
/// launch, off the main thread.
pub(crate) fn sweep_in_background() {
    let _ = std::thread::Builder::new()
        .name("import-scratch-sweep".into())
        .spawn(|| scratch_dir().map(|dir| sweep(&dir)));
}

fn sweep(dir: &Path) {
    let files = |prefix: &str| -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_name().as_bytes().starts_with(prefix.as_bytes()))
            .map(|entry| entry.path())
            .collect()
    };
    let own = files(OWN_PREFIX);
    let is = |path: &Path, extension: &str| path.extension().is_some_and(|e| e == extension);
    // A lock another running Murmur holds means its files are in use.
    let mut dead = Vec::new();
    for path in own.iter().filter(|path| is(path, "lock")) {
        let Ok(file) = File::open(path) else { continue };
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return;
        }
        dead.push(path);
    }
    if !dead.is_empty() {
        // Only ever ours: other files with this name are open or mapped while
        // they matter, and anything unused is a leftover.
        for path in files(FLUID_PREFIX)
            .iter()
            .filter(|path| !in_use(path, false))
        {
            let _ = std::fs::remove_file(path);
        }
    }
    for path in own.iter().filter(|path| !is(path, "lock")).chain(dead) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
#[path = "import_scratch_tests.rs"]
mod tests;
