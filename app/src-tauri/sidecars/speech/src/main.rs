//! Runs Cohere Transcribe for Murmur in a process of its own.
//!
//! Murmur is the only caller. Audio arrives on stdin and text leaves on stdout
//! (`murmur-speech-helper-protocol`); the helper opens the model file it is
//! given and nothing else, has no network code, and exits when stdin closes.

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod engine {
    use murmur_speech_helper_protocol::{
        read_request, write_reply, Request, DECODE_FAILED, LOAD_FAILED, NOT_LOADED,
    };
    use std::io::{self, BufReader, BufWriter};
    use transcribe_cpp::{Model, RunOptions, Session, TranscriptStyle};

    struct Loaded {
        session: Session,
        languages: Vec<String>,
    }

    fn load(path: &str) -> Result<Loaded, &'static str> {
        let model = Model::load(path).map_err(|_| LOAD_FAILED)?;
        let languages = model.capabilities().map_err(|_| LOAD_FAILED)?.languages;
        let session = model.session().map_err(|_| LOAD_FAILED)?;
        let mut loaded = Loaded { session, languages };
        // The first decode compiles the GPU kernels. Do it now, on silence, so
        // the first dictation does not wait for it.
        decode(&mut loaded, "", &[0.0; 16_000]).map_err(|_| LOAD_FAILED)?;
        Ok(loaded)
    }

    fn decode(
        loaded: &mut Loaded,
        language: &str,
        samples: &[f32],
    ) -> Result<String, &'static str> {
        if samples.is_empty() {
            return Ok(String::new());
        }
        let options = RunOptions {
            // "auto" and languages the model does not know: let it detect.
            language: loaded
                .languages
                .iter()
                .find(|known| known.as_str() == language)
                .cloned(),
            // Word for word. The model's "clean" style also rewrites speech;
            // Murmur has its own, optional cleanup.
            transcript_style: TranscriptStyle::Verbatim,
            ..RunOptions::default()
        };
        loaded
            .session
            .run(samples, &options)
            .map(|transcript| transcript.text.trim().to_string())
            .map_err(|_| DECODE_FAILED)
    }

    pub fn serve() -> io::Result<()> {
        transcribe_cpp::disable_logging();
        let mut input = BufReader::with_capacity(64 * 1024, io::stdin().lock());
        let mut output = BufWriter::new(io::stdout().lock());
        let mut loaded: Option<Loaded> = None;
        while let Some(request) = read_request(&mut input)? {
            let reply = match request {
                Request::Load { path } => {
                    // Never hold two models at once.
                    loaded = None;
                    load(&path).map(|model| {
                        loaded = Some(model);
                        String::new()
                    })
                }
                Request::Transcribe { language, samples } => match loaded.as_mut() {
                    Some(model) => decode(model, &language, &samples),
                    None => Err(NOT_LOADED),
                },
            };
            write_reply(&mut output, reply.as_deref().map_err(|code| *code))?;
        }
        Ok(())
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn main() -> std::process::ExitCode {
    match engine::serve() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => std::process::ExitCode::FAILURE,
    }
}

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
fn main() -> std::process::ExitCode {
    std::process::ExitCode::FAILURE
}
