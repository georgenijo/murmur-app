//! Update signature verification, end to end through `tauri-plugin-updater`.
//!
//! Murmur has no verification code of its own: the plugin checks the minisign
//! signature at the end of `Update::download`, and returns the bytes only when
//! it passes; `install` takes only bytes that `download` returned. These tests
//! drive the plugin's public API exactly as the app's JS does (`check`, then
//! `download`) against a localhost server, with throwaway Ed25519 keys made
//! here (ring) and a prehashed signature made by the minisign CLI
//! (`tests/fixtures/updater/`). No test contacts a real update server.

use base64::Engine;
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use tauri_plugin_updater::{Update, UpdaterExt};

fn b64(bytes: impl AsRef<[u8]>) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// A minisign key pair that exists only for one test.
struct TestKey {
    pair: Ed25519KeyPair,
    key_id: [u8; 8],
}

impl TestKey {
    fn generate() -> Self {
        Self::with_key_id(rand_key_id())
    }

    fn with_key_id(key_id: [u8; 8]) -> Self {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).expect("generate key");
        Self {
            pair: Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("parse key"),
            key_id,
        }
    }

    /// The `pubkey` value tauri.conf.json would hold: base64 of the
    /// `minisign.pub` text.
    fn pubkey_config(&self) -> String {
        let mut raw = b"Ed".to_vec();
        raw.extend_from_slice(&self.key_id);
        raw.extend_from_slice(self.pair.public_key().as_ref());
        b64(format!(
            "untrusted comment: minisign public key {:016X}\n{}\n",
            u64::from_le_bytes(self.key_id),
            b64(raw)
        ))
    }

    /// The manifest `signature` value: base64 of the `.sig` text, signing
    /// `data` directly (minisign's legacy `Ed` mode, which the plugin accepts).
    fn sign(&self, data: &[u8]) -> String {
        self.sign_with_comment(data, "timestamp:0\tfile:update.app.tar.gz")
    }

    fn sign_with_comment(&self, data: &[u8], trusted_comment: &str) -> String {
        let signature = self.pair.sign(data);
        let mut global_input = signature.as_ref().to_vec();
        global_input.extend_from_slice(trusted_comment.as_bytes());
        let global = self.pair.sign(&global_input);
        signature_text(
            &self.key_id,
            signature.as_ref(),
            trusted_comment,
            global.as_ref(),
        )
    }
}

fn signature_text(key_id: &[u8; 8], signature: &[u8], trusted: &str, global: &[u8]) -> String {
    let mut raw = b"Ed".to_vec();
    raw.extend_from_slice(key_id);
    raw.extend_from_slice(signature);
    b64(format!(
        "untrusted comment: signature from a throwaway test key\n{}\ntrusted comment: {trusted}\n{}\n",
        b64(raw),
        b64(global)
    ))
}

fn rand_key_id() -> [u8; 8] {
    use ring::rand::SecureRandom;
    let mut id = [0u8; 8];
    ring::rand::SystemRandom::new().fill(&mut id).unwrap();
    id
}

/// Serves bodies by path on 127.0.0.1 and records every path asked for.
struct LocalServer {
    base: String,
    routes: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    requests: Arc<Mutex<Vec<String>>>,
}

impl LocalServer {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind localhost");
        let base = format!("http://{}", listener.local_addr().unwrap());
        let routes: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::default();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (served, seen) = (Arc::clone(&routes), Arc::clone(&requests));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() {
                    continue;
                }
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                        break;
                    }
                }
                let path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                seen.lock().unwrap().push(path.clone());
                let body = served.lock().unwrap().get(&path).cloned();
                let response = match body {
                    Some(body) => {
                        let mut response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        response.extend_from_slice(&body);
                        response
                    }
                    None => {
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            .to_vec()
                    }
                };
                let _ = stream.write_all(&response);
            }
        });
        Self {
            base,
            routes,
            requests,
        }
    }

    fn serve(&self, path: &str, body: impl Into<Vec<u8>>) {
        self.routes
            .lock()
            .unwrap()
            .insert(path.to_string(), body.into());
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    fn requested(&self, path: &str) -> bool {
        self.requests.lock().unwrap().iter().any(|p| p == path)
    }
}

const TARGET: &str = "murmur-test-target";

/// The version the mock app runs as (`tauri::test::mock_context`).
const CURRENT_VERSION: &str = "0.1.0";

struct Scenario {
    server: LocalServer,
    app: tauri::App<tauri::test::MockRuntime>,
}

/// A mock app running the real updater plugin, trusting `pubkey`, whose
/// endpoint is a fresh localhost server with nothing served yet.
fn scenario(pubkey: String) -> Scenario {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({ "pubkey": pubkey, "endpoints": [] }),
    );
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .expect("mock app");
    assert_eq!(app.package_info().version.to_string(), CURRENT_VERSION);
    Scenario {
        server: LocalServer::start(),
        app,
    }
}

