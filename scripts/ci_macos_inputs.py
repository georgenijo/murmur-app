#!/usr/bin/env python3
"""Prepare the pinned inputs to native CI before Cargo goes offline."""

import configparser
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tomllib


ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "app" / "src-tauri"
INPUTS = ROOT / ".ci-macos"
TARGET = "aarch64-apple-darwin"
FLUID_AUDIO_URL = "https://github.com/FluidInference/FluidAudio.git"
MESON_URL = (
    "https://files.pythonhosted.org/packages/f9/c9/"
    "8c9983f4f3d9c4e22fd76bcf8cd053e4472aefae45fd044669b6daa34b53/meson-1.12.1.tar.gz"
)
MESON_SHA256 = "ab0a6ca09f8ef70c564c8241fb5a23957886a0b53fb58412b5e07eaf07dba743"


def run(*command: str, timeout: int = 30) -> str:
    return subprocess.check_output(command, cwd=TAURI, text=True, timeout=timeout)


def download(url: str, path: Path, checksum: str | None = None) -> None:
    run("curl", "--fail", "--silent", "--show-error", "--location", "--max-time", "60",
        "--output", str(path), url, timeout=65)
    if checksum and hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"SHA-256 mismatch for {path.name}")


def cache_key() -> None:
    packages = tomllib.loads((TAURI / "Cargo.lock").read_text())["package"]
    # Release bumps change workspace versions without changing dependencies.
    dependencies = [package for package in packages if "source" in package]
    digest = hashlib.sha256(json.dumps(dependencies, sort_keys=True).encode())
    digest.update(run("xcodebuild", "-version").encode())
    digest.update((TAURI / ".cargo" / "config.toml").read_bytes())
    digest.update((TAURI / "crates" / "fluidaudio-rs" / "Package.resolved").read_bytes())
    digest.update(Path(__file__).read_bytes())
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"cache={digest.hexdigest()}", file=output)


def prepare() -> None:
    # Fetch all locked crates because rust-cache's post step runs unfiltered
    # cargo metadata and needs the full dependency graph to prune its cache.
    run("cargo", "fetch", "--locked", timeout=180)
    metadata = json.loads(run("cargo", "metadata", "--locked", "--offline",
                              "--filter-platform", TARGET, "--format-version", "1"))
    packages = {package["name"]: package for package in metadata["packages"]}
    INPUTS.mkdir(exist_ok=True)

    version = packages["sherpa-onnx-sys"]["version"]
    archive = f"sherpa-onnx-v{version}-osx-arm64-static-lib.tar.bz2"
    download(f"https://github.com/k2-fsa/sherpa-onnx/releases/download/v{version}/{archive}",
             INPUTS / "sherpa.tar.bz2")

    fluid = Path(packages["fluidaudio-rs"]["manifest_path"]).parent
    pin, = json.loads((fluid / "Package.resolved").read_text())["pins"]
    if pin["location"] != FLUID_AUDIO_URL:
        raise ValueError("Unexpected SwiftPM dependency in fluidaudio-rs")
    mirror = INPUTS / "FluidAudio.git"
    tag = f"refs/tags/v{pin['state']['version']}"
    run("git", "init", "--bare", str(mirror))
    # Use public, anonymous Git here. SwiftPM receives only a local file URL.
    run("git", "-C", str(mirror), "-c", "credential.helper=", "-c", "http.extraHeader=",
        "fetch", "--depth=1", FLUID_AUDIO_URL, f"{tag}:{tag}", timeout=60)
    revision = run("git", "-C", str(mirror), "rev-parse", f"{tag}^{{commit}}").strip()
    if revision != pin["state"]["revision"]:
        raise ValueError("FluidAudio tag does not match Package.resolved")
    run("git", "-C", str(mirror), "update-ref", "--no-deref", "HEAD", revision)

    webrtc = Path(packages["webrtc-audio-processing-sys"]["manifest_path"]).parent
    wrap = configparser.ConfigParser()
    with (webrtc / "webrtc-audio-processing/subprojects/abseil-cpp.wrap").open() as source:
        wrap.read_file(source)
    package_cache = INPUTS / "meson-packages"
    package_cache.mkdir(exist_ok=True)
    spec = wrap["wrap-file"]
    for asset in ("source", "patch"):
        download(spec[f"{asset}_url"], package_cache / spec[f"{asset}_filename"], spec[f"{asset}_hash"])

    meson_archive = INPUTS / "meson.tar.gz"
    download(MESON_URL, meson_archive, MESON_SHA256)
    with tarfile.open(meson_archive) as source:
        source.extractall(INPUTS, filter="data")
    meson_archive.unlink()
    meson = INPUTS / "bin" / "meson"
    meson.parent.mkdir(exist_ok=True)
    meson.write_text('''#!/bin/bash
if [[ ${1:-} == setup ]]; then
    shift
    set -- setup --wrap-mode=nodownload "$@"
fi
exec python3 "${0%/*}/../meson-1.12.1/meson.py" "$@"
''')
    meson.chmod(0o755)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("key", "prepare"))
    args = parser.parse_args()
    {"key": cache_key, "prepare": prepare}[args.command]()
