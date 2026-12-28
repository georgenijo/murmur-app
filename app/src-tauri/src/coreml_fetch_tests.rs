//! Real HTTP against a loopback server that can drop, stall, ignore `Range`,
//! change or weaken ETags, redirect, throttle and serve wrong bytes.
use super::*;
use crate::transcriber::COREML_MODEL_NAME;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Clone, Copy, PartialEq)]
enum Etag {
    Strong,
    Weak,
    Missing,
    /// A different strong value on every reply.
    Changing,
}

struct Behaviour {
    etag: Etag,
    range: bool,
    redirect: bool,
    /// Bytes per second for the whole server; 0 is unlimited.
    rate: u64,
    /// (path part, absolute byte to stop at, times left)
    drop: Option<(String, usize, u32)>,
    stall: Option<(String, usize, u32)>,
    /// (path part, status, times left)
    status: Option<(String, u16, u32)>,
}

struct State {
    content: HashMap<String, Vec<u8>>,
    behave: Behaviour,
    /// (path, first byte requested, body bytes written)
    log: Vec<(String, usize, usize)>,
}

struct Host {
    base: String,
    state: Arc<Mutex<State>>,
    stop: Arc<AtomicBool>,
}

impl Host {
    fn new(content: HashMap<String, Vec<u8>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(State {
            content,
            behave: Behaviour {
                etag: Etag::Strong,
                range: true,
                redirect: false,
                rate: 0,
                drop: None,
                stall: None,
                status: None,
            },
            log: Vec::new(),
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let (shared, stopped) = (state.clone(), stop.clone());
        std::thread::spawn(move || {
            for socket in listener.incoming().flatten() {
                if stopped.load(Ordering::SeqCst) {
                    return;
                }
                let (shared, stopped) = (shared.clone(), stopped.clone());
                std::thread::spawn(move || serve(socket, &shared, &stopped));
            }
        });
        Self { base, state, stop }
    }
    fn set(&self, change: impl FnOnce(&mut Behaviour)) {
        change(&mut self.state.lock().unwrap().behave);
    }
    fn sent(&self) -> usize {
        self.state.lock().unwrap().log.iter().map(|e| e.2).sum()
    }
    fn starts(&self, path: &str) -> Vec<usize> {
        let state = self.state.lock().unwrap();
        state
            .log
            .iter()
            .filter(|e| e.0 == path)
            .map(|e| e.1)
            .collect()
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.base.trim_start_matches("http://"));
    }
}

fn take<T: Clone>(rule: &mut Option<(String, T, u32)>, path: &str) -> Option<T> {
    match rule {
        Some((part, value, left)) if *left > 0 && path.contains(part.as_str()) => {
            *left -= 1;
            Some(value.clone())
        }
        _ => None,
    }
}

fn serve(mut socket: TcpStream, shared: &Mutex<State>, stop: &AtomicBool) {
    let mut request = Vec::new();
    let mut byte = [0];
    while !request.ends_with(b"\r\n\r\n") {
        if socket.read(&mut byte).unwrap_or(0) == 0 {
            return;
        }
        request.push(byte[0]);
    }
    let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
    let raw = request.split(' ').nth(1).unwrap().to_string();
    let (path, body, start, head, rate, entry, drop_at, stall_at) = {
        let mut state = shared.lock().unwrap();
        if state.behave.redirect && !raw.starts_with("/cdn") {
            let reply = format!("HTTP/1.1 302 Found\r\nLocation: /cdn{raw}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            let _ = socket.write_all(reply.as_bytes());
            return;
        }
        let path = raw
            .trim_start_matches("/cdn")
            .trim_start_matches('/')
            .to_string();
        if let Some(status) = take(&mut state.behave.status, &path) {
            state.log.push((path, 0, 0));
            let reply =
                format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            let _ = socket.write_all(reply.as_bytes());
            return;
        }
        // Requests are lowercased, so match names the same way.
        let Some((name, body)) = state
            .content
            .iter()
            .find(|(name, _)| name.to_ascii_lowercase() == path)
            .map(|(name, body)| (name.clone(), body.clone()))
        else {
            let _ = socket
                .write_all(b"HTTP/1.1 404 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        };
        let asked = request
            .lines()
            .find_map(|line| line.strip_prefix("range: bytes="))
            .and_then(|range| range.trim_end_matches('-').parse::<usize>().ok())
            .unwrap_or(0);
        let start = if state.behave.range { asked } else { 0 };
        let mut head = if start > 0 {
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{}/{}\r\n",
                body.len() - 1,
                body.len()
            )
        } else {
            "HTTP/1.1 200 OK\r\n".to_string()
        };
        match state.behave.etag {
            Etag::Strong => head += "ETag: \"v1\"\r\n",
            Etag::Weak => head += "ETag: W/\"v1\"\r\n",
            Etag::Changing => head += &format!("ETag: \"v{}\"\r\n", state.log.len()),
            Etag::Missing => {}
        }
        head += &format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            body.len() - start
        );
        let drop_at = take(&mut state.behave.drop, &name);
        let stall_at = take(&mut state.behave.stall, &name);
        state.log.push((name.clone(), asked, 0));
        let entry = state.log.len() - 1;
        let rate = state.behave.rate;
        (name, body, start, head, rate, entry, drop_at, stall_at)
    };
    let _ = path;
    if socket.write_all(head.as_bytes()).is_err() {
        return;
    }
    let (began, mut at) = (Instant::now(), start);
    while at < body.len() {
        let mut end = (at + 16 * 1024).min(body.len());
        for limit in [drop_at, stall_at].into_iter().flatten() {
            if at < limit {
                end = end.min(limit);
            }
        }
        if drop_at.is_some_and(|limit| at >= limit) {
            return;
        }
        if stall_at.is_some_and(|limit| at >= limit) {
            while !stop.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(20));
            }
            return;
        }
        if socket.write_all(&body[at..end]).is_err() {
            return;
        }
        shared.lock().unwrap().log[entry].2 += end - at;
        at = end;
        if rate > 0 {
            let due = Duration::from_secs_f64((at - start) as f64 / rate as f64);
            std::thread::sleep(due.saturating_sub(began.elapsed()));
        }
    }
}