fn manifest(version: &str, server_url: &str, signature: Option<&str>) -> serde_json::Value {
    let mut platform = serde_json::json!({ "url": server_url });
    if let Some(signature) = signature {
        platform["signature"] = signature.into();
    }
    serde_json::json!({
        "version": version,
        "notes": "Synthetic release notes.",
        "pub_date": "2026-01-01T00:00:00Z",
        "platforms": { TARGET: platform },
    })
}

impl Scenario {
    fn check(&self) -> tauri_plugin_updater::Result<Option<Update>> {
        let endpoint = tauri::Url::parse(&self.server.url("/latest.json")).unwrap();
        let updater = self
            .app
            .updater_builder()
            .target(TARGET)
            .endpoints(vec![endpoint])?
            .build()?;
        tauri::async_runtime::block_on(updater.check())
    }

    fn download(&self) -> tauri_plugin_updater::Result<Vec<u8>> {
        let update = self.check()?.expect("an update is offered");
        tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
    }
}

/// A scenario whose manifest offers 0.2.0 with `signature`, serving `payload`
/// as the update archive.
fn offering(pubkey: String, signature: Option<String>, payload: &[u8]) -> Scenario {
    let scenario = scenario(pubkey);
    scenario.offer("0.2.0", signature.as_deref(), payload);
    scenario
}

impl Scenario {
    fn offer(&self, version: &str, signature: Option<&str>, payload: &[u8]) {
        let manifest = manifest(version, &self.server.url("/update.app.tar.gz"), signature);
        self.serve_manifest(&manifest);
        self.server.serve("/update.app.tar.gz", payload);
    }

    fn serve_manifest(&self, manifest: &serde_json::Value) {
        self.server
            .serve("/latest.json", serde_json::to_vec(manifest).unwrap());
    }
}

fn assert_rejected(result: tauri_plugin_updater::Result<Vec<u8>>, expected: &str) {
    match result {
        Ok(bytes) => panic!("accepted {} bytes; expected {expected}", bytes.len()),
        Err(error) => {
            let debug = format!("{error:?}");
            assert!(debug.contains(expected), "got {debug}, expected {expected}");
        }
    }
}

const PAYLOAD: &[u8] = b"Synthetic update archive bytes.";

#[test]
fn a_correct_signature_returns_the_downloaded_bytes() {
    let key = TestKey::generate();
    let scenario = offering(key.pubkey_config(), Some(key.sign(PAYLOAD)), PAYLOAD);
    assert_eq!(scenario.download().unwrap(), PAYLOAD);
}

#[test]
fn a_prehashed_signature_from_the_minisign_cli_is_accepted() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/updater");
    let payload = std::fs::read(fixtures.join("payload.bin")).unwrap();
    let signature = std::fs::read_to_string(fixtures.join("payload.bin.sig")).unwrap();
    let pubkey = std::fs::read_to_string(fixtures.join("prehashed.pub")).unwrap();
    let scenario = offering(b64(&pubkey), Some(b64(&signature)), &payload);
    assert_eq!(scenario.download().unwrap(), payload);

    let mut tampered = payload.clone();
    tampered[0] ^= 1;
    let scenario = offering(b64(pubkey), Some(b64(signature)), &tampered);
    assert_rejected(scenario.download(), "InvalidSignature");
}

#[test]
fn a_manifest_without_a_signature_offers_no_update() {
    let key = TestKey::generate();
    let scenario = offering(key.pubkey_config(), None, PAYLOAD);
    let error = scenario.check().err().expect("check fails");
    assert!(
        format!("{error}").contains("signature"),
        "unexpected error: {error}"
    );
    assert!(!scenario.server.requested("/update.app.tar.gz"));
}

#[test]
fn malformed_signatures_are_rejected() {
    let key = TestKey::generate();
    let valid_text = String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(key.sign(PAYLOAD))
            .unwrap(),
    )
    .unwrap();
    let truncated: String = valid_text.lines().take(2).collect::<Vec<_>>().join("\n");
    let cases = [
        ("", "InvalidEncoding"),
        ("not base64 at all!", "Base64"),
        (&b64([0xff, 0xfe, 0x00]) as &str, "SignatureUtf8"),
        (
            &b64("untrusted comment: x\nnot-a-signature\n") as &str,
            "Minisign",
        ),
        (&b64(truncated) as &str, "InvalidEncoding"),
        (
            &b64(valid_text.replace("\ntrusted comment: ", "\ncomment: ")) as &str,
            "InvalidEncoding",
        ),
    ];
    for (signature, expected) in cases {
        let scenario = offering(key.pubkey_config(), Some(signature.to_string()), PAYLOAD);
        assert_rejected(scenario.download(), expected);
    }

    // The untrusted comment is not signed (minisign by design), so editing it
    // changes nothing; only the signed parts decide.
    let relabelled = valid_text.replacen("untrusted comment: ", "untrusted comment: edited ", 1);
    let scenario = offering(key.pubkey_config(), Some(b64(relabelled)), PAYLOAD);
    assert_eq!(scenario.download().unwrap(), PAYLOAD);
}

