use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=swift");
    println!("cargo:rerun-if-changed=Package.swift");
    println!("cargo:rerun-if-changed=Package.resolved");

    let build_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR")).join("swift-build");
    let status = Command::new("swift")
        .args(["build", "-c", "release", "--build-path"])
        .arg(&build_dir)
        // `swift/WindowDecoder.swift` uses `@testable import FluidAudio`.
        .args(["-Xswiftc", "-enable-testing"])
        .current_dir(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
        .status()
        .expect("failed to run swift build");
    assert!(status.success(), "Swift package build failed");

    let library_dir = build_dir.join("release");
    println!("cargo:rustc-link-search=native={}", library_dir.display());
    println!("cargo:rustc-link-lib=static=FluidAudioBridge");
    for framework in [
        "Foundation",
        "AVFoundation",
        "CoreML",
        "Accelerate",
        "Metal",
        "MetalPerformanceShaders",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=dylib=swiftCore");
    // FluidAudio's FastClusterWrapper is C++.
    println!("cargo:rustc-link-lib=c++");
}
