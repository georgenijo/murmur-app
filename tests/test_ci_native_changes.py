"""The macOS selector uses the PR diff and the PR-head version of Rust files."""

import subprocess

import pytest

from scripts.ci_native_changes import native_changed, native_path


@pytest.mark.parametrize(
    "path",
    [
        ".github/workflows/ci.yml",
        "scripts/ci_macos_inputs.py",
        "app/src-tauri/build.rs",
        "app/src-tauri/Cargo.toml",
        "app/src-tauri/Cargo.lock",
        "app/src-tauri/sidecars/worker/src/lib.rs",
        "app/src-tauri/macos/native",
        "app/src-tauri/capabilities/default.json",
        "app/src-tauri/icons/icon.png",
        "app/src-tauri/tauri.conf.json",
        "app/src-tauri/tauri.test.conf.json",
        "elsewhere/config.plist",
        "elsewhere/service.entitlements.template",
        "elsewhere/bridge.swift",
        "app/src-tauri/src/platform/helpers/shared.rs",
    ],
)
def test_native_paths(path):
    assert native_path(path)


@pytest.mark.parametrize(
    "path",
    [
        "app/src-tauri/src/platform.rs",
        "app/src-tauri/src/spoken_numbers.rs",
        "app/src-tauri/sidecar-notes.md",
        "app/src-tauri/app.conf.json",
        ".github/workflows/release.yml",
    ],
)
def test_shared_paths_need_no_macos_check(path):
    assert not native_path(path)


@pytest.fixture
def repository(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    command("init", "-q")
    return tmp_path


def command(*args):
    return subprocess.check_output(["git", *args], text=True, timeout=10).strip()


def commit():
    command("add", "-A")
    command("-c", "user.name=CI test", "-c", "user.email=ci@example.test", "commit", "-qm", "fixture")
    return command("rev-parse", "HEAD")


@pytest.mark.parametrize(
    ("contents", "expected"),
    [
        ('#[cfg(any(target_os = "macos", test))]', True),
        ('#[cfg(target_vendor = "apple")]', True),
        ("use objc2_foundation::NSString;", True),
        ("fn shared() {}", False),
    ],
)
def test_selection_reads_pr_head_content(repository, contents, expected):
    source = repository / "shared source.rs"
    source.write_text("fn before() {}\n")
    base = commit()
    source.write_text(contents + "\n")
    head = commit()
    command("checkout", "-q", "--detach", base)
    assert native_changed(base, head) is expected


def test_move_out_of_native_directory_still_selects_macos(repository):
    source = repository / "platform" / "shared.rs"
    source.parent.mkdir()
    source.write_text("fn shared() {}\n")
    base = commit()
    source.rename(repository / "shared.rs")
    assert native_changed(base, commit())
# ci probe L-4