const BIG: &str = "Encoder.mlmodelc/weights/weight.bin";
const BIG_BYTES: usize = 3 * 1024 * 1024;

/// The real manifest's paths with small distinct contents and one 3 MiB file.
fn model() -> HashMap<String, Vec<u8>> {
    manifest(COREML_MODEL_NAME)
        .into_iter()
        .enumerate()
        .map(|(index, file)| {
            let length = if file.path == BIG {
                BIG_BYTES
            } else {
                40_000 + index
            };
            let body = (0..length)
                .map(|at| (at * 31 + at / 251 + index) as u8)
                .collect();
            (file.path, body)
        })
        .collect()
}

fn files(content: &HashMap<String, Vec<u8>>) -> Vec<ModelFile> {
    let mut files: Vec<_> = content
        .iter()
        .map(|(path, body)| ModelFile {
            path: path.clone(),
            bytes: body.len() as u64,
            sha256: format!("{:x}", Sha256::digest(body)),
        })
        .collect();
    files.sort_by_key(|file| (file.bytes, file.path.clone()));
    files
}

struct Rig {
    host: Host,
    files: Vec<ModelFile>,
    total: usize,
    root: tempfile::TempDir,
    cancel: Cancellation,
}

impl Rig {
    fn new() -> Self {
        let content = model();
        Self {
            files: files(&content),
            total: content.values().map(Vec::len).sum(),
            host: Host::new(content),
            root: tempfile::tempdir().unwrap(),
            cancel: Cancellation::default(),
        }
    }
    fn cache(&self) -> PathBuf {
        self.root.path().join("parakeet-tdt-0.6b-v3")
    }
    fn staging(&self) -> PathBuf {
        self.root.path().join(STAGING_DIR)
    }
    fn partial(&self) -> PathBuf {
        self.staging().join("partial").join(BIG.replace('/', "__"))
    }
    async fn run_with(
        &self,
        cancel: &Cancellation,
        progress: impl FnMut(u64, u64),
    ) -> Result<(), FetchError> {
        Fetch {
            base: self.host.base.clone(),
            files: self.files.clone(),
            cache: &self.cache(),
            cancel,
            idle: Duration::from_millis(400),
            backoff: Duration::from_millis(1),
        }
        .run(progress)
        .await
    }
    async fn run(&self) -> Result<(), FetchError> {
        self.run_with(&self.cancel, |_, _| {}).await
    }
    fn published(&self) -> bool {
        self.files
            .iter()
            .all(|f| file_matches(&self.cache(), &f.path, f.bytes, &f.sha256))
    }
}

