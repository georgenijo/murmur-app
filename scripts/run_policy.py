#!/usr/bin/env python3
"""Run the policy checks that consume the files changed by a pull request."""

from concurrent.futures import ThreadPoolExecutor
import os
import re
import subprocess
import sys


VALIDATORS = (
    "validate_workflow_policy",
    "validate_capture_boundary",
    "validate_reference_docs",
    "validate_markdown_links",
    "check_hunt_sites",
    "check_shadow_sites",
)

# Some docs and agent instructions can link to any file in the repository.
# Run both link checks for every scoped change, including deletions and renames.
LINK_VALIDATORS = {"validate_markdown_links"}
LINK_TESTS = {"agent_text", "markdown_links"}

# Patterns ending in '/' cover a directory, otherwise they name one file.
# Tests using only fixtures or scripts run on the full path, including every
# change under scripts/ or tests/. Each scoped entry names its checkout readers.
PATH_CHECKS = (
    (
        ("docs/", "AGENTS.md", "CLAUDE.md", "README.md", "CHANGELOG.md",
         "THIRD_PARTY_NOTICES.md", ".claude/skills/", "prompts/"),
        ("validate_reference_docs",),
        ("reference_docs",),
    ),
    (("docs/testing/dictation-shadow-soak.md",), (), ("shadow_soak_verdict",)),
    ((".github/workflows/", ".github/actions/setup-frontend/action.yml"),
     ("validate_workflow_policy",), ("workflow_policy",)),
    # The screenshot policy searches the whole app, including files outside src/.
    (("app/",), (), ("workflow_policy",)),
    (
        ("app/src-tauri/",),
        ("validate_capture_boundary",),
        ("ci_rust_library", "dev_signing", "release_artifacts"),
    ),
    (
        ("app/src-tauri/src/",),
        ("check_hunt_sites", "check_shadow_sites", "validate_reference_docs"),
        ("hunt_sites", "reference_docs", "shadow_sites", "shadow_diff_scoped",
         "shadow_soak_verdict"),
    ),
    (("app/src-tauri/crates/",), (), ("shadow_diff_scoped", "shadow_soak_verdict")),
    (("app/src-tauri/macos/FoundationModelsBridge.swift",), (), ("foundation_models_bridge",)),
    (("app/src-tauri/Cargo.toml", "app/src-tauri/.config/nextest.toml"),
     ("validate_workflow_policy",), ("workflow_policy",)),
    (
        ("app/src-tauri/Cargo.toml", "app/src-tauri/Cargo.lock", "app/src-tauri/tauri.conf.json",
         "app/package.json", "app/package-lock.json", "CHANGELOG.md"),
        (),
        ("release_version",),
    ),
    (("infra/native-capture-ci/",), (), ("native_capture_ci",)),
    (
        ("infra/log-receiver/",),
        (),
        ("capture_regression_watch", "dictation_lifecycle", "event_store", "log_receiver",
         "receiver_hang_diagnostics", "receiver_key_scrub", "reliability_slo"),
    ),
)


def select_checks(paths: list[str]) -> tuple[set[str], set[str]] | None:
    """Return scoped validator and test module names, or None for the full run."""
    if not paths:
        return None
    validators = LINK_VALIDATORS.copy()
    tests = LINK_TESTS.copy()
    for path in paths:
        if path.startswith(("scripts/", "tests/")) or path in ("pytest.ini", "requirements-test.txt"):
            return None
        matched = False
        for patterns, path_validators, path_tests in PATH_CHECKS:
            if any(path.startswith(p) if p.endswith("/") else path == p for p in patterns):
                matched = True
                validators.update(path_validators)
                tests.update(path_tests)
        if not matched:
            return None
    return validators, tests


def pull_request_paths(base: str) -> list[str]:
    # Checkout uses GitHub's merge commit. Its first parent is the PR base at
    # event time, so this also works with only two commits' worth of history.
    if not re.fullmatch(r"[0-9a-f]{40}", base):
        return []
    try:
        parent = subprocess.check_output(["git", "rev-parse", "HEAD^1"], text=True).strip()
        if parent != base:
            return []
        diff = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z",
                                        base, "HEAD", "--"])
    except subprocess.CalledProcessError:
        return []
    return [os.fsdecode(path) for path in diff.split(b"\0") if path]


def run_validator(command: list[str]) -> None:
    subprocess.run([sys.executable, *command], check=True)


def main() -> None:
    is_pr = os.environ.get("GITHUB_EVENT_NAME") == "pull_request"
    base = os.environ.get("PR_BASE_SHA", "")
    paths = pull_request_paths(base) if is_pr else []
    selection = select_checks(paths)
    if selection is None:
        validators = VALIDATORS
        pytest_args = ["tests", "-n", "auto", "--dist", "worksteal"]
        print("Policy scope: all checks and Python tests", flush=True)
    else:
        selected_validators, tests = selection
        validators = sorted(selected_validators)
        pytest_args = [f"tests/test_{name}.py" for name in sorted(tests)]
        if len(tests) > 4:
            pytest_args += ["-n", "auto", "--dist", "worksteal"]
        print(f"Policy scope: {', '.join(validators)} and {', '.join(sorted(tests))}", flush=True)

    commands = [[f"scripts/{validator}.py"] for validator in validators]
    if is_pr and (selection is None or any(path.startswith("app/src-tauri/") for path in paths)):
        commands.append(["scripts/check_shadow_diff.py", "--base", base])
    with ThreadPoolExecutor() as executor:
        list(executor.map(run_validator, commands))
    subprocess.run([sys.executable, "-m", "pytest", "-q", *pytest_args], check=True)


if __name__ == "__main__":
    main()
