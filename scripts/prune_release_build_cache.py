#!/usr/bin/env python3
"""Prune non-linked intermediates from a release Cargo target dir before caching.

`release/build/fluidaudio-rs-*/out/swift-build` (SwiftPM checkouts, module
caches, intermediates) and `release/build/webrtc-audio-processing-sys-*/out`
(Meson/Ninja trees, vendored sources) hold hundreds of MB that rustc never
links. Cargo only re-runs those build scripts when their `rerun-if-changed`
inputs change, so keeping just the linked archives preserves warm rebuilds.

Fail-closed: a directory is pruned only when every file it must keep exists.
Idempotent: a second run finds nothing left to remove.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import sys

MB = 1_000_000
LINK_SEARCH_PREFIX = "cargo:rustc-link-search="
ARCHIVE_SUFFIXES = (".a", ".dylib")


def allocated_bytes(path: Path) -> int:
    """On-disk bytes under path (symlinks not followed, hard links counted once)."""
    seen: set[tuple[int, int]] = set()
    total = 0

    def add(p: Path) -> None:
        nonlocal total
        st = p.lstat()
        key = (st.st_dev, st.st_ino)
        if key in seen:
            return
        seen.add(key)
        total += st.st_blocks * 512

    add(path)
    if path.is_symlink() or not path.is_dir():
        return total
    for dirpath, dirnames, filenames in os.walk(path):
        for name in dirnames + filenames:
            add(Path(dirpath) / name)
    return total


def prune_except(root: Path, keep: set[Path], dry_run: bool, current: Path | None = None) -> int:
    """Delete everything under root except keep (relative paths) and their ancestors.

    A kept path is preserved whole. Returns the bytes reclaimed (or that would be).
    """
    current = current or root
    reclaimed = 0
    for entry in sorted(current.iterdir()):
        rel = entry.relative_to(root)
        if rel in keep:
            continue
        if any(k.parts[: len(rel.parts)] == rel.parts for k in keep):
            reclaimed += prune_except(root, keep, dry_run, entry)
            continue
        reclaimed += allocated_bytes(entry)
        if not dry_run:
            if entry.is_symlink() or not entry.is_dir():
                entry.unlink()
            else:
                shutil.rmtree(entry)
    return reclaimed


def link_search_dirs(run_dir: Path, out_dir: Path) -> list[Path]:
    """Directories under out_dir that the build script told rustc to search."""
    output = run_dir / "output"
    if not output.is_file():
        return []
    dirs: list[Path] = []
    for line in output.read_text(errors="replace").splitlines():
        if not line.startswith(LINK_SEARCH_PREFIX):
            continue
        value = line[len(LINK_SEARCH_PREFIX):]
        value = value.split("=", 1)[1] if "=" in value else value
        resolved_out = out_dir.resolve()
        candidate = Path(value)
        try:
            candidate.resolve().relative_to(resolved_out)
            inside = True
        except ValueError:
            inside = False
        try:
            resolved = candidate.resolve(strict=True)
        except OSError:
            if inside:
                raise ValueError(f"link-search path cannot be resolved: {value}")
            continue
        try:
            rel = resolved.relative_to(resolved_out)
        except ValueError:
            if inside:
                raise ValueError(f"link-search path escapes out/: {value}")
            continue
        dirs.append(rel)
    return dirs


def plan_fluidaudio(run_dir: Path) -> tuple[Path, set[Path]] | str:
    out_dir = run_dir / "out"
    swift_build = out_dir / "swift-build"
    release = swift_build / "release"
    archive = release / "libFluidAudioBridge.a"
    if not archive.is_file() or archive.stat().st_size == 0:
        return "release/libFluidAudioBridge.a is missing"
    keep = {Path("release")}
    if release.is_symlink():
        # SwiftPM links `release` to `out/Products/Release`; keep the real directory.
        try:
            keep.add(release.resolve().relative_to(swift_build.resolve()))
        except ValueError:
            return "release symlink points outside swift-build"
    return swift_build, keep


def plan_webrtc(run_dir: Path) -> tuple[Path, set[Path]] | str:
    out_dir = run_dir / "out"
    if not (out_dir / "bindings.rs").is_file():
        return "bindings.rs is missing"
    lib_dir = out_dir / "lib"
    if not lib_dir.is_dir() or not any(lib_dir.glob("*.a")):
        return "lib/ has no .a archive"
    keep = {Path("bindings.rs"), Path("lib"), Path("include")}
    keep.update(Path(p.name) for p in out_dir.iterdir() if p.suffix == ".a")
    # Directories rustc searches (the wrapper archive, Meson's abseil subproject).
    try:
        search_dirs = link_search_dirs(run_dir, out_dir)
    except ValueError as err:
        return str(err)
    for rel in search_dirs:
        search = out_dir / rel
        if rel == Path(".") or not search.is_dir():
            continue
        keep.update(rel / p.name for p in search.iterdir() if p.name.endswith(ARCHIVE_SUFFIXES))
    for rel in list(keep):
        if not (out_dir / rel).exists() and not (out_dir / rel).is_symlink():
            keep.discard(rel)
    return out_dir, keep


TARGETS = (
    ("fluidaudio-rs-*", plan_fluidaudio),
    ("webrtc-audio-processing-sys-*", plan_webrtc),
)


def run_dirs(build_dir: Path, pattern: str) -> list[Path]:
    """Build-script run directories (the ones that have an `out/`)."""
    return sorted(p for p in build_dir.glob(pattern) if (p / "out").is_dir())


def prune(target_dir: Path, profile: str, dry_run: bool) -> list[tuple[str, int, str]]:
    target_dir = target_dir.resolve()
    build_dir = target_dir / profile / "build"
    results: list[tuple[str, int, str]] = []
    if not build_dir.is_dir():
        return results
    for pattern, plan_fn in TARGETS:
        for run_dir in run_dirs(build_dir, pattern):
            plan = plan_fn(run_dir)
            if isinstance(plan, str):
                results.append((run_dir.name, 0, f"skipped: {plan}"))
                continue
            root, keep = plan
            reclaimed = prune_except(root, keep, dry_run)
            results.append((run_dir.name, reclaimed, "would remove" if dry_run else "removed"))
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-dir", required=True, type=Path)
    parser.add_argument("--profile", default="release")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)

    if not args.target_dir.is_dir():
        print(f"target dir not found: {args.target_dir}", file=sys.stderr)
        return 1
    total = 0
    for name, reclaimed, status in prune(args.target_dir, args.profile, args.dry_run):
        total += reclaimed
        print(f"{name}: {status} {reclaimed / MB:.1f} MB")
    verb = "would reclaim" if args.dry_run else "reclaimed"
    print(f"total {verb}: {total / MB:.1f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
