from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

import pytest

from scripts import run_policy


def test_docs_only():
    assert run_policy.select_checks(["README.md", "docs/DEVELOPMENT.md"]) == (
        {"validate_markdown_links", "validate_reference_docs"},
        {"agent_text", "markdown_links", "reference_docs"},
    )


@pytest.mark.parametrize(("path", "expected_validators", "expected_tests"), [
    ("docs/testing/dictation-shadow-soak.md", {"validate_reference_docs"}, {"shadow_soak_verdict"}),
    ("CHANGELOG.md", {"validate_reference_docs"}, {"release_version"}),
    (".github/workflows/ci.yml", {"validate_workflow_policy"}, {"workflow_policy"}),
    (".github/workflows/merge-train.yml", {"validate_workflow_policy"}, {"workflow_policy"}),
    (".github/actions/setup-frontend/action.yml", {"validate_workflow_policy"}, {"workflow_policy"}),
    ("app/src-tauri/Cargo.toml", {"validate_workflow_policy", "validate_capture_boundary"},
     {"ci_rust_library", "release_version", "workflow_policy"}),
    ("app/src-tauri/.config/nextest.toml", {"validate_workflow_policy"}, {"workflow_policy"}),
    ("app/src-tauri/src/lib.rs", {"validate_reference_docs", "check_hunt_sites", "check_shadow_sites"},
     {"reference_docs", "release_artifacts", "shadow_diff_scoped", "shadow_soak_verdict",
      "shadow_sites", "hunt_sites"}),
    ("app/src-tauri/macos/FoundationModelsBridge.swift", {"validate_capture_boundary"},
     {"foundation_models_bridge"}),
    ("app/package-lock.json", set(), {"release_version", "workflow_policy"}),
    ("infra/log-receiver/event_store.py", set(), {"event_store", "log_receiver"}),
    ("infra/native-capture-ci/run_capture.py", set(), {"native_capture_ci"}),
])
def test_scopes_cover_checkout_readers(path, expected_validators, expected_tests):
    validators, tests = run_policy.select_checks([path])
    assert {"validate_markdown_links"} | expected_validators <= validators
    assert {"agent_text", "markdown_links"} | expected_tests <= tests
    assert all(Path(f"tests/test_{name}.py").is_file() for name in tests)


@pytest.mark.parametrize("path", [
    "scripts/a.sh", "scripts/ci_native_changes.py", "tests/test_ci_native_changes.py",
    "scripts/ci_merge_train.sh", "scripts/merge_train.sh", "tests/fixtures/a.json",
    "pytest.ini", "requirements-test.txt", "some/new/path.md",
])
def test_full_suite_is_the_default(path):
    assert run_policy.select_checks(["docs/DEVELOPMENT.md", path]) is None
    assert run_policy.select_checks([]) is None


def test_diff_counts_both_sides_of_a_rename_and_keeps_whitespace(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    git("init", "-qb", "base")
    git("config", "user.name", "Fixture author")
    git("config", "user.email", "fixture@example.invalid")
    Path("scripts").mkdir()
    Path("scripts/a.py").write_text("pass\n")
    git("add", ".")
    git("commit", "-qm", "base")
    base = git("rev-parse", "HEAD")
    git("switch", "-qc", "topic")
    Path("docs").mkdir()
    git("mv", "scripts/a.py", "docs/a b.md")
    git("commit", "-qm", "topic")
    git("switch", "-q", "base")
    git("merge", "--no-ff", "-qm", "merge", "topic")

    paths = run_policy.pull_request_paths(base)
    assert set(paths) == {"docs/a b.md", "scripts/a.py"}
    assert run_policy.select_checks(paths) is None
    assert run_policy.pull_request_paths(git("rev-parse", "HEAD^2")) == []


@pytest.mark.parametrize("event", ["push", "workflow_dispatch"])
def test_non_pr_events_run_all_validators_and_auto_discover_tests(monkeypatch, event):
    monkeypatch.setenv("GITHUB_EVENT_NAME", event)
    with patch.object(run_policy, "pull_request_paths") as diff, patch.object(
        run_policy.subprocess, "run"
    ) as run:
        run_policy.main()

    diff.assert_not_called()
    assert run.call_count == len(run_policy.VALIDATORS) + 1
    assert {tuple(c.args[0]) for c in run.call_args_list[:-1]} == {
        (sys.executable, f"scripts/{name}.py") for name in run_policy.VALIDATORS
    }
    run.assert_called_with(
        [sys.executable, "-m", "pytest", "-q", "tests", "-n", "auto", "--dist", "worksteal"],
        check=True,
    )


def test_rust_pr_keeps_the_shadow_diff_guard(monkeypatch):
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("PR_BASE_SHA", "a" * 40)
    with (
        patch.object(run_policy, "pull_request_paths", return_value=["app/src-tauri/src/lib.rs"]),
        patch.object(run_policy.subprocess, "run") as run,
    ):
        run_policy.main()
    run.assert_any_call(
        [sys.executable, "scripts/check_shadow_diff.py", "--base", "a" * 40],
        check=True,
    )
