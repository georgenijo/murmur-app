//! Randomized robustness harness for the file importer.
//!
//! The importer runs the decoder in a worker child (`audio_decode_worker.rs`).
//! Every input, however damaged, must come back to the app as decoded samples
//! (finite, within the output cap) or a fixed message a user can read, within
//! the deadline. The app process itself must never panic, hang or allocate in
//! proportion to anything the file or the child declares. A crash, hang or
//! runaway allocation inside the child is contained by design; the harness
//! counts each one and names its site, because it is a decoder bug a user
//! would see as a failed import.
//!
//! Inputs are tiny synthetic seeds (`tests/fixtures/audio_decode/robustness/`,
//! `say` output; see `generate.sh` there) plus WAV variants written here with
//! hound, mutated by truncation, bit flips, structure-aware rewrites of size and
//! count fields, byte-range edits and splices, and saved under assorted file
//! extensions. The normal suite runs a fixed-seed pass of a few seconds. The
//! ignored soak test runs for `MURMUR_DECODE_FUZZ_SECS` seconds (default 600)
//! on `MURMUR_DECODE_FUZZ_JOBS` threads (default 4):
//!
//! ```sh
//! MURMUR_DECODE_FUZZ_SECS=600 cargo test --lib audio_decode::robustness_tests::soak \
//!     -- --ignored --nocapture
//! ```
//!
//! `MURMUR_DECODE_FUZZ_SEED` (hex) pins the soak's random seed. A failing input
//! is written to `$TMPDIR/murmur-decode-fuzz-failures/` with its recipe in the
//! name; with `MURMUR_DECODE_FUZZ_KEEP_CONTAINED=1` contained child crashes,
//! hangs and memory kills are written there too.

use super::worker::{run_worker, test_worker_spawn, WorkerLimits, WorkerOutcome};
use super::*;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// A seed decodes in milliseconds even in a debug build; the child gets far
/// more before it counts as hung.
const CHILD_DEADLINE: Duration = Duration::from_secs(10);

/// The parent must return within the child's deadline plus the kill and reap.
const PARENT_LIMIT: Duration = Duration::from_secs(25);

/// Tiny inputs: a child above this is a runaway allocation, not decoding.
const CHILD_MEMORY_LIMIT: u64 = 1 << 30;

fn harness_limits() -> WorkerLimits {
    WorkerLimits {
        deadline: CHILD_DEADLINE,
        memory_bytes: CHILD_MEMORY_LIMIT,
        max_samples: MAX_IMPORT_SAMPLES,
    }
}

const EXTENSIONS: &[&str] = &[
    "wav", "mp3", "m4a", "mp4", "mov", "aiff", "caf", "txt", "WAV", "",
];

// --- Deterministic randomness -------------------------------------------------

/// SplitMix64: tiny, fast and good enough to drive mutations reproducibly.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next() % n as u64) as usize
        }
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

// --- Seeds --------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Container {
    Riff,
    Aiff,
    Mp4,
    Caf,
    Mp3,
}

struct Seed {
    name: String,
    extension: &'static str,
    container: Container,
    bytes: Vec<u8>,
}

fn fixture_bytes(relative: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/audio_decode")
        .join(relative);
    std::fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn hound_wav(spec: hound::WavSpec, frames: usize) -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = hound::WavWriter::new(&mut cursor, spec).unwrap();
        for frame in 0..frames {
            for channel in 0..spec.channels {
                let phase = (frame as f32 * 0.07) + channel as f32;
                let value = phase.sin() * 0.4;
                match (spec.sample_format, spec.bits_per_sample) {
                    (hound::SampleFormat::Float, _) => writer.write_sample(value).unwrap(),
                    (hound::SampleFormat::Int, 8) => {
                        writer.write_sample((value * 127.0) as i8).unwrap()
                    }
                    (hound::SampleFormat::Int, 16) => {
                        writer.write_sample((value * 32_767.0) as i16).unwrap()
                    }
                    (hound::SampleFormat::Int, _) => {
                        writer.write_sample((value * 8_388_607.0) as i32).unwrap()
                    }
                }
            }
        }
        writer.finalize().unwrap();
    }
    cursor.into_inner()
}