#[test]
fn manifest_is_the_whole_repository_folder_and_safe_to_join() {
    for (model, count, bytes) in [
        (COREML_MODEL_NAME, 23, 483_257_242),
        (COREML_ULTRA_MODEL_NAME, 20, 632_314_500),
    ] {
        let files = manifest(model);
        assert_eq!(files.len(), count);
        assert_eq!(files.iter().map(|f| f.bytes).sum::<u64>(), bytes);
        assert!(files.is_sorted_by_key(|f| f.bytes), "metadata comes first");
        for file in &files {
            assert!(file.sha256.len() == 64 && file.bytes > 0);
            assert!(!file.path.contains("..") && !file.path.starts_with('/'));
        }
    }
}

#[test]
fn an_interrupted_download_of_one_model_never_counts_for_the_other() {
    let v3 = Path::new("/models/parakeet-tdt-0.6b-v3");
    let ultra = Path::new("/models/parakeet-ultra");
    assert_eq!(
        staging_dir(v3),
        Some(Path::new("/models").join(STAGING_DIR))
    );
    assert_ne!(staging_dir(v3), staging_dir(ultra));
    assert_eq!(
        staging_dir(ultra).unwrap().parent(),
        Some(Path::new("/models"))
    );
}

#[tokio::test]
async fn clean_install_publishes_the_layout_fluidaudio_expects() {
    let rig = Rig::new();
    let mut seen = Vec::new();
    rig.run_with(&rig.cancel, |n, total| seen.push((n, total)))
        .await
        .unwrap();
    assert!(rig.published());
    assert_eq!(rig.host.sent(), rig.total);
    assert!(seen.is_sorted_by_key(|p| p.0));
    assert_eq!(seen.last(), Some(&(rig.total as u64, rig.total as u64)));
    assert!(!rig.root.path().join(PUBLISH_DIR).exists());
    // FluidAudio deletes its cache when a load fails: the staged copy puts it
    // back without the network.
    fs::remove_dir_all(rig.cache()).unwrap();
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!(rig.host.sent(), rig.total);
    discard_staging(&rig.cache());
    assert!(!rig.staging().exists() && rig.published());
}

#[tokio::test]
async fn a_drop_in_each_file_resumes_without_refetching_a_byte() {
    let rig = Rig::new();
    for file in &rig.files {
        let _ = fs::remove_dir_all(rig.cache());
        let _ = fs::remove_dir_all(rig.staging());
        rig.host.state.lock().unwrap().log.clear();
        let at = file.bytes as usize * 98 / 100;
        rig.host.set(|b| b.drop = Some((file.path.clone(), at, 1)));
        rig.run().await.unwrap();
        assert!(rig.published(), "{}", file.path);
        assert_eq!(rig.host.starts(&file.path).len(), 2, "{}", file.path);
        // Bytes in flight at the drop may be lost, never a finished file.
        let resumed_at = rig.host.starts(&file.path)[1];
        assert_eq!(
            rig.host.sent(),
            rig.total + (at - resumed_at),
            "{}",
            file.path
        );
        assert!(at - resumed_at <= 64 * 1024, "{}", file.path);
    }
}

