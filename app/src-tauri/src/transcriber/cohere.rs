//! Cohere Transcribe 2, run by the bundled `murmur-speech-helper`.
//!
//! The model lives in the helper process, so a crash there costs one retry
//! instead of the app, and `reset` gives all its memory back. This side owns
//! the child: it starts it, sends audio over a private pipe, and kills it when
//! a reply takes too long.

use super::{TranscriptionBackend, COHERE_MODEL_NAME};
use crate::managed_child::{bundled_sibling, ManagedChild};
use murmur_speech_helper_protocol::{read_reply, write_load, write_transcribe};
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, ChildStdout};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub const MODEL_FILE: &str = "cohere-transcribe-2.0-Q5_K_M.gguf";
pub const MODEL_BYTES: u64 = 1_660_023_168;
pub const MODEL_SHA256: &str = "dc4636fdfaee6f073eedc9f596277571b0d8ae978d5cb350aea1b68f9b1d6c72";
/// Pinned to one revision: the size and SHA-256 above describe this file only.
pub const MODEL_REPO: &str = concat!(
    "handy-computer/cohere-transcribe-2.0-gguf/resolve/",
    "c5ee570b152bafdede71a08da15a10526d889209"
);

const HELPER_NAME: &str = "murmur-speech-helper";
/// The first load after an install compiles GPU kernels and reads 1.7 GB.
const LOAD_TIMEOUT: Duration = Duration::from_secs(90);
const KILL_TIMEOUT: Duration = Duration::from_secs(1);

/// The model file, if this looks like the whole verified download. The SHA-256
/// is checked once, at download; here only what is cheap on every launch.
pub fn installed_model_in(models_dir: &Path) -> Option<PathBuf> {
    use std::io::Read;
    let path = models_dir.join(MODEL_FILE);
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() != MODEL_BYTES {
        return None;
    }
    let mut magic = [0; 4];
    std::fs::File::open(&path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .ok()?;
    (&magic == b"GGUF").then_some(path)
}

pub fn model_path() -> Result<PathBuf, String> {
    super::parakeet::data_models_dir()
        .map(|dir| dir.join(MODEL_FILE))
        .ok_or_else(|| "Could not find application data directory".to_string())
}

pub fn specific_model_exists() -> bool {
    super::parakeet::data_models_dir().is_some_and(|dir| installed_model_in(&dir).is_some())
}

/// Generous: the slowest supported Mac decodes far faster than real time.
fn decode_timeout(samples: usize) -> Duration {
    Duration::from_secs(30)
        + Duration::from_secs((samples / super::WHISPER_SAMPLE_RATE as usize) as u64)
}

enum ExchangeError {
    /// The helper is gone: worth one fresh start.
    Lost,
    TimedOut,
    /// The helper answered with one of the protocol's fixed codes.
    Refused(String),
}

impl ExchangeError {
    fn code(&self) -> &str {
        match self {
            Self::Lost => "helper_lost",
            Self::TimedOut => "timed_out",
            Self::Refused(code) => code,
        }
    }
}

struct Helper {
    child: ManagedChild,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl Helper {
    fn start(executable: &Path) -> io::Result<Self> {
        let (child, stdin, stdout) = ManagedChild::spawn(executable, &[])?;
        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
        })
    }

    /// Send one request and wait for its reply. On a timeout the helper is
    /// killed, which breaks both pipes and so always frees the worker thread.
    fn exchange(
        &mut self,
        timeout: Duration,
        send: impl FnOnce(&mut ChildStdin) -> io::Result<()> + Send,
    ) -> Result<String, ExchangeError> {
        let Self {
            child,
            stdin,
            stdout,
        } = self;
        std::thread::scope(|scope| {
            let (done, reply) = mpsc::sync_channel(1);
            scope.spawn(move || {
                let _ = done.send(send(stdin).and_then(|()| read_reply(stdout)));
            });
            match reply.recv_timeout(timeout) {
                Ok(Ok(Ok(text))) => Ok(text),
                Ok(Ok(Err(code))) => Err(ExchangeError::Refused(code)),
                Ok(Err(_)) => Err(ExchangeError::Lost),
                Err(_) => {
                    child.hard_kill_confirmed(Instant::now() + KILL_TIMEOUT);
                    Err(ExchangeError::TimedOut)
                }
            }
        })
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        self.child
            .hard_kill_confirmed(Instant::now() + KILL_TIMEOUT);
    }
}

pub struct CohereBackend {
    helper: Option<Helper>,
    executable: Option<PathBuf>,
    models_dir: Option<PathBuf>,
}