fn seeds() -> Vec<Seed> {
    let mut seeds = Vec::new();
    for (file, extension, container) in [
        ("robustness/seed.wav", "wav", Container::Riff),
        ("robustness/seed.aiff", "aiff", Container::Aiff),
        ("robustness/seed.mp3", "mp3", Container::Mp3),
        ("robustness/seed-aac.m4a", "m4a", Container::Mp4),
        ("robustness/seed-alac.m4a", "m4a", Container::Mp4),
        ("robustness/seed-aac.mp4", "mp4", Container::Mp4),
        ("robustness/seed-pcm.caf", "caf", Container::Caf),
        ("robustness/seed-alac.caf", "caf", Container::Caf),
        ("video-first-aac.mov", "mov", Container::Mp4),
    ] {
        seeds.push(Seed {
            name: file.rsplit('/').next().unwrap().to_string(),
            extension,
            container,
            bytes: fixture_bytes(file),
        });
    }
    for (name, channels, sample_rate, bits, format) in [
        ("stereo-44k-s16", 2, 44_100, 16, hound::SampleFormat::Int),
        ("mono-48k-s24", 1, 48_000, 24, hound::SampleFormat::Int),
        ("stereo-22k-f32", 2, 22_050, 32, hound::SampleFormat::Float),
        ("mono-8k-u8", 1, 8_000, 8, hound::SampleFormat::Int),
        (
            "six-channel-16k-s16",
            6,
            16_000,
            16,
            hound::SampleFormat::Int,
        ),
    ] {
        let spec = hound::WavSpec {
            channels,
            sample_rate,
            bits_per_sample: bits,
            sample_format: format,
        };
        seeds.push(Seed {
            name: format!("{name}.wav"),
            extension: "wav",
            container: Container::Riff,
            bytes: hound_wav(spec, 600),
        });
    }
    seeds
}

// --- Structure-aware field discovery ----------------------------------------

/// A size, count or format field worth rewriting.
#[derive(Debug, Clone, Copy)]
struct Field {
    offset: usize,
    width: usize,
    big_endian: bool,
}

