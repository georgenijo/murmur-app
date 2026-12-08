#!/usr/bin/env python3
"""Compute stable cache keys for macOS release-profile Rust builds.

swatinem/rust-cache hashes every installed rustup toolchain when
`add-rust-environment-hash-key` is enabled, so a GitHub runner image update to
the preinstalled `rustc` forces a full cold build even when the workflow pins
its own toolchain. Hashing only the pinned active `rustc`, Xcode version,
external Cargo.lock packages, and version-normalized workspace manifests keeps
the release cache warm across runner bumps and version-bump commits.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tomllib
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
TAURI_ROOT = ROOT / "app" / "src-tauri"


def _normalize_manifest(parsed: dict[str, Any]) -> dict[str, Any]:
    """Strip workspace package versions so release bumps keep a warm cache."""
    normalized = json.loads(json.dumps(parsed))
    package = normalized.get("package")
    if isinstance(package, dict) and "version" in package:
        package["version"] = "0.0.0"

    workspace = normalized.get("workspace")
    if isinstance(workspace, dict):
        ws_package = workspace.get("package")
        if isinstance(ws_package, dict) and "version" in ws_package:
            ws_package["version"] = "0.0.0"

    tables: list[Any] = [
        normalized.get("dependencies"),
        normalized.get("build-dependencies"),
        normalized.get("dev-dependencies"),
    ]
    if isinstance(workspace, dict):
        tables.append(workspace.get("dependencies"))
    for table in tables:
        if not isinstance(table, dict):
            continue
        for dep in table.values():
            if isinstance(dep, dict) and "path" in dep:
                dep["version"] = "0.0.0"
                dep["path"] = ""
    return normalized


def _workspace_manifests(tauri_root: Path) -> list[Path]:
    root_manifest = tauri_root / "Cargo.toml"
    manifests = [root_manifest]
    root_data = tomllib.loads(root_manifest.read_text(encoding="utf-8"))
    members = root_data.get("workspace", {}).get("members", [])
    for member in members:
        member_manifest = tauri_root / member / "Cargo.toml"
        if member_manifest.is_file():
            manifests.append(member_manifest)
    return sorted(set(manifests))


def compute_release_cache_inputs(
    tauri_root: Path,
    *,
    rust_version: str,
    xcode_version: str,
    cargo_home: Path | None = None,
) -> dict[str, str]:
    lock_data = tomllib.loads((tauri_root / "Cargo.lock").read_text(encoding="utf-8"))
    packages = lock_data.get("package", [])
    sherpa_versions = [
        p["version"] for p in packages if p.get("name") == "sherpa-onnx-sys"
    ]
    if len(sherpa_versions) != 1:
        raise ValueError(
            f"expected exactly one sherpa-onnx-sys entry in Cargo.lock, found {sherpa_versions!r}"
        )
    sherpa_version = sherpa_versions[0]

    external_deps = [
        p for p in packages if "source" in p or "checksum" in p
    ]
    external_deps.sort(
        key=lambda p: (
            str(p.get("name", "")),
            str(p.get("version", "")),
            str(p.get("source", "")),
        )
    )

    digest = hashlib.sha256()
    digest.update(b"rust:")
    digest.update(rust_version.strip().encode("utf-8"))
    digest.update(b"\nxcode:")
    digest.update(xcode_version.strip().encode("utf-8"))
    digest.update(b"\ndeps:")
    digest.update(json.dumps(external_deps, sort_keys=True).encode("utf-8"))

    for manifest in _workspace_manifests(tauri_root):
        rel = manifest.relative_to(tauri_root).as_posix()
        parsed = tomllib.loads(manifest.read_text(encoding="utf-8"))
        digest.update(f"\nmanifest:{rel}:".encode("utf-8"))
        digest.update(
            json.dumps(_normalize_manifest(parsed), sort_keys=True).encode("utf-8")
        )

    cargo_config = tauri_root / ".cargo" / "config.toml"
    if cargo_config.is_file():
        digest.update(b"\ncargo-config:")
        digest.update(cargo_config.read_bytes())

    resolved_cargo_home = (
        cargo_home
        if cargo_home is not None
        else Path(os.environ.get("CARGO_HOME") or (Path.home() / ".cargo"))
    )
    resolved_target_dir = Path(os.path.abspath(tauri_root)) / "target"

    return {
        "rust": rust_version.strip(),
        "sherpa": sherpa_version,
        "cache": digest.hexdigest()[:16],
        "cargo_home": str(resolved_cargo_home),
        "target_dir": str(resolved_target_dir),
    }


def _detect_rust_version() -> str:
    output = subprocess.check_output(["rustc", "--version"], text=True, timeout=10)
    parts = output.strip().split()
    if len(parts) < 2 or parts[0] != "rustc":
        raise ValueError(f"unexpected rustc --version output: {output!r}")
    return parts[1]


def _detect_xcode_version() -> str:
    return subprocess.check_output(["xcodebuild", "-version"], text=True, timeout=15).strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tauri-root", type=Path, default=TAURI_ROOT)
    parser.add_argument("--rust-version", default=None)
    parser.add_argument("--xcode-version", default=None)
    parser.add_argument("--print", dest="print_stdout", action="store_true")
    args = parser.parse_args()

    rust_version = args.rust_version or _detect_rust_version()
    xcode_version = args.xcode_version if args.xcode_version is not None else _detect_xcode_version()
    inputs = compute_release_cache_inputs(
        args.tauri_root,
        rust_version=rust_version,
        xcode_version=xcode_version,
    )

    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output and not args.print_stdout:
        with open(github_output, "a", encoding="utf-8") as handle:
            for key, value in inputs.items():
                print(f"{key}={value}", file=handle)
    else:
        for key, value in inputs.items():
            print(f"{key}={value}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
