"""`ci_verified_tree.sh` reuses PR results only when they cover the pushed tree."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[1]
REPO = "owner/repo"

# Answers `gh api PATH --jq FILTER` from a JSON fixture; an unknown path fails like the API.
FAKE_GH = f"""#!{sys.executable}
import json, os, subprocess, sys
responses = json.load(open(os.environ["FAKE_GH_RESPONSES"]))
if sys.argv[2] not in responses:
    sys.exit(1)
result = subprocess.run(["jq", "-r", sys.argv[4]], input=json.dumps(responses[sys.argv[2]]), text=True)
sys.exit(result.returncode)
"""


def checks(conclusion):
    run = {"app": {"slug": "github-actions"}, "completed_at": "2026-01-01T00:00:00Z", "conclusion": conclusion}
    return {"check_runs": [run] if conclusion else []}


class Push:
    def __init__(self, root: Path):
        self.root = root / "repo"
        self.root.mkdir()
        self.bin = root / "bin"
        self.bin.mkdir()
        (self.bin / "gh").write_text(FAKE_GH)
        (self.bin / "gh").chmod(0o755)
        self.git("init", "-q", "-b", "main")
        self.commit("README.md", "start")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *args: str) -> str:
        identity = ("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false")
        return subprocess.check_output(["git", *identity, *args], cwd=self.root, text=True).strip()

    def commit(self, path: str, text: str) -> None:
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", path)

    def run(self, *paths: str, macos="success", head_ci="success", base_ci="success", drop=None,
            head_tree=None, ancestry="ahead") -> dict[str, str]:
        for path in paths:
            self.commit(path, "changed")
        if len(paths) > 1:
            self.git("reset", "-q", "--soft", self.base)
            self.git("commit", "-q", "-m", "squash")
        sha, head = self.git("rev-parse", "HEAD"), "f" * 40
        prefix = f"repos/{REPO}"
        responses = {
            f"{prefix}/commits/{sha}/pulls": [
                {"merge_commit_sha": sha, "base": {"ref": "main"}, "number": 1, "head": {"sha": head}}],
            f"{prefix}/git/commits/{head}": {"tree": {"sha": head_tree or self.git("rev-parse", "HEAD^{tree}")}},
            f"{prefix}/commits/{sha}": {"parents": [{"sha": self.base}]},
            f"{prefix}/compare/{self.base}...{head}": {"status": ancestry},
            f"{prefix}/commits/{head}/check-runs?check_name=ci-pass&filter=latest": checks(head_ci),
            f"{prefix}/commits/{head}/check-runs?check_name=rust-macos&filter=latest": checks(macos),
            f"{prefix}/commits/{self.base}/check-runs?check_name=ci-pass&filter=latest": checks(base_ci),
        }
        if drop:
            responses = {path: value for path, value in responses.items() if drop not in path}
        fixture = self.root.parent / "responses.json"
        fixture.write_text(json.dumps(responses))
        output = self.root.parent / "output"
        output.write_text("")
        subprocess.run(
            ["bash", str(ROOT / "scripts/ci_verified_tree.sh")], cwd=self.root, check=True,
            capture_output=True, env={
                **os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}", "REPO": REPO, "SHA": sha,
                "GITHUB_OUTPUT": str(output), "FAKE_GH_RESPONSES": str(fixture),
            })
        return dict(line.split("=", 1) for line in output.read_text().splitlines())


@pytest.fixture
def push(tmp_path):
    return Push(tmp_path)


BOTH = {"verified": "true", "native_verified": "true"}
NOT_NATIVE = {"verified": "true", "native_verified": "false"}
NEITHER = {"verified": "false", "native_verified": "false"}


def test_a_tree_that_passed_macos_on_its_pr_skips_macos(push):
    assert push.run("app/src-tauri/src/audio.rs", base_ci="failure") == BOTH


@pytest.mark.parametrize("path", [
    "app/src-tauri/Cargo.toml", "app/src-tauri/Cargo.lock", "app/src-tauri/.cargo/config.toml",
    "app/src-tauri/sidecars/capture/Cargo.toml", ".github/workflows/ci.yml", "scripts/ci_macos_inputs.py",
])
def test_a_macos_cache_input_runs_macos_so_main_can_save_the_cache(push, path):
    assert push.run("app/src-tauri/src/audio.rs", path) == NOT_NATIVE


def test_frontend_and_docs_after_a_green_main_skip_macos(push):
    assert push.run("app/src/App.tsx", "docs/guide.md", "CHANGELOG.md", macos="skipped") == BOTH


@pytest.mark.parametrize("path", [
    "app/src-tauri/src/shared.rs", "app/src/lib/fixtures/modes.json", "app/package.json",
    "bench/audio/short.txt", "docs.rs", "scripts/new.py",
])
def test_a_possible_native_input_that_skipped_macos_on_its_pr_runs_it(push, path):
    assert push.run("app/src/App.tsx", path, macos="skipped") == NOT_NATIVE


def frontend_files_read_by_rust() -> list[str]:
    found = set()
    sources = subprocess.check_output(["git", "ls-files", "-z", "app/src-tauri/*.rs"], cwd=ROOT, text=True)
    for source in filter(None, sources.split("\0")):
        for reference in re.findall(r'"(?:\.\./)+(src/[^"]+)"', (ROOT / source).read_text()):
            target = ROOT / "app" / reference
            if target.is_dir():
                found.add(f"app/{reference}/any.json")
            elif target.is_file():
                found.add(f"app/{reference}")
    return sorted(found)


def test_the_reference_scan_finds_embedded_frontend_files():
    assert "app/src/lib/settings.ts" in frontend_files_read_by_rust()


@pytest.mark.parametrize("path", frontend_files_read_by_rust())
def test_a_frontend_file_that_rust_reads_runs_macos(push, path):
    assert push.run("app/src/App.tsx", path, macos="skipped") == NOT_NATIVE


@pytest.mark.parametrize("base_ci", ["failure", "cancelled", None])
def test_frontend_after_an_unproven_main_runs_macos(push, base_ci):
    assert push.run("app/src/App.tsx", macos="skipped", base_ci=base_ci) == NOT_NATIVE


@pytest.mark.parametrize("macos", ["failure", "cancelled", None])
def test_shared_rust_without_a_macos_success_runs_macos(push, macos):
    assert push.run("app/src-tauri/src/audio.rs", macos=macos) == NOT_NATIVE


def test_an_api_failure_runs_macos(push):
    assert push.run("app/src/App.tsx", drop="check_name=rust-macos", base_ci=None) == NOT_NATIVE


@pytest.mark.parametrize("problem", [
    {"head_tree": "0" * 40}, {"ancestry": "diverged"}, {"head_ci": "failure"}, {"drop": "/pulls"},
])
def test_an_unverified_tree_runs_everything(push, problem):
    assert push.run("app/src/App.tsx", **problem) == NEITHER