fn be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    bytes
        .get(at..at + 4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

fn le_u32(bytes: &[u8], at: usize) -> Option<u32> {
    bytes
        .get(at..at + 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn fields(container: Container, bytes: &[u8]) -> Vec<Field> {
    let mut out = Vec::new();
    match container {
        Container::Riff => riff_fields(bytes, &mut out),
        Container::Aiff => aiff_fields(bytes, &mut out),
        Container::Mp4 => mp4_fields(bytes, 0, bytes.len(), 0, &mut out),
        Container::Caf => caf_fields(bytes, &mut out),
        Container::Mp3 => mp3_fields(bytes, &mut out),
    }
    out.retain(|f| f.offset + f.width <= bytes.len());
    out
}

fn riff_fields(bytes: &[u8], out: &mut Vec<Field>) {
    let le = |offset, width| Field {
        offset,
        width,
        big_endian: false,
    };
    out.push(le(4, 4));
    let mut at = 12;
    while let Some(len) = le_u32(bytes, at + 4) {
        out.push(le(at + 4, 4));
        let body = at + 8;
        match bytes.get(at..at + 4) {
            Some(b"fmt ") => {
                // format tag, channels, rate, byte rate, block align, bits, cbSize,
                // valid bits, channel mask.
                for (offset, width) in [
                    (0, 2),
                    (2, 2),
                    (4, 4),
                    (8, 4),
                    (12, 2),
                    (14, 2),
                    (16, 2),
                    (18, 2),
                    (20, 4),
                ] {
                    out.push(le(body + offset, width));
                }
            }
            Some(b"LIST") => {
                let mut sub = body + 4;
                while let Some(sub_len) = le_u32(bytes, sub + 4) {
                    out.push(le(sub + 4, 4));
                    sub += 8 + sub_len as usize + (sub_len as usize & 1);
                }
            }
            _ => {}
        }
        at = body.saturating_add(len as usize + (len as usize & 1));
    }
}

fn aiff_fields(bytes: &[u8], out: &mut Vec<Field>) {
    let be = |offset, width| Field {
        offset,
        width,
        big_endian: true,
    };
    out.push(be(4, 4));
    let mut at = 12;
    while let Some(len) = be_u32(bytes, at + 4) {
        out.push(be(at + 4, 4));
        let body = at + 8;
        match bytes.get(at..at + 4) {
            Some(b"COMM") => {
                for (offset, width) in [(0, 2), (2, 4), (6, 2), (8, 2), (10, 4)] {
                    out.push(be(body + offset, width));
                }
            }
            Some(b"SSND") => {
                out.push(be(body, 4));
                out.push(be(body + 4, 4));
            }
            _ => {}
        }
        at = body.saturating_add(len as usize + (len as usize & 1));
    }
}

const MP4_CONTAINERS: &[&[u8; 4]] = &[
    b"moov", b"trak", b"mdia", b"minf", b"stbl", b"dinf", b"edts", b"udta", b"mvex", b"moof",
    b"traf", b"ilst",
];

fn mp4_fields(bytes: &[u8], start: usize, end: usize, depth: usize, out: &mut Vec<Field>) {
    let be = |offset, width| Field {
        offset,
        width,
        big_endian: true,
    };
    if depth > 8 {
        return;
    }
    let mut at = start;
    while at + 8 <= end {
        let Some(size32) = be_u32(bytes, at) else {
            return;
        };
        out.push(be(at, 4));
        let kind = &bytes[at + 4..at + 8];
        let (header, size) = if size32 == 1 {
            out.push(be(at + 8, 8));
            let Some(b) = bytes.get(at + 8..at + 16) else {
                return;
            };
            (16, u64::from_be_bytes(b.try_into().unwrap()) as usize)
        } else if size32 == 0 {
            (8, end - at)
        } else {
            (8, size32 as usize)
        };
        if size < header {
            return;
        }
        let body = at + header;
        let atom_end = at.saturating_add(size).min(end);
        if MP4_CONTAINERS.iter().any(|c| c.as_slice() == kind) {
            mp4_fields(bytes, body, atom_end, depth + 1, out);
        }
        match kind {
            b"meta" => mp4_fields(bytes, body + 4, atom_end, depth + 1, out),
            b"stsd" => {
                out.push(be(body + 4, 4));
                // Sample entries: an audio entry's children start 28 bytes in.
                let mut entry = body + 8;
                while let Some(entry_size) = be_u32(bytes, entry) {
                    if entry_size < 8 || entry >= atom_end {
                        break;
                    }
                    out.push(be(entry, 4));
                    // channels, sample size, sample rate (16.16).
                    out.push(be(entry + 24, 2));
                    out.push(be(entry + 26, 2));
                    out.push(be(entry + 32, 4));
                    let entry_end = (entry + entry_size as usize).min(atom_end);
                    mp4_fields(bytes, entry + 36, entry_end, depth + 1, out);
                    entry += entry_size as usize;
                }
            }
            b"stsz" => {
                out.push(be(body + 4, 4));
                out.push(be(body + 8, 4));
            }
            b"stco" | b"co64" | b"stts" | b"stsc" | b"ctts" | b"stss" | b"elst" => {
                out.push(be(body + 4, 4));
                if kind != b"stco" && kind != b"co64" {
                    out.push(be(body + 8, 4));
                }
            }
            b"mdhd" | b"mvhd" => {
                // Version 0: timescale, duration.
                out.push(be(body + 12, 4));
                out.push(be(body + 16, 4));
            }
            b"alac" if depth > 2 => {
                // The magic cookie after the full-box header: frame length,
                // channels, max frame bytes, sample rate.
                out.push(be(body + 4, 4));
                out.push(be(body + 13, 1));
                out.push(be(body + 16, 4));
                out.push(be(body + 24, 4));
            }
            _ => {}
        }
        at = at.saturating_add(size);
    }
}

fn caf_fields(bytes: &[u8], out: &mut Vec<Field>) {
    let be = |offset, width| Field {
        offset,
        width,
        big_endian: true,
    };
    let mut at = 8;
    while let Some(b) = bytes.get(at + 4..at + 12) {
        out.push(be(at + 4, 8));
        out.push(be(at + 8, 4));
        let size = i64::from_be_bytes(b.try_into().unwrap());
        let body = at + 12;
        if bytes.get(at..at + 4) == Some(b"desc") {
            for (offset, width) in [(0, 8), (8, 4), (12, 4), (16, 4), (20, 4), (24, 4), (28, 4)] {
                out.push(be(body + offset, width));
            }
        }
        if size < 0 {
            break;
        }
        at = body.saturating_add(size as usize);
    }
}

fn mp3_fields(bytes: &[u8], out: &mut Vec<Field>) {
    if bytes.starts_with(b"ID3") {
        out.push(Field {
            offset: 6,
            width: 4,
            big_endian: true,
        });
    }
    // The first few MPEG frame headers.
    let mut found = 0;
    let mut at = 0;
    while at + 4 <= bytes.len() && found < 6 {
        if bytes[at] == 0xFF && bytes[at + 1] & 0xE0 == 0xE0 {
            out.push(Field {
                offset: at,
                width: 4,
                big_endian: true,
            });
            found += 1;
            at += 4;
        } else {
            at += 1;
        }
    }
}

fn write_field(bytes: &mut [u8], field: Field, value: u64) {
    let raw = value.to_be_bytes();
    let tail = &raw[8 - field.width..];
    let slot = &mut bytes[field.offset..field.offset + field.width];
    slot.copy_from_slice(tail);
    if !field.big_endian {
        slot.reverse();
    }
}

fn interesting(rng: &mut Rng, width: usize, file_len: usize) -> u64 {
    let max = if width >= 8 {
        u64::MAX
    } else {
        (1u64 << (8 * width)) - 1
    };
    let candidates = [
        0,
        1,
        2,
        3,
        7,
        8,
        16,
        0x7F,
        0x80,
        0xFF,
        0x100,
        0x7FFF,
        0x8000,
        0xFFFF,
        0x1_0000,
        0x7FFF_FFFF,
        0x8000_0000,
        0xFFFF_FFFE,
        0xFFFF_FFFF,
        0x7FFF_FFFF_FFFF_FFFF,
        u64::MAX,
        file_len as u64,
        file_len as u64 + 1,
        (file_len as u64).saturating_sub(1),
        (file_len as u64) * 1_000,
        rng.next(),
    ];
    rng.pick(&candidates) & max
}

// --- Mutation -----------------------------------------------------------------

fn mutate(rng: &mut Rng, seed: &Seed, others: &[Seed]) -> (Vec<u8>, String) {
    let mut bytes = seed.bytes.clone();
    let mut recipe = Vec::new();
    let rounds = 1 + rng.below(3);
    for _ in 0..rounds {
        let len = bytes.len();
        match rng.below(10) {
            0 => {
                // Truncate, biased toward the header.
                let cut = if rng.chance(50) {
                    rng.below(len.min(256) + 1)
                } else {
                    rng.below(len + 1)
                };
                bytes.truncate(cut);
                recipe.push(format!("trunc{cut}"));
            }
            1 if len > 0 => {
                let flips = 1 + rng.below(8);
                for _ in 0..flips {
                    let at = if rng.chance(60) {
                        rng.below(len.min(512))
                    } else {
                        rng.below(len)
                    };
                    bytes[at] ^= 1 << rng.below(8);
                }
                recipe.push(format!("flip{flips}"));
            }
            2..=4 => {
                let fields = fields(seed.container, &bytes);
                if fields.is_empty() {
                    continue;
                }
                let field = *rng.pick(&fields);
                let value = interesting(rng, field.width, len);
                write_field(&mut bytes, field, value);
                recipe.push(format!("field@{}={value:#x}", field.offset));
            }
            5 if len >= 4 => {
                let at = rng.below(len - 3).min(len.min(1024).saturating_sub(4));
                let width = if rng.chance(50) { 4 } else { 2 };
                let field = Field {
                    offset: at,
                    width: width.min(len - at),
                    big_endian: rng.chance(50),
                };
                let value = interesting(rng, field.width, len);
                write_field(&mut bytes, field, value);
                recipe.push(format!("raw@{at}={value:#x}"));
            }
            6 if len > 1 => {
                let start = rng.below(len);
                let end = (start + 1 + rng.below(512)).min(len);
                bytes.drain(start..end);
                recipe.push(format!("del{start}..{end}"));
            }
            7 if len > 1 => {
                let start = rng.below(len);
                let end = (start + 1 + rng.below(512)).min(len);
                let copy: Vec<u8> = bytes[start..end].to_vec();
                let at = rng.below(len);
                let repeat = 1 + rng.below(4);
                for _ in 0..repeat {
                    bytes.splice(at..at, copy.iter().copied());
                }
                recipe.push(format!("dup{start}..{end}x{repeat}@{at}"));
            }
            8 => {
                let other = rng.pick(others);
                let keep = rng.below(len + 1);
                let from = rng.below(other.bytes.len() + 1);
                bytes.truncate(keep);
                bytes.extend_from_slice(&other.bytes[from..]);
                recipe.push(format!("splice{keep}+{}@{from}", other.name));
            }
            _ if len > 0 => {
                let at = rng.below(len);
                let run = (1 + rng.below(32)).min(len - at);
                for byte in &mut bytes[at..at + run] {
                    *byte = rng.next() as u8;
                }
                recipe.push(format!("rand{at}+{run}"));
            }
            _ => {}
        }
    }
    (bytes, recipe.join(","))
}

// --- Running one input --------------------------------------------------------

/// A broken guarantee: any of these fails the test.
// The payloads are read through `Debug` in failure reports.
#[allow(dead_code)]
#[derive(Debug)]
enum Problem {
    /// The parent panicked: in a release build that aborts the app.
    ParentPanic(String),
    /// The parent did not return in time: the import would hang.
    ParentHang,
    /// The parent allocated more than the output it received justifies.
    ParentAllocation(usize),
    /// Decoded samples broke the contract.
    BadSamples,
    /// Our own worker broke its protocol, or could not start.
    Protocol(String),
}

impl Problem {
    fn kind(&self) -> String {
        match self {
            Problem::ParentPanic(message) => {
                format!(
                    "parent panic: {}",
                    message.chars().take(90).collect::<String>()
                )
            }
            Problem::ParentHang => "parent hang".into(),
            Problem::ParentAllocation(_) => "parent allocation".into(),
            Problem::BadSamples => "bad samples".into(),
            Problem::Protocol(kind) => format!("protocol: {kind}"),
        }
    }
}

/// What one input did, for the report.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Verdict {
    Decoded,
    /// A fixed failure message from the worker.
    Message(&'static str),
    /// Contained in the child: a crash (with its site, from a test worker), a
    /// kill at the deadline, or a kill at the memory ceiling.
    Contained(String),
}

struct Outcome {
    problem: Option<Problem>,
    verdict: Option<Verdict>,
    elapsed: Duration,
}

/// The crash site without the registry prefix, so the report stays short.
fn crash_site(detail: &str) -> String {
    let detail = detail
        .rsplit_once("/registry/src/")
        .map(|(_, rest)| rest.split_once('/').map_or(rest, |(_, rest)| rest))
        .unwrap_or(detail);
    detail.chars().take(140).collect()
}

fn run_path(path: &Path) -> Outcome {
    let (executable, environment) = test_worker_spawn();
    let path = path.to_path_buf();
    let (sender, receiver) = mpsc::channel();
    let started = Instant::now();
    let parent = std::thread::Builder::new()
        .name("decode-fuzz-parent".into())
        .spawn(move || {
            let outcome = crate::alloc_watch::watch(|| {
                run_worker(&executable, &environment, &path, harness_limits())
            });
            let _ = sender.send(outcome);
        })
        .expect("spawn parent thread");
    let received = receiver.recv_timeout(PARENT_LIMIT);
    let elapsed = started.elapsed();
    let (outcome, report) = match received {
        Ok(value) => {
            let _ = parent.join();
            value
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            return Outcome {
                problem: Some(Problem::ParentHang),
                verdict: None,
                elapsed,
            };
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            let message = match parent.join() {
                Err(payload) => payload
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| payload.downcast_ref::<&str>().map(|s| s.to_string()))
                    .unwrap_or_else(|| "non-string panic".into()),
                Ok(()) => "ended without a result".into(),
            };
            return Outcome {
                problem: Some(Problem::ParentPanic(message)),
                verdict: None,
                elapsed,
            };
        }
    };
    let mut received_bytes = 0;
    let (problem, verdict) = match outcome {
        WorkerOutcome::Decoded(samples) => {
            received_bytes = samples.len() * 4;
            let good = !samples.is_empty()
                && samples.len() <= MAX_IMPORT_SAMPLES
                && samples
                    .iter()
                    .all(|s| s.is_finite() && (-1.0..=1.0).contains(s));
            if good {
                (None, Some(Verdict::Decoded))
            } else {
                (Some(Problem::BadSamples), None)
            }
        }
        WorkerOutcome::Failed(failure) => (None, Some(Verdict::Message(failure.user_message()))),
        WorkerOutcome::Crashed {
            detail: Some(detail),
            ..
        } => (
            None,
            Some(Verdict::Contained(format!("crash {}", crash_site(&detail)))),
        ),
        WorkerOutcome::Crashed {
            exit_code,
            exit_signal,
            detail: None,
        } => (
            None,
            Some(Verdict::Contained(format!(
                "crash without a panic report (exit {exit_code:?}, signal {exit_signal:?})"
            ))),
        ),
        WorkerOutcome::TimedOut => (
            None,
            Some(Verdict::Contained("hang, killed at deadline".into())),
        ),
        WorkerOutcome::TooMuchMemory => (
            None,
            Some(Verdict::Contained("memory, killed at ceiling".into())),
        ),
        WorkerOutcome::Malformed => (Some(Problem::Protocol("malformed".into())), None),
        WorkerOutcome::Unavailable => (Some(Problem::Protocol("unavailable".into())), None),
    };
    // The parent's buffers follow the bytes it received: the response reader's
    // 64 KiB chunk, the sample vector's growth, and small bookkeeping.
    let allowed = (1 << 20) + received_bytes * 2;
    let problem = problem.or_else(|| {
        (report.largest_request > allowed)
            .then_some(Problem::ParentAllocation(report.largest_request))
    });
    Outcome {
        problem,
        verdict,
        elapsed,
    }
}

fn failure_dir() -> PathBuf {
    std::env::temp_dir().join("murmur-decode-fuzz-failures")
}

fn keep_contained() -> bool {
    std::env::var_os("MURMUR_DECODE_FUZZ_KEEP_CONTAINED").is_some()
}

#[derive(Default)]
struct Stats {
    inputs: u64,
    verdicts: BTreeMap<Verdict, u64>,
    failures: Vec<String>,
    /// Failure counts by kind.
    kinds: BTreeMap<String, u64>,
    slowest: Duration,
}

impl Stats {
    fn save(label: &str, bytes: &[u8], extension: &str) -> String {
        let dir = failure_dir();
        let _ = std::fs::create_dir_all(&dir);
        let safe: String = label
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .take(120)
            .collect();
        let path = dir.join(format!("{safe}.{extension}"));
        if std::fs::write(&path, bytes).is_ok() {
            format!(" saved {}", path.display())
        } else {
            String::new()
        }
    }

    fn record(&mut self, label: &str, bytes: Option<&[u8]>, extension: &str, outcome: Outcome) {
        self.inputs += 1;
        self.slowest = self.slowest.max(outcome.elapsed);
        if let Some(verdict) = outcome.verdict {
            if let (Verdict::Contained(_), Some(bytes), true) = (&verdict, bytes, keep_contained())
            {
                Self::save(label, bytes, extension);
            }
            *self.verdicts.entry(verdict).or_default() += 1;
        }
        if let Some(problem) = outcome.problem {
            *self.kinds.entry(problem.kind()).or_default() += 1;
            let saved = bytes
                .map(|b| Self::save(label, b, extension))
                .unwrap_or_default();
            self.failures
                .push(format!("{label} [.{extension}]: {problem:?}{saved}"));
        }
    }

    fn merge(&mut self, other: Stats) {
        self.inputs += other.inputs;
        for (verdict, count) in other.verdicts {
            *self.verdicts.entry(verdict).or_default() += count;
        }
        for (kind, count) in other.kinds {
            *self.kinds.entry(kind).or_default() += count;
        }
        self.failures.extend(other.failures);
        self.slowest = self.slowest.max(other.slowest);
    }

    fn count(&self, wanted: impl Fn(&Verdict) -> bool) -> u64 {
        self.verdicts
            .iter()
            .filter(|(verdict, _)| wanted(verdict))
            .map(|(_, count)| count)
            .sum()
    }

    fn summary(&self) -> String {
        let contained = self.count(|v| matches!(v, Verdict::Contained(_)));
        let mut text = format!(
            "{} inputs: {} decoded, {} clean failure messages, {} contained in the worker, {} broken guarantees; slowest {:?}\n",
            self.inputs,
            self.count(|v| *v == Verdict::Decoded),
            self.count(|v| matches!(v, Verdict::Message(_))),
            contained,
            self.failures.len(),
            self.slowest,
        );
        for (verdict, count) in &self.verdicts {
            match verdict {
                Verdict::Decoded => {}
                Verdict::Message(message) => {
                    text.push_str(&format!("  {count:>7} x message: {message}\n"))
                }
                Verdict::Contained(what) => {
                    text.push_str(&format!("  {count:>7} x contained: {what}\n"))
                }
            }
        }
        for (kind, count) in &self.kinds {
            text.push_str(&format!("  {count:>7} x BROKEN {kind}\n"));
        }
        for failure in self.failures.iter().take(40) {
            text.push_str(&format!("  BROKEN {failure}\n"));
        }
        text
    }
}

fn run_bytes(dir: &Path, stats: &mut Stats, label: &str, bytes: &[u8], extension: &str) {
    let name = if extension.is_empty() {
        format!("input-{}", stats.inputs)
    } else {
        format!("input-{}.{extension}", stats.inputs)
    };
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    let outcome = run_path(&path);
    let _ = std::fs::remove_file(&path);
    stats.record(label, Some(bytes), extension, outcome);
}

#[derive(Clone, Copy)]
enum Budget {
    Inputs(u64),
    Time(Duration),
}

fn run_campaign(rng_seed: u64, budget: Budget) -> Stats {
    let seeds = seeds();
    let dir = tempfile::tempdir().unwrap();
    let mut stats = Stats::default();
    let mut rng = Rng(rng_seed);
    let started = Instant::now();
    let mut round = 0u64;
    loop {
        match budget {
            Budget::Inputs(n) if stats.inputs >= n => break,
            Budget::Time(limit) if started.elapsed() >= limit => break,
            _ => {}
        }
        let seed = &seeds[(round as usize) % seeds.len()];
        round += 1;
        let (bytes, recipe) = mutate(&mut rng, seed, &seeds);
        let extension = if rng.chance(75) {
            seed.extension
        } else {
            *rng.pick(EXTENSIONS)
        };
        let label = format!("{rng_seed:x}-{round}-{}-{recipe}", seed.name);
        run_bytes(dir.path(), &mut stats, &label, &bytes, extension);
    }
    stats
}

// --- Tests --------------------------------------------------------------------

#[test]
fn every_seed_decodes_or_fails_cleanly_unmutated() {
    let dir = tempfile::tempdir().unwrap();
    let mut stats = Stats::default();
    for seed in seeds() {
        run_bytes(
            dir.path(),
            &mut stats,
            &seed.name,
            &seed.bytes,
            seed.extension,
        );
    }
    assert!(stats.failures.is_empty(), "{}", stats.summary());
    // WAV, MP3, AAC and ALAC seeds decode; AIFF and CAF have no reader.
    assert_eq!(
        stats.count(|v| *v == Verdict::Decoded),
        11,
        "{}",
        stats.summary()
    );
    assert_eq!(
        stats.count(|v| *v == Verdict::Message(DecodeFailure::UnsupportedFormat.user_message())),
        3,
        "{}",
        stats.summary()
    );
}

fn seed_bytes(name: &str) -> Vec<u8> {
    seeds()
        .into_iter()
        .find(|seed| seed.name == name)
        .unwrap_or_else(|| panic!("no seed {name}"))
        .bytes
}

fn with_field(
    bytes: &[u8],
    container: Container,
    pick: impl Fn(&[u8], &Field) -> bool,
    value: u64,
) -> Vec<u8> {
    let mut bytes = bytes.to_vec();
    let field = *fields(container, &bytes)
        .iter()
        .find(|field| pick(&bytes, field))
        .expect("field present");
    write_field(&mut bytes, field, value);
    bytes
}

/// The offset of the first MP4 atom of `kind`.
fn atom_offset(bytes: &[u8], kind: &[u8; 4]) -> usize {
    bytes
        .windows(4)
        .position(|window| window == kind)
        .expect("atom present")
        - 4
}

fn expect(path: &Path, wanted: &[&str], label: &str) -> Verdict {
    let outcome = run_path(path);
    assert!(outcome.problem.is_none(), "{label}: {:?}", outcome.problem);
    let verdict = outcome.verdict.expect("verdict");
    let text = match &verdict {
        Verdict::Decoded => "decoded".to_string(),
        Verdict::Message(message) => message.to_string(),
        Verdict::Contained(what) => format!("contained {what}"),
    };
    println!("{label}: {text}");
    assert!(
        wanted.iter().any(|w| text.starts_with(w)),
        "{label}: got {text}, wanted one of {wanted:?}"
    );
    verdict
}

/// Hand-picked damage a user could plausibly pick, each with its exact result.
#[test]
fn edge_cases_get_a_clear_result() {
    let dir = tempfile::tempdir().unwrap();
    let write = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    };
    let empty = DecodeFailure::Empty.user_message();
    let unsupported = DecodeFailure::UnsupportedFormat.user_message();
    let damaged = DecodeFailure::Damaged.user_message();
    let no_track = DecodeFailure::NoSupportedAudioTrack.user_message();
    let no_audio = DecodeFailure::NoDecodableAudio.user_message();
    let crashed = DecodeFailure::WorkerCrashed.user_message();

    expect(&write("zero.wav", b""), &[empty], "zero-length");
    expect(&write("one.mp3", b"\xff"), &[unsupported], "one byte");
    expect(
        &write("text.m4a", b"Synthetic text, not audio.\n"),
        &[unsupported],
        "text",
    );
    expect(
        dir.path(),
        &[DecodeFailure::NotAFile.user_message()],
        "directory",
    );
    expect(
        &dir.path().join("missing.wav"),
        &[DecodeFailure::NotFound.user_message()],
        "missing",
    );

    // Wrong extensions: the content decides, never the name.
    let wav = seed_bytes("seed.wav");
    let aac = seed_bytes("seed-aac.m4a");
    expect(
        &write("wav-named.mp3", &wav),
        &["decoded"],
        "WAV named .mp3",
    );
    expect(
        &write("aac-named.wav", &aac),
        &["decoded"],
        "M4A named .wav",
    );
    expect(
        &write("mp3-named.m4a", &seed_bytes("seed.mp3")),
        &["decoded"],
        "MP3 named .m4a",
    );
    expect(
        &write("aiff-named.wav", &seed_bytes("seed.aiff")),
        &[unsupported],
        "AIFF named .wav",
    );
    expect(
        &write("caf-named.m4a", &seed_bytes("seed-alac.caf")),
        &[unsupported],
        "CAF named .m4a",
    );

    // Truncation mid-header and mid-data.
    expect(
        &write("cut-header.wav", &wav[..30]),
        &[unsupported, damaged],
        "WAV cut in header",
    );
    expect(
        &write("cut-data.wav", &wav[..wav.len() / 2]),
        &["decoded"],
        "WAV cut in data",
    );
    expect(
        &write("cut-moov.m4a", &aac[..aac.len() / 3]),
        &[unsupported, damaged, no_audio],
        "M4A cut early",
    );

    // Headers that declare enormous lengths.
    let riff = |b: &[u8], f: &Field, at: usize| f.offset == at && b.len() > at;
    let data_at = wav.windows(4).position(|w| w == b"data").unwrap() + 4;
    let huge_data = with_field(
        &wav,
        Container::Riff,
        |b, f| riff(b, f, data_at),
        0xFFFF_FFFF,
    );
    expect(
        &write("huge-data.wav", &huge_data),
        &[damaged],
        "WAV data chunk declaring 4 GiB inside a small RIFF",
    );
    // A streaming recorder writes both sizes as 0xFFFFFFFF; it still decodes.
    expect(
        &write(
            "streaming.wav",
            &with_field(
                &huge_data,
                Container::Riff,
                |b, f| riff(b, f, 4),
                0xFFFF_FFFF,
            ),
        ),
        &["decoded"],
        "WAV with RIFF and data sizes unknown",
    );
    expect(
        &write(
            "huge-riff.wav",
            &with_field(&wav, Container::Riff, |b, f| riff(b, f, 4), 0xFFFF_FFFF),
        ),
        &["decoded"],
        "RIFF size declaring 4 GiB",
    );
    let stsz = atom_offset(&aac, b"stsz");
    expect(
        &write(
            "huge-stsz.m4a",
            &with_field(
                &aac,
                Container::Mp4,
                |_, f| f.offset == stsz + 16,
                0xFFFF_FFFF,
            ),
        ),
        &[unsupported, damaged, no_audio, crashed, "contained"],
        "stsz declaring 4 billion samples",
    );
    let moov = atom_offset(&aac, b"moov");
    expect(
        &write(
            "huge-moov.m4a",
            &with_field(&aac, Container::Mp4, |_, f| f.offset == moov, 0xFFFF_FFF0),
        ),
        &[
            unsupported,
            damaged,
            no_audio,
            no_track,
            crashed,
            "contained",
        ],
        "moov declaring 4 GiB",
    );
    let alac = seed_bytes("seed-alac.m4a");
    let cookie = alac
        .windows(4)
        .rposition(|w| w == b"alac")
        .expect("alac cookie atom")
        + 8;
    expect(
        &write(
            "huge-alac-frame.m4a",
            &with_field(
                &alac,
                Container::Mp4,
                |_, f| f.offset == cookie,
                0xFFFF_FFFF,
            ),
        ),
        &[damaged],
        "ALAC frame length of 4 billion",
    );
}

/// One input per distinct crash site the soak found in symphonia 0.5.5, plus
/// one that drove the child past the memory ceiling (see the README beside
/// them). Each crashed or exhausted the decoder in-process; through the worker
/// each must end as a fixed failure message, with the app untouched.
#[test]
fn every_known_decoder_crash_ends_as_a_clear_failure() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/audio_decode/robustness/regressions");
    let mut paths: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.extension().is_some_and(|e| e != "md"))
        .collect();
    paths.sort();
    assert_eq!(paths.len(), 19, "{paths:?}");
    for path in paths {
        let outcome = run_path(&path);
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        println!("{name}: {:?}", outcome.verdict);
        assert!(outcome.problem.is_none(), "{name}: {:?}", outcome.problem);
        assert!(
            matches!(
                outcome.verdict,
                Some(Verdict::Message(_)) | Some(Verdict::Contained(_))
            ),
            "{name}: {:?}",
            outcome.verdict
        );
    }
}

