//! Private pipe format between Murmur and its bundled speech helper.
//!
//! Requests go to the helper's stdin, one reply per request comes back on its
//! stdout. All integers are little endian. Nothing here is logged: requests
//! carry audio and replies carry transcripts. A failed reply holds one fixed
//! code from this file, never text from the model or the file system.

use std::io::{self, Read, Write};

const LOAD: u8 = 1;
const TRANSCRIBE: u8 = 2;
const DONE: u8 = 0;
const FAILED: u8 = 1;

const MAX_PATH_BYTES: usize = 4096;
const MAX_LANGUAGE_BYTES: usize = 16;
const MAX_REPLY_BYTES: usize = 16 * 1024 * 1024;
/// Twelve hours of 16 kHz audio, longer than any recording Murmur accepts.
pub const MAX_SAMPLES: usize = 12 * 60 * 60 * 16_000;

pub const LOAD_FAILED: &str = "load_failed";
pub const NOT_LOADED: &str = "not_loaded";
pub const DECODE_FAILED: &str = "decode_failed";

#[derive(Debug, PartialEq)]
pub enum Request {
    Load { path: String },
    Transcribe { language: String, samples: Vec<f32> },
}

fn invalid(what: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

fn write_bytes(out: &mut impl Write, bytes: &[u8], limit: usize) -> io::Result<()> {
    if bytes.len() > limit {
        return Err(invalid("field too long"));
    }
    out.write_all(&(bytes.len() as u32).to_le_bytes())?;
    out.write_all(bytes)
}

fn read_text(input: &mut impl Read, limit: usize) -> io::Result<String> {
    let mut length = [0; 4];
    input.read_exact(&mut length)?;
    let length = u32::from_le_bytes(length) as usize;
    if length > limit {
        return Err(invalid("field too long"));
    }
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes)?;
    String::from_utf8(bytes).map_err(|_| invalid("text is not UTF-8"))
}

pub fn write_load(out: &mut impl Write, path: &str) -> io::Result<()> {
    out.write_all(&[LOAD])?;
    write_bytes(out, path.as_bytes(), MAX_PATH_BYTES)?;
    out.flush()
}

pub fn write_transcribe(out: &mut impl Write, language: &str, samples: &[f32]) -> io::Result<()> {
    if samples.len() > MAX_SAMPLES {
        return Err(invalid("recording too long"));
    }
    out.write_all(&[TRANSCRIBE])?;
    write_bytes(out, language.as_bytes(), MAX_LANGUAGE_BYTES)?;
    out.write_all(&(samples.len() as u32).to_le_bytes())?;
    // Converted in pieces, so a long recording is not copied whole.
    let mut buffer = Vec::with_capacity(64 * 1024);
    for piece in samples.chunks(16 * 1024) {
        buffer.clear();
        for sample in piece {
            buffer.extend_from_slice(&sample.to_le_bytes());
        }
        out.write_all(&buffer)?;
    }
    out.flush()
}

/// The next request, or `None` when Murmur closed the pipe between requests.
pub fn read_request(input: &mut impl Read) -> io::Result<Option<Request>> {
    let mut kind = [0; 1];
    match input.read_exact(&mut kind) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    match kind[0] {
        LOAD => Ok(Some(Request::Load {
            path: read_text(input, MAX_PATH_BYTES)?,
        })),
        TRANSCRIBE => {
            let language = read_text(input, MAX_LANGUAGE_BYTES)?;
            let mut count = [0; 4];
            input.read_exact(&mut count)?;
            let count = u32::from_le_bytes(count) as usize;
            if count > MAX_SAMPLES {
                return Err(invalid("recording too long"));
            }
            let mut samples = Vec::with_capacity(count);
            let mut buffer = vec![0; 64 * 1024];
            while samples.len() < count {
                let wanted = ((count - samples.len()) * 4).min(buffer.len());
                input.read_exact(&mut buffer[..wanted])?;
                samples.extend(
                    buffer[..wanted]
                        .chunks_exact(4)
                        .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
                );
            }
            Ok(Some(Request::Transcribe { language, samples }))
        }
        _ => Err(invalid("unknown request")),
    }
}

/// `Ok` carries the transcript (empty after a load), `Err` a fixed code.
pub fn write_reply(out: &mut impl Write, reply: Result<&str, &str>) -> io::Result<()> {
    let (status, text) = match reply {
        Ok(text) => (DONE, text),
        Err(code) => (FAILED, code),
    };
    out.write_all(&[status])?;
    write_bytes(out, text.as_bytes(), MAX_REPLY_BYTES)?;
    out.flush()
}

pub fn read_reply(input: &mut impl Read) -> io::Result<Result<String, String>> {
    let mut status = [0; 1];
    input.read_exact(&mut status)?;
    let text = read_text(input, MAX_REPLY_BYTES)?;
    match status[0] {
        DONE => Ok(Ok(text)),
        FAILED => Ok(Err(text)),
        _ => Err(invalid("unknown reply")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_and_replies_survive_the_pipe() {
        let samples: Vec<f32> = (0..40_000).map(|i| i as f32 / 40_000.0).collect();
        let mut pipe = Vec::new();
        write_load(&mut pipe, "/models/é.gguf").unwrap();
        write_transcribe(&mut pipe, "en", &samples).unwrap();
        let mut input = pipe.as_slice();
        assert_eq!(
            read_request(&mut input).unwrap(),
            Some(Request::Load {
                path: "/models/é.gguf".into()
            })
        );
        assert_eq!(
            read_request(&mut input).unwrap(),
            Some(Request::Transcribe {
                language: "en".into(),
                samples
            })
        );
        assert_eq!(read_request(&mut input).unwrap(), None);

        let mut pipe = Vec::new();
        write_reply(&mut pipe, Ok("Grüße")).unwrap();
        write_reply(&mut pipe, Err(DECODE_FAILED)).unwrap();
        let mut input = pipe.as_slice();
        assert_eq!(read_reply(&mut input).unwrap(), Ok("Grüße".into()));
        assert_eq!(read_reply(&mut input).unwrap(), Err(DECODE_FAILED.into()));
        assert!(read_reply(&mut input).is_err());
    }

    #[test]
    fn a_cut_off_or_oversized_request_is_an_error() {
        let mut pipe = Vec::new();
        write_transcribe(&mut pipe, "", &[0.5; 100]).unwrap();
        assert!(read_request(&mut &pipe[..pipe.len() - 1]).is_err());
        assert!(read_request(&mut [9_u8].as_slice()).is_err());
        let huge = [&[LOAD][..], &u32::MAX.to_le_bytes()].concat();
        assert!(read_request(&mut huge.as_slice()).is_err());
        let endless = [&[TRANSCRIBE][..], &[0; 4], &u32::MAX.to_le_bytes()].concat();
        assert!(read_request(&mut endless.as_slice()).is_err());
    }
}