impl CohereBackend {
    pub fn new() -> Self {
        Self {
            helper: None,
            executable: bundled_sibling(HELPER_NAME)
                .or_else(|_| bundled_sibling("murmur-speech-helper-aarch64-apple-darwin"))
                .ok(),
            models_dir: super::parakeet::data_models_dir(),
        }
    }

    fn start(&mut self) -> Result<(), String> {
        self.helper = None;
        let model = self
            .models_dir
            .as_deref()
            .and_then(installed_model_in)
            .ok_or("Cohere Transcribe model not found")?;
        let model = model
            .to_str()
            .ok_or("Failed to load Cohere Transcribe: unreadable model path")?;
        let executable = self
            .executable
            .as_deref()
            .ok_or("Failed to load Cohere Transcribe: speech helper is missing")?;
        let started = Instant::now();
        let mut helper = Helper::start(executable)
            .map_err(|_| "Failed to load Cohere Transcribe: speech helper did not start")?;
        helper
            .exchange(LOAD_TIMEOUT, |stdin| write_load(stdin, model))
            .map_err(|error| format!("Failed to load Cohere Transcribe: {}", error.code()))?;
        tracing::info!(
            target: "pipeline",
            load_ms = started.elapsed().as_millis() as u64,
            "cohere_helper_ready"
        );
        self.helper = Some(helper);
        Ok(())
    }

    fn decode(&mut self, samples: &[f32], language: &str) -> Result<String, ExchangeError> {
        let helper = self.helper.as_mut().ok_or(ExchangeError::Lost)?;
        let result = helper.exchange(decode_timeout(samples.len()), |stdin| {
            write_transcribe(stdin, language, samples)
        });
        if matches!(result, Err(ExchangeError::Lost | ExchangeError::TimedOut)) {
            self.helper = None;
        }
        result
    }
}

impl Default for CohereBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl TranscriptionBackend for CohereBackend {
    fn name(&self) -> &str {
        "cohere"
    }

    fn load_model(&mut self, model_name: &str) -> Result<(), String> {
        if model_name != COHERE_MODEL_NAME {
            return Err(format!("Unknown Cohere model '{model_name}'"));
        }
        if self.is_model_loaded(model_name) {
            return Ok(());
        }
        self.start()
    }

    fn is_model_loaded(&self, model_name: &str) -> bool {
        model_name == COHERE_MODEL_NAME && self.helper.is_some()
    }

    fn transcribe(
        &mut self,
        samples: &[f32],
        language: &str,
        _initial_prompt: Option<&str>,
        smart_punctuation: bool,
    ) -> Result<String, String> {
        if self.helper.is_none() {
            return Err("Cohere model not loaded. Call load_model() first.".to_string());
        }
        let result = match self.decode(samples, language) {
            // The helper died, now or while idle. The recording is still here.
            Err(ExchangeError::Lost) => {
                tracing::warn!(target: "pipeline", "cohere_helper_restarted");
                self.start()?;
                self.decode(samples, language)
            }
            result => result,
        };
        let text =
            result.map_err(|error| format!("Cohere transcription failed: {}", error.code()))?;
        Ok(if smart_punctuation {
            text
        } else {
            super::parakeet::strip_punctuation(&text)
        })
    }

    fn token_count(&self, _text: &str) -> Option<usize> {
        None
    }

    fn model_exists(&self) -> bool {
        self.models_dir
            .as_deref()
            .is_some_and(|dir| installed_model_in(dir).is_some())
    }

    fn models_dir(&self) -> Result<PathBuf, String> {
        self.models_dir
            .clone()
            .ok_or_else(|| "Could not find application data directory".to_string())
    }