#[test]
fn randomized_mutations_keep_every_guarantee() {
    let stats = run_campaign(0x6d75_726d_7572, Budget::Inputs(RANDOMIZED_INPUTS));
    println!("{}", stats.summary());
    assert!(stats.failures.is_empty(), "{}", stats.summary());
    assert!(
        stats.count(|v| *v == Verdict::Decoded) > 0,
        "{}",
        stats.summary()
    );
}

/// Each input spawns a worker child; this many keep the test to a few seconds.
const RANDOMIZED_INPUTS: u64 = 150;

#[test]
#[ignore = "soak: set MURMUR_DECODE_FUZZ_SECS (default 600)"]
fn soak() {
    let seconds = std::env::var("MURMUR_DECODE_FUZZ_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(600);
    let jobs: u64 = std::env::var("MURMUR_DECODE_FUZZ_JOBS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4)
        .max(1);
    let rng_seed = std::env::var("MURMUR_DECODE_FUZZ_SEED")
        .ok()
        .and_then(|v| u64::from_str_radix(v.trim_start_matches("0x"), 16).ok())
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos() as u64
        });
    let budget = Budget::Time(Duration::from_secs(seconds));
    let workers: Vec<_> = (0..jobs)
        .map(|job| std::thread::spawn(move || run_campaign(rng_seed.wrapping_add(job), budget)))
        .collect();
    let mut stats = Stats::default();
    for worker in workers {
        stats.merge(worker.join().expect("campaign thread"));
    }
    println!("seed {rng_seed:x} x {jobs} jobs: {}", stats.summary());
    assert!(
        stats.failures.is_empty(),
        "seed {rng_seed:x}: {}",
        stats.summary()
    );
}

/// Re-run saved inputs (`MURMUR_DECODE_FUZZ_REPLAY=<dir>`) and print each
/// one's verdict, to triage a soak's findings.
#[test]
#[ignore = "replay: set MURMUR_DECODE_FUZZ_REPLAY to a directory of inputs"]
fn replay() {
    let dir = PathBuf::from(std::env::var_os("MURMUR_DECODE_FUZZ_REPLAY").expect("directory"));
    let mut paths: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .collect();
    paths.sort();
    let mut stats = Stats::default();
    for path in paths {
        let outcome = run_path(&path);
        println!(
            "{:?}\t{:?}\t{}",
            outcome.verdict,
            outcome.problem,
            path.file_name().unwrap().to_string_lossy()
        );
        stats.record(&path.to_string_lossy(), None, "", outcome);
    }
    println!("{}", stats.summary());
    assert!(stats.failures.is_empty(), "{}", stats.summary());
}
