#!/usr/bin/env python3
"""Build the macOS capture helpers, recovery agent and speech helper for Tauri externalBin."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import functools
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import stat
import subprocess
import sys
from typing import Iterator


ROOT = Path(__file__).resolve().parents[1]
TAURI_ROOT = ROOT / "app" / "src-tauri"
CAPTURE_HELPER_NAME = "murmur-capture-helper"
CAPTURE_AGENT_NAME = "murmur-capture-agent"
CAPTURE_WORKER_NAME = "murmur-capture-worker"
SPEECH_HELPER_NAME = "murmur-speech-helper"
TARGET = "aarch64-apple-darwin"


@functools.cache
def cargo_target_dir() -> Path:
    """Where cargo writes build output.

    Cargo resolves it: besides ``CARGO_TARGET_DIR``, a ``build.target-dir`` in
    any cargo config file, such as ``~/.cargo/config.toml``, can move it.
    """
    metadata = run(["cargo", "metadata", "--no-deps", "--format-version", "1"], cwd=TAURI_ROOT)
    return Path(json.loads(metadata.stdout)["target_directory"])


@contextmanager
def exclusive_target_dir() -> Iterator[None]:
    """Serialize helper builds that share a target directory.

    Every checkout writes its binaries to the same ``<profile>/<name>`` path
    there. Cargo's own lock ends with the build, so without this one another
    checkout could replace a binary before this one copies it.
    """
    target = cargo_target_dir()
    target.mkdir(parents=True, exist_ok=True)
    with (target / ".murmur-capture-helpers.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


EMPTY_PKG_CONFIG_DIR = "/var/empty"
ALLOWED_DYLIB_PREFIXES = (
    "/System/Library/",
    "/usr/lib/",
    "@executable_path/",
    "@loader_path/",
    "@rpath/",
)


def run(command: list[str], *, cwd: Path = ROOT) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, cwd=cwd, text=True, check=True, capture_output=True)


def unexpected_dynamic_dependencies(otool_output: str) -> list[str]:
    dependencies: list[str] = []
    for line in otool_output.splitlines()[1:]:
        value = line.strip().split(" (compatibility version", 1)[0]
        if not value or value.startswith(ALLOWED_DYLIB_PREFIXES):
            continue
        dependencies.append(value)
    return dependencies


def publish_binary(name: str, profile: str) -> Path:
    built = cargo_target_dir() / profile / name
    if not built.is_file():
        raise SystemExit(f"helper build did not produce {built}")

    destination = TAURI_ROOT / "binaries" / f"{name}-{TARGET}"
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(built, destination)
    destination.chmod(destination.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    archs = run(["lipo", "-archs", str(destination)]).stdout.strip().split()
    if archs != ["arm64"]:
        raise SystemExit(f"{name} architecture must be exactly arm64, found {archs}")

    dependency_output = run(["otool", "-L", str(destination)]).stdout
    dependencies = dependency_output.lower()
    forbidden = ("libcurl", "libssl", "libcrypto")
    present = [library for library in forbidden if library in dependencies]
    if present:
        raise SystemExit(f"{name} links forbidden networking dependencies: {present}")
    unexpected = unexpected_dynamic_dependencies(dependency_output)
    if unexpected:
        raise SystemExit(f"{name} links non-system dynamic dependencies: {unexpected}")
    return destination


def build_capture_agent(profile: str, env: dict[str, str]) -> None:
    """Build the probe-only SMAppService launch agent with the system Swift toolchain."""
    output = cargo_target_dir() / profile / CAPTURE_AGENT_NAME
    output.parent.mkdir(parents=True, exist_ok=True)
    with (TAURI_ROOT / "capture-agent-info.plist").open("rb") as handle:
        embedded_info_payload = plistlib.load(handle)
    with (TAURI_ROOT / "tauri.conf.json").open(encoding="utf-8") as handle:
        app_version = str(json.load(handle)["version"])
    for key in ("CFBundleShortVersionString", "CFBundleVersion"):
        embedded_info_payload[key] = app_version
    embedded_info = output.parent / "capture-agent-info.plist"
    with embedded_info.open("wb") as handle:
        plistlib.dump(embedded_info_payload, handle, sort_keys=True)
    optimization = "-O" if profile == "release" else "-Onone"
    subprocess.run(
        [
            "xcrun",
            "swiftc",
            optimization,
            "-parse-as-library",
            "-target",
            "arm64-apple-macos14.0",
            str(TAURI_ROOT / "sidecars" / "capture-agent" / "main.swift"),
            "-framework",
            "Foundation",
            "-framework",
            "Security",
            "-Xlinker",
            "-sectcreate",
            "-Xlinker",
            "__TEXT",
            "-Xlinker",
            "__info_plist",
            "-Xlinker",
            str(embedded_info),
            "-o",
            str(output),
        ],
        cwd=TAURI_ROOT,
        env=env,
        check=True,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", action="store_true")
    parser.add_argument("--print-output", action="store_true")
    parser.add_argument(
        "--stage-only",
        action="store_true",
        help=(
            "skip the Rust build: target/<profile>/murmur-capture-{helper,worker} "
            "and murmur-speech-helper were already built by a unified `cargo build`; "
            "build the Swift agent and validate and publish all four binaries"
        ),
    )
    args = parser.parse_args()

    if sys.platform != "darwin" or platform.machine() != "arm64":
        print("capture helpers: unsupported platform")
        return 0

    profile = "release" if args.release else "debug"
    app_version = str(json.loads((TAURI_ROOT / "tauri.conf.json").read_text())["version"])
    env = {
        **os.environ,
        "MACOSX_DEPLOYMENT_TARGET": "14.0",
        "CMAKE_OSX_DEPLOYMENT_TARGET": "14.0",
        "MURMUR_APP_VERSION": app_version,
    }
    with exclusive_target_dir():
        if not args.stage_only:
            # The helper and the worker are two thin binaries over one library; the
            # package build script links each one's own Info.plist. One build
            # compiles the dependency graph and the implementation exactly once.
            capture_command = [
                "cargo", "build", "-p", CAPTURE_HELPER_NAME, "-p", SPEECH_HELPER_NAME, "--bins",
            ]
            if args.release:
                capture_command.append("--release")
            capture_env = env.copy()
            capture_env.pop("PKG_CONFIG_PATH", None)
            # A fixed, always-empty directory keeps system pkg-config out of the
            # build. Cargo tracks this variable, so a checkout-relative path would
            # rerun every native build script whenever the target directory moves.
            capture_env["PKG_CONFIG_LIBDIR"] = EMPTY_PKG_CONFIG_DIR
            subprocess.run(capture_command, cwd=TAURI_ROOT, env=capture_env, check=True)
        capture_worker_destination = publish_binary(CAPTURE_WORKER_NAME, profile)
        capture_destination = publish_binary(CAPTURE_HELPER_NAME, profile)
        build_capture_agent(profile, env)
        capture_agent_destination = publish_binary(CAPTURE_AGENT_NAME, profile)
        speech_destination = publish_binary(SPEECH_HELPER_NAME, profile)
    if args.print_output:
        print(capture_destination)
        print(capture_agent_destination)
        print(capture_worker_destination)
        print(speech_destination)
    else:
        print(f"built {capture_destination.relative_to(ROOT)}")
        print(f"built {capture_agent_destination.relative_to(ROOT)}")
        print(f"built {capture_worker_destination.relative_to(ROOT)}")
        print(f"built {speech_destination.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
