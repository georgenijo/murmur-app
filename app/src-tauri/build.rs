use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    // Cargo runs the same build script for checks, tests and ordinary builds.
    // Opt in to Linux debug builds for CI; the app entry point still refuses
    // to start on Linux, and release profiles never get this exception.
    if target_os == "linux" {
        println!("cargo:rerun-if-env-changed=MURMUR_LINUX_HOST_TESTS");
        if std::env::var("PROFILE").as_deref() == Ok("debug")
            && std::env::var("MURMUR_LINUX_HOST_TESTS").as_deref() == Ok("1")
        {
            tauri_build::build();
            return;
        }
    }
    if target_os != "macos" {
        panic!("Murmur app builds support macOS only (target OS: {target_os})");
    }

    // AVFoundation is needed for AVCaptureDevice microphone authorization status
    // (commands::permissions::check_microphone_permission). AppKit does not load it.
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    build_foundation_models_bridge();
    build_scheme_task_guard();
    defer_external_bin_stage();
    tauri_build::build()
}

/// Opt-in single-pass release path (`MURMUR_DEFER_EXTERNAL_BIN_STAGE=1`).
///
/// One `tauri build` compiles `ui` and the capture helper/worker in a single
/// `cargo build`, so `binaries/*` cannot exist yet when `tauri_build::build()`
/// runs and its externalBin copy step would fail. The capture helper script
/// stages them from `beforeBundleCommand`, i.e. after cargo and before the
/// bundler, which still sees the full externalBin list. Only the config handed
/// to `tauri_build` drops externalBin (JSON merge-patch `null` deletes the key);
/// the config the app is compiled against is untouched.
fn defer_external_bin_stage() {
    println!("cargo:rerun-if-env-changed=MURMUR_DEFER_EXTERNAL_BIN_STAGE");
    if std::env::var("MURMUR_DEFER_EXTERNAL_BIN_STAGE").as_deref() != Ok("1") {
        return;
    }
    let mut config: serde_json::Value = match std::env::var("TAURI_CONFIG") {
        Ok(raw) => serde_json::from_str(&raw).expect("TAURI_CONFIG is valid JSON"),
        Err(_) => serde_json::json!({}),
    };
    config
        .as_object_mut()
        .expect("TAURI_CONFIG is a JSON object")
        .entry("bundle")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()
        .expect("TAURI_CONFIG bundle is a JSON object")
        .insert("externalBin".to_string(), serde_json::Value::Null);
    std::env::set_var("TAURI_CONFIG", config.to_string());
}

/// Compile the small Swift bridge used by the optional homophone context pass
/// (`homophone_context.rs`) into a static library. FoundationModels is weakly
/// linked so the app still launches on macOS 14/15; an SDK without the
/// framework compiles a stub that always reports "unavailable".
fn build_foundation_models_bridge() {
    let source = Path::new("macos/FoundationModelsBridge.swift");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        Ok(other) => panic!("unsupported macOS target architecture: {other}"),
        Err(_) => panic!("CARGO_CFG_TARGET_ARCH is not set"),
    };
    let deployment_target =
        std::env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "14.0".to_string());
    let library = out_dir.join("libmurmur_foundation_models.a");

    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-O",
        ])
        .args(["-module-name", "MurmurFoundationModels"])
        .args(["-target", &format!("{arch}-apple-macos{deployment_target}")])
        .arg("-suppress-warnings")
        // The static archive must not strongly autolink the framework.
        .args(["-Xfrontend", "-disable-autolink-framework"])
        .args(["-Xfrontend", "FoundationModels"])
        .arg("-o")
        .arg(&library)
        .arg(source)
        .status()
        .expect("failed to run swiftc for the FoundationModels bridge");
    if !status.success() {
        panic!("swiftc failed to build the FoundationModels bridge");
    }

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=murmur_foundation_models");
    if sdk_has_foundation_models() {
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,FoundationModels");
    }
}

/// Compile the Objective-C guard that keeps closing a web view from aborting the
/// app while an IPC answer is in flight (`commands::webview_close`).
fn build_scheme_task_guard() {
    let source = "macos/SchemeTaskGuard.m";
    println!("cargo:rerun-if-changed={source}");
    cc::Build::new()
        .file(source)
        .flag("-fobjc-arc")
        .flag("-fobjc-exceptions")
        .compile("murmur_scheme_task_guard");
}

fn sdk_has_foundation_models() -> bool {
    Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| {
            PathBuf::from(String::from_utf8_lossy(&output.stdout).trim())
                .join("System/Library/Frameworks/FoundationModels.framework")
                .exists()
        })
        .unwrap_or(false)
}
