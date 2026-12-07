#!/usr/bin/env python3
"""Select the macOS PR check from the changed paths and their PR-head contents."""

import os
from pathlib import PurePosixPath
import re
import subprocess
import sys


NATIVE_DIRS = {
    ("app", "src-tauri", name)
    for name in ("sidecars", "macos", "capabilities", "icons")
}
NATIVE_FILES = {
    "scripts/ci_macos_inputs.py",
    "app/src-tauri/build.rs",
    "app/src-tauri/Cargo.toml",
    "app/src-tauri/Cargo.lock",
    ".github/workflows/ci.yml",
}
NATIVE_RUST = re.compile(rb'target_os\s*=\s*"macos"|target_vendor\s*=\s*"apple"|objc2')


def native_path(path: str) -> bool:
    parts = PurePosixPath(path).parts
    name = parts[-1]
    return (
        path in NATIVE_FILES
        or parts[:3] in NATIVE_DIRS
        or "platform" in parts[:-1]
        or (name.startswith("tauri") and name.endswith(".conf.json"))
        or name.endswith((".plist", ".swift"))
        or ".entitlements" in name
    )


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], timeout=30)


def native_changed(base: str, head: str) -> bool:
    # Without rename detection the old and new paths are checked independently.
    changes = git("diff", "--name-status", "--no-renames", "-z", f"{base}...{head}", "--")
    fields = changes.split(b"\0")[:-1]
    for status, raw_path in zip(fields[::2], fields[1::2], strict=True):
        path = os.fsdecode(raw_path)
        if native_path(path):
            return True
        if status != b"D" and path.endswith(".rs"):
            if NATIVE_RUST.search(git("show", f"{head}:{path}")):
                return True
    return False


if __name__ == "__main__":
    base, head = sys.argv[1:]
    print(f"native={str(native_changed(base, head)).lower()}")