    fn reset(&mut self) {
        self.helper = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A reply with an empty transcript, as the helper sends after a load.
    const LOADED: &str = r"printf '\000\000\000\000\000'";
    const HELLO: &str = r"printf '\000\006\000\000\000Hi, x.'";
    const REFUSED: &str = r"printf '\001\015\000\000\000decode_failed'";

    /// A backend whose helper is a shell script and whose model is a sparse
    /// file of the right size.
    fn backend(dir: &Path, script: &str) -> CohereBackend {
        let model = std::fs::File::create(dir.join(MODEL_FILE)).unwrap();
        std::os::unix::fs::FileExt::write_all_at(&model, b"GGUF", 0).unwrap();
        model.set_len(MODEL_BYTES).unwrap();
        let executable = dir.join("helper");
        std::fs::write(
            &executable,
            format!(
                "#!/bin/sh\nPATH=/bin:/usr/bin\ncd '{}'\n{script}\n",
                dir.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
        CohereBackend {
            helper: None,
            executable: Some(executable),
            models_dir: Some(dir.to_path_buf()),
        }
    }

    #[test]
    fn transcribes_and_honours_the_punctuation_setting() {
        let dir = tempfile::tempdir().unwrap();
        let mut backend = backend(
            dir.path(),
            &format!("{LOADED}; {HELLO}; {HELLO}; cat >/dev/null"),
        );
        assert!(backend.transcribe(&[0.0; 160], "en", None, true).is_err());
        backend.load_model(COHERE_MODEL_NAME).unwrap();
        assert!(backend.is_model_loaded(COHERE_MODEL_NAME));
        let text = backend.transcribe(&[0.0; 160], "en", None, true).unwrap();
        assert_eq!(text, "Hi, x.");
        let text = backend.transcribe(&[0.0; 160], "en", None, false).unwrap();
        assert_eq!(text, "Hi x");
        backend.reset();
        assert!(!backend.is_model_loaded(COHERE_MODEL_NAME));
    }

    #[test]
    fn a_helper_that_died_is_restarted_and_the_recording_decoded() {
        let dir = tempfile::tempdir().unwrap();
        let mut backend = backend(
            dir.path(),
            &format!(
                "if [ -e again ]; then {LOADED}; {HELLO}; cat >/dev/null; \
                 else touch again; {LOADED}; fi"
            ),
        );
        backend.load_model(COHERE_MODEL_NAME).unwrap();
        let text = backend.transcribe(&[0.0; 160], "en", None, true).unwrap();
        assert_eq!(text, "Hi, x.");
    }

    #[test]
    fn a_helper_that_keeps_dying_fails_instead_of_looping() {
        let dir = tempfile::tempdir().unwrap();
        let mut backend = backend(dir.path(), &format!("echo >>starts; {LOADED}"));
        backend.load_model(COHERE_MODEL_NAME).unwrap();
        let error = backend
            .transcribe(&[0.0; 160], "en", None, true)
            .unwrap_err();
        assert_eq!(error, "Cohere transcription failed: helper_lost");
        assert!(!backend.is_model_loaded(COHERE_MODEL_NAME));
        let starts = std::fs::read_to_string(dir.path().join("starts")).unwrap();
        assert_eq!(starts.lines().count(), 2);
    }

    #[test]
    fn a_refused_decode_keeps_the_helper() {
        let dir = tempfile::tempdir().unwrap();
        let mut backend = backend(
            dir.path(),
            &format!("{LOADED}; {REFUSED}; {HELLO}; cat >/dev/null"),
        );
        backend.load_model(COHERE_MODEL_NAME).unwrap();
        let error = backend
            .transcribe(&[0.0; 160], "en", None, true)
            .unwrap_err();
        assert_eq!(error, "Cohere transcription failed: decode_failed");
        assert!(backend.transcribe(&[0.0; 160], "en", None, true).is_ok());
    }

    #[test]
    fn a_silent_helper_is_killed_at_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        // Never reads its input, so the writer blocks on a full pipe too.
        let backend = backend(dir.path(), "sleep 60");
        let mut helper = Helper::start(backend.executable.as_deref().unwrap()).unwrap();
        let started = Instant::now();
        let result = helper.exchange(Duration::from_millis(200), |stdin| {
            write_transcribe(stdin, "en", &vec![0.0; 1_000_000])
        });
        assert!(matches!(result, Err(ExchangeError::TimedOut)));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn only_the_whole_model_file_counts_as_installed() {
        let dir = tempfile::tempdir().unwrap();
        assert!(installed_model_in(dir.path()).is_none());
        let mut backend = backend(dir.path(), "exit 0");
        assert!(backend.model_exists());
        let error = backend.load_model(COHERE_MODEL_NAME).unwrap_err();
        assert_eq!(
            crate::model_runtime::prepare_failure_kind(&error),
            "load_failed"
        );
        let file = std::fs::File::options()
            .write(true)
            .open(dir.path().join(MODEL_FILE))
            .unwrap();
        file.set_len(MODEL_BYTES - 1).unwrap();
        assert!(!backend.model_exists());
        let error = backend.load_model(COHERE_MODEL_NAME).unwrap_err();
        assert_eq!(
            crate::model_runtime::prepare_failure_kind(&error),
            "not_installed"
        );
        file.set_len(MODEL_BYTES).unwrap();
        std::os::unix::fs::FileExt::write_all_at(&file, b"<htm", 0).unwrap();
        assert!(!backend.model_exists());
    }
}