#[tokio::test]
async fn weak_missing_or_changing_etags_and_redirects_still_resume() {
    for etag in [Etag::Weak, Etag::Missing, Etag::Changing] {
        let rig = Rig::new();
        rig.host.set(|b| {
            b.etag = etag;
            b.redirect = true;
            b.drop = Some((BIG.into(), BIG_BYTES / 2, 1));
        });
        rig.run().await.unwrap();
        assert!(rig.published());
        assert!(rig.host.starts(BIG)[1] > 0);
        assert!(rig.host.sent() < rig.total + 64 * 1024);
    }
}

#[tokio::test]
async fn a_server_that_ignores_range_restarts_only_that_file() {
    let rig = Rig::new();
    rig.host.set(|b| {
        b.range = false;
        b.drop = Some((BIG.into(), BIG_BYTES / 2, 1));
    });
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!(rig.host.sent(), rig.total + BIG_BYTES / 2);
}

#[tokio::test]
async fn retries_are_bounded_when_no_new_bytes_arrive() {
    // Ignoring Range and dropping at the same point never gets further, so
    // the bytes sent again must not renew the budget.
    let rig = Rig::new();
    rig.host.set(|b| {
        b.range = false;
        b.drop = Some((BIG.into(), BIG_BYTES / 2, u32::MAX));
    });
    assert!(matches!(rig.run().await, Err(FetchError::Failed(_))));
    assert_eq!(rig.host.starts(BIG).len() as u32, 1 + MAX_RETRIES);
    assert!(rig.partial().exists() && !rig.cache().exists());
}

#[tokio::test]
async fn many_drops_finish_while_each_one_adds_bytes() {
    let rig = Rig::new();
    // Eight drops, 300 kB apart: more than MAX_RETRIES in total.
    let step = 300_000;
    rig.host.set(|b| b.drop = Some((BIG.into(), step, 1)));
    let host = rig.host.state.clone();
    let mut next = step;
    rig.run_with(&rig.cancel, |_, _| {
        let mut state = host.lock().unwrap();
        if matches!(state.behave.drop, Some((_, _, 0))) && next + 600_000 < BIG_BYTES {
            next += 300_000;
            state.behave.drop = Some((BIG.into(), next, 1));
        }
    })
    .await
    .unwrap();
    assert!(rig.published());
    assert!(rig.host.starts(BIG).len() as u32 > 1 + MAX_RETRIES);
    assert!(rig.host.sent() < rig.total + 512 * 1024);
}

#[tokio::test]
async fn a_silent_stall_ends_by_itself_and_resumes() {
    let rig = Rig::new();
    rig.host
        .set(|b| b.stall = Some((BIG.into(), BIG_BYTES / 2, 1)));
    let began = Instant::now();
    rig.run().await.unwrap();
    assert!(began.elapsed() >= Duration::from_millis(400));
    assert!(rig.published());
    assert!(rig.host.starts(BIG)[1] > 0);
    assert!(rig.host.sent() < rig.total + 64 * 1024);
}

#[tokio::test]
async fn a_busy_server_does_not_cost_the_partial() {
    let rig = Rig::new();
    rig.host
        .set(|b| b.drop = Some((BIG.into(), BIG_BYTES / 2, u32::MAX)));
    rig.run().await.unwrap_err();
    let kept = fs::metadata(rig.partial()).unwrap().len();
    rig.host.set(|b| {
        b.drop = None;
        b.status = Some((BIG.into(), 503, 2));
    });
    let before = rig.host.sent();
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!(rig.host.sent() - before, BIG_BYTES - kept as usize);
}

#[tokio::test]
async fn cancel_keeps_bytes_and_retry_continues() {
    let rig = Rig::new();
    let cancel = Cancellation::default();
    let small = rig.total - BIG_BYTES;
    let result = rig
        .run_with(&cancel, |n, _| {
            if n as usize > small + BIG_BYTES / 2 {
                cancel.cancel();
            }
        })
        .await;
    assert_eq!(result, Err(FetchError::Cancelled));
    assert!(!rig.cache().exists(), "nothing partial is ever published");
    let kept = fs::metadata(rig.partial()).unwrap().len() as usize;
    assert!(kept > BIG_BYTES / 2);
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!(rig.host.starts(BIG), vec![0, kept]);
}