#[test]
fn a_signature_from_a_different_key_is_rejected() {
    let trusted = TestKey::generate();
    let attacker = TestKey::generate();
    let scenario = offering(
        trusted.pubkey_config(),
        Some(attacker.sign(PAYLOAD)),
        PAYLOAD,
    );
    assert_rejected(scenario.download(), "UnexpectedKeyId");

    // Same key id, different key: the id is only a label, the math decides.
    let impostor = TestKey::with_key_id(trusted.key_id);
    let scenario = offering(
        trusted.pubkey_config(),
        Some(impostor.sign(PAYLOAD)),
        PAYLOAD,
    );
    assert_rejected(scenario.download(), "InvalidSignature");
}

#[test]
fn a_signature_that_does_not_match_the_downloaded_bytes_is_rejected() {
    let key = TestKey::generate();
    let mut served = PAYLOAD.to_vec();
    served.push(b'!');
    let scenario = offering(key.pubkey_config(), Some(key.sign(PAYLOAD)), &served);
    assert_rejected(scenario.download(), "InvalidSignature");

    let scenario = offering(key.pubkey_config(), Some(key.sign(PAYLOAD)), &[]);
    assert_rejected(scenario.download(), "InvalidSignature");
}

#[test]
fn a_tampered_trusted_comment_is_rejected() {
    let key = TestKey::generate();
    let good = key.sign_with_comment(PAYLOAD, "timestamp:0\tfile:update.app.tar.gz");
    let text = String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(good)
            .unwrap(),
    )
    .unwrap()
    .replace("file:update.app.tar.gz", "file:other.tar.gz");
    let scenario = offering(key.pubkey_config(), Some(b64(text)), PAYLOAD);
    assert_rejected(scenario.download(), "InvalidSignature");
}

/// The key the shipped app trusts must parse, and must reject anything signed
/// by another key. The release key itself never appears in tests.
#[test]
fn the_shipped_public_key_parses_and_rejects_foreign_signatures() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let updater = &config["plugins"]["updater"];
    let pubkey = updater["pubkey"].as_str().unwrap().to_string();
    let decoded = String::from_utf8(
        base64::engine::general_purpose::STANDARD
            .decode(&pubkey)
            .unwrap(),
    )
    .unwrap();
    // The Tauri signer writes "minisign public key: <id>".
    assert!(decoded.starts_with("untrusted comment: minisign public key"));
    // Every endpoint is HTTPS, and none of the plugin's "dangerous" switches is on.
    for endpoint in updater["endpoints"].as_array().unwrap() {
        assert!(endpoint.as_str().unwrap().starts_with("https://"));
    }
    for (key, _) in updater.as_object().unwrap() {
        assert!(!key.starts_with("dangerous"), "{key} is set");
    }

    let foreign = TestKey::generate();
    let scenario = offering(pubkey, Some(foreign.sign(PAYLOAD)), PAYLOAD);
    assert_rejected(scenario.download(), "UnexpectedKeyId");
}

#[test]
fn a_malformed_configured_public_key_stops_the_update() {
    let key = TestKey::generate();
    for pubkey in [
        String::new(),
        "not base64!".into(),
        b64("untrusted comment: x\nAAAA\n"),
    ] {
        let scenario = offering(pubkey, Some(key.sign(PAYLOAD)), PAYLOAD);
        assert!(scenario.download().is_err());
    }
}

#[test]
fn an_older_or_equal_version_is_not_offered() {
    let key = TestKey::generate();
    for version in ["0.0.9", CURRENT_VERSION, "v0.1.0", "0.1.0-rc.1"] {
        let scenario = scenario(key.pubkey_config());
        scenario.offer(version, Some(&key.sign(PAYLOAD)), PAYLOAD);
        let offered = scenario.check().expect("check succeeds");
        assert!(
            offered.is_none(),
            "{version} was offered over {CURRENT_VERSION}"
        );
        assert!(!scenario.server.requested("/update.app.tar.gz"));
    }
}

/// The manifest has no channel field; Murmur's one endpoint is GitHub's
/// "latest release" asset. A manifest without an entry for this platform
/// offers nothing rather than falling back to another platform's build.
#[test]
fn a_manifest_for_another_platform_offers_nothing() {
    let key = TestKey::generate();
    let scenario = scenario(key.pubkey_config());
    let mut other = manifest(
        "0.2.0",
        &scenario.server.url("/update.app.tar.gz"),
        Some(&key.sign(PAYLOAD)),
    );
    let platform = other["platforms"][TARGET].take();
    other["platforms"] = serde_json::json!({ "windows-x86_64": platform });
    scenario.serve_manifest(&other);
    let error = scenario.check().err().expect("check fails");
    assert!(format!("{error:?}").contains("TargetNotFound"), "{error:?}");
    assert!(!scenario.server.requested("/update.app.tar.gz"));
}