#[tokio::test]
async fn cancel_interrupts_the_wait_between_retries() {
    let rig = Rig::new();
    rig.host
        .set(|b| b.status = Some(("".into(), 503, u32::MAX)));
    let cache = rig.cache();
    let fetch = Fetch {
        base: rig.host.base.clone(),
        files: rig.files.clone(),
        cache: &cache,
        cancel: &rig.cancel,
        idle: Duration::from_secs(5),
        backoff: Duration::from_secs(600),
    };
    let began = Instant::now();
    let (result, ()) = tokio::join!(fetch.run(|_, _| {}), async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        rig.cancel.cancel();
    });
    assert_eq!(result, Err(FetchError::Cancelled));
    assert!(began.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn right_size_but_corrupt_files_are_replaced_and_good_ones_kept() {
    let rig = Rig::new();
    rig.run().await.unwrap();
    discard_staging(&rig.cache());
    // One damaged file and one missing file in an otherwise good cache.
    let damaged = &rig.files[0];
    fs::write(
        rig.cache().join(&damaged.path),
        vec![7; damaged.bytes as usize],
    )
    .unwrap();
    let absent = &rig.files[5];
    fs::remove_file(rig.cache().join(&absent.path)).unwrap();
    let before = rig.host.sent();
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!(
        (rig.host.sent() - before) as u64,
        damaged.bytes + absent.bytes
    );

    // The same damage in the staged copy is found on the next run.
    fs::remove_dir_all(rig.cache()).unwrap();
    let staged = rig.staging().join("files").join(&damaged.path);
    fs::write(&staged, vec![7; damaged.bytes as usize]).unwrap();
    let before = rig.host.sent();
    rig.run().await.unwrap();
    assert!(rig.published());
    assert_eq!((rig.host.sent() - before) as u64, damaged.bytes);
}

#[tokio::test]
async fn a_damaged_partial_is_fetched_again_once() {
    for damaged in [BIG_BYTES / 2, BIG_BYTES] {
        let rig = Rig::new();
        fs::create_dir_all(rig.partial().parent().unwrap()).unwrap();
        fs::write(rig.partial(), vec![7; damaged]).unwrap();
        rig.run().await.unwrap();
        assert!(rig.published());
        // The rest of the bad partial, then the whole file.
        assert_eq!(rig.host.sent(), rig.total + BIG_BYTES - damaged);
    }
}

#[tokio::test]
async fn changed_upstream_content_is_reported_not_retried_forever() {
    // Same size, different bytes.
    let rig = Rig::new();
    rig.host.state.lock().unwrap().content.get_mut(BIG).unwrap()[9] ^= 1;
    assert_eq!(rig.run().await, Err(FetchError::SourceChanged));
    assert_eq!(rig.host.starts(BIG).len(), 1);
    assert!(!rig.cache().exists());

    // Different size and missing file: known from the headers, no body used.
    for missing in [false, true] {
        let rig = Rig::new();
        {
            let content = &mut rig.host.state.lock().unwrap().content;
            if missing {
                content.remove(BIG);
            } else {
                content.get_mut(BIG).unwrap().push(1);
            }
        }
        assert_eq!(rig.run().await, Err(FetchError::SourceChanged));
        assert!(!rig.partial().exists());
    }
}

#[tokio::test]
async fn publishing_replaces_an_incomplete_cache_whole() {
    let rig = Rig::new();
    fs::create_dir_all(rig.cache().join("Encoder.mlmodelc")).unwrap();
    fs::write(rig.cache().join("stale"), b"old").unwrap();
    // A kill during an earlier publish leaves this behind.
    fs::create_dir_all(rig.root.path().join(PUBLISH_DIR).join("junk")).unwrap();
    rig.run().await.unwrap();
    assert!(rig.published());
    assert!(!rig.cache().join("stale").exists());
    assert!(!rig.cache().join("junk").exists());
    assert!(!rig.root.path().join(PUBLISH_DIR).exists());
}

#[tokio::test]
async fn a_second_murmur_cannot_share_the_partial_files() {
    let rig = Rig::new();
    fs::create_dir_all(rig.root.path()).unwrap();
    let _held = lock(rig.root.path()).unwrap();
    assert!(matches!(rig.run().await, Err(FetchError::Failed(m)) if m.contains("Another copy")));
    assert_eq!(rig.host.sent(), 0);
}

/// 3 Mbps for 483 MB takes 1,289 s, more than twice the 600 s install limit.
/// Scaled down: about 3.8 s of data at a rate that outlives the idle limit
/// nine times over. Only silence may end a download, not total time.
#[tokio::test]
async fn a_slow_steady_link_has_no_total_deadline() {
    let rig = Rig::new();
    rig.host.set(|b| b.rate = BIG_BYTES as u64 * 10 / 36);
    let began = Instant::now();
    rig.run().await.unwrap();
    assert!(began.elapsed() > Duration::from_millis(400 * 8));
    assert!(rig.published());
    assert_eq!(rig.host.sent(), rig.total);
}

#[test]
fn without_a_resumable_install_cleanup_touches_nothing() {
    let root = tempfile::tempdir().unwrap();
    let cache = root.path().join("parakeet-tdt-0.6b-v3");
    fs::create_dir(&cache).unwrap();
    discard_staging(&cache);
    assert_eq!(retained_bytes(COREML_MODEL_NAME, &cache), 0);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn progress_is_emitted_once_per_percent() {
    let mut events = Vec::new();
    let mut step = percent_steps(|n, _| events.push(n));
    for n in 0..=100_000 {
        step(n, 100_000);
    }
    drop(step);
    assert_eq!(events.len(), 101);
    assert_eq!(events.last(), Some(&100_000));
}

/// Full-size run for bench/coreml_install; needs a loopback host in REGISTRY_URL
/// and a throwaway HOME.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn harness_fetch() {
    assert!(registry().starts_with("http://127.0.0.1:"));
    let cache = cache(COREML_MODEL_NAME).unwrap();
    assert!(cache.starts_with("/private/tmp") || cache.starts_with("/tmp"));
    let mut events = 0;
    let steps = percent_steps(|_, _| events += 1);
    let began = Instant::now();
    let result = fetch(COREML_MODEL_NAME, &cache, &Cancellation::default(), steps).await;
    println!(
        "RESULT {result:?} wall={:.2} events={events}",
        began.elapsed().as_secs_f64()
    );
    assert_eq!(result, Ok(()));
}

#[tokio::test]
async fn a_single_file_resumes_and_verifies_in_a_linked_models_folder() {
    let body: Vec<u8> = (0..BIG_BYTES).map(|i| (i * 7 % 251) as u8).collect();
    let sha256 = format!("{:x}", Sha256::digest(&body));
    let host = Host::new(HashMap::from([("repo/model.gguf".to_string(), body)]));
    host.set(|b| b.drop = Some(("model".into(), 1_000_000, 1)));
    let root = tempfile::tempdir().unwrap();
    let (real, linked) = (root.path().join("disk"), root.path().join("models"));
    fs::create_dir(&real).unwrap();
    std::os::unix::fs::symlink(&real, &linked).unwrap();
    let fetch = |sha256: String| {
        let (base, partial) = (host.base.clone(), linked.join("model.gguf.tmp"));
        async move {
            let file = SingleFile {
                repo: "repo",
                name: "model.gguf",
                bytes: BIG_BYTES as u64,
                sha256: &sha256,
            };
            fetch_file_from(&base, file, &partial, &Cancellation::default(), |_, _| {}).await
        }
    };
    assert_eq!(fetch(sha256).await, Ok(()));
    assert_eq!(host.sent(), BIG_BYTES, "the dropped download resumed");
    let partial = real.join("model.gguf.tmp");
    assert_eq!(fs::metadata(&partial).unwrap().len(), BIG_BYTES as u64);

    // Wrong contents never survive, whatever the length.
    fs::remove_file(&partial).unwrap();
    assert_eq!(fetch("0".repeat(64)).await, Err(FetchError::SourceChanged));
    assert!(!partial.exists());
}
