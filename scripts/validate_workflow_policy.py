#!/usr/bin/env python3
"""Validate Murmur's CI, trusted release-build, cache, and promotion policy."""

from pathlib import Path
import re
from typing import Optional


ROOT = Path(__file__).resolve().parents[1]
CI_WORKFLOW = ROOT / ".github/workflows/ci.yml"
DEPENDENCY_AUDIT_WORKFLOW = ROOT / ".github/workflows/dependency-audit.yml"
MERGE_TRAIN_WORKFLOW = ROOT / ".github/workflows/merge-train.yml"
FRONTEND_CACHE_WORKFLOW = ROOT / ".github/workflows/frontend-cache.yml"
CACHE_HYGIENE_WORKFLOW = ROOT / ".github/workflows/cache-hygiene.yml"
FRONTEND_SETUP_ACTION = ROOT / ".github/actions/setup-frontend/action.yml"
RELEASE_BUILD_WORKFLOW = ROOT / ".github/workflows/release-build.yml"
RELEASE_REHEARSAL_WORKFLOW = ROOT / ".github/workflows/release-rehearsal.yml"
RELEASE_WORKFLOW = ROOT / ".github/workflows/release.yml"
RELEASE_START_WORKFLOW = ROOT / ".github/workflows/release-start.yml"
OTA_CANARY_WORKFLOW = ROOT / ".github/workflows/ota-canary.yml"
PAGES_WORKFLOW = ROOT / ".github/workflows/pages.yml"
CARGO_TOML = ROOT / "app/src-tauri/Cargo.toml"
NEXTEST_CONFIG = ROOT / "app/src-tauri/.config/nextest.toml"

RELEASE_BUILD_GUARD = (
    '"${{ github.event_name == \'workflow_dispatch\' || '
    "startsWith(github.event.head_commit.message, 'chore: bump version') }}\""
)
CI_FRONTEND_JOBS = ("unit-tests", "ui-tests", "ui-compat")
CI_BUILD_JOBS = (*CI_FRONTEND_JOBS, "rust-macos", "rust-linux", "site-check")
FRONTEND_CONDITION = "needs.changes.outputs.frontend == 'true' || needs.changes.outputs.github == 'true'"
CI_JOB_CONDITIONS = {
    **{job: FRONTEND_CONDITION for job in CI_FRONTEND_JOBS},
    "rust-macos": "needs.changes.outputs.native == 'true'",
    "rust-linux": "needs.changes.outputs.linux == 'true'",
    "site-check": "needs.changes.outputs.site == 'true'",
}
CI_SELECTED_EXPRESSIONS = {
    "policy": None,
    **{job: FRONTEND_CONDITION for job in CI_FRONTEND_JOBS},
    "rust-macos": "needs.changes.outputs.native",
    "rust-linux": "needs.changes.outputs.linux",
    "site-check": "needs.changes.outputs.site",
}
# The change filters and the outputs that select jobs from them. A misspelt glob
# (`app/src-taurii/**`) or an output forced to `false` would skip the Rust jobs on a Rust-only
# PR, and `ci-pass` accepts a job its filters did not select.
CI_FILTER_PATHS = {
    "frontend": (
        "app/src/**",
        "app/public/**",
        "app/index.html",
        "app/log-viewer.html",
        "app/overlay.html",
        "app/package.json",
        "app/package-lock.json",
        "app/tsconfig*.json",
        "app/vite.config.ts",
        "app/vitest.config.ts",
        "app/vitest.setup.ts",
        "app/visual-fixtures.html",
        "app/visual-tests/**",
        "app/playwright*.ts",
        "app/src-tauri/tauri.conf.json",
        "app/src-tauri/capabilities/**",
    ),
    "rust": (
        "app/src-tauri/**",
        "scripts/configure_ci_rust_library.py",
        "app/src-tauri/Cargo.toml",
        "app/src-tauri/Cargo.lock",
        "Cargo.toml",
        "Cargo.lock",
        "rustfmt.toml",
    ),
    "github": (".github/**",),
    "site": (
        "site/**",
        ".github/actions/setup-frontend/**",
        "app/package.json",
        "app/package-lock.json",
    ),
}
CI_CHANGES_OUTPUTS = {
    'verified': "${{ steps.verified.outputs.verified == 'true' }}",
    'cache_only': '${{ steps.mode.outputs.cache_only }}',
    'frontend': "${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.frontend == 'true' }}",
    'github': "${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.github == 'true' }}",
    'linux': "${{ github.event_name == 'push' || steps.filter.outputs.rust == 'true' || steps.filter.outputs.github == 'true' }}",
    'native': '${{ steps.native.outputs.native }}',
    'site': "${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.site == 'true' }}",
    'rust_suites': '${{ steps.mode.outputs.cache_only == \'true\' && \'["default"]\' || \'["default","internal-benchmark","lint"]\' }}',
}
CI_FILTER_RESULT_STEP = """      - name: Require the change filter result
        env:
          FRONTEND: ${{ steps.filter.outputs.frontend }}
          RUST: ${{ steps.filter.outputs.rust }}
          GITHUB_CHANGED: ${{ steps.filter.outputs.github }}
          SITE: ${{ steps.filter.outputs.site }}
          NATIVE: ${{ steps.native.outputs.native }}
          CACHE_ONLY: ${{ steps.mode.outputs.cache_only }}
        run: |
          for value in "$FRONTEND" "$RUST" "$GITHUB_CHANGED" "$SITE" "$NATIVE" "$CACHE_ONLY"; do
            if [ "$value" != "true" ] && [ "$value" != "false" ]; then
              echo "the change filter produced no answer: '$value'"
              exit 1
            fi
          done
"""
CI_MODE_STEP = """      - name: Select cache-only Linux work
        id: mode
        env:
          CACHE_ONLY: "${{ steps.verified.outputs.verified == 'true' || (github.event_name == 'push' && startsWith(github.event.head_commit.message, 'chore: bump version')) }}"
        run: echo "cache_only=$CACHE_ONLY" >> "$GITHUB_OUTPUT"
"""
CI_NATIVE_STEP = """      - name: Select native macOS work
        id: native
        env:
          BASE: ${{ github.event.pull_request.base.sha || 'origin/main' }}
          HEAD: ${{ github.event.pull_request.head.sha || github.sha }}
          NATIVE_VERIFIED: ${{ steps.verified.outputs.native_verified }}
        run: |
          # A shared signature change can break an untouched macOS-only caller.
          # Run the native check on main unless its inputs already passed it.
          if [[ "$GITHUB_EVENT_NAME" == push && "$NATIVE_VERIFIED" == true ]]; then
            echo "native=false" >> "$GITHUB_OUTPUT"
          elif [[ "$GITHUB_EVENT_NAME" == push ]]; then
            echo "native=true" >> "$GITHUB_OUTPUT"
          else
            python3 scripts/ci_native_changes.py "$BASE" "$HEAD" >> "$GITHUB_OUTPUT"
          fi"""
CI_REQUIRED_RESULTS = """          if [ "${{ needs.changes.result }}" != "success" ]; then
            echo "changes did not succeed"
            exit 1
          fi

          require_selected() {
            local selected="$1" result="$2" job="$3"
            if [ "$result" = "success" ]; then
              return
            fi
            if [ "$selected" = "false" ] && [ "$result" = "skipped" ]; then
              return
            fi
            echo "$job did not succeed: $result"
            exit 1
          }"""
CI_RUST_SUITES = ("default", "internal-benchmark", "lint")


def suite_condition(suite: str) -> str:
    return f"needs.changes.outputs.cache_only != 'true' && matrix.suite == '{suite}'"

SEMVER = re.compile(
    r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$"
)


def job_block(workflow: str, job: str) -> str:
    match = re.search(
        rf"^  {re.escape(job)}:\n(?P<body>.*?)(?=^  [A-Za-z0-9_-]+:\n|\Z)",
        workflow,
        re.MULTILINE | re.DOTALL,
    )
    if not match:
        raise AssertionError(f"missing job: {job}")
    return match.group("body")


def scalar(block: str, key: str) -> str:
    match = re.search(rf"^    {re.escape(key)}:\s*(.+)$", block, re.MULTILINE)
    if not match:
        raise AssertionError(f"missing {key!r} in job block")
    return match.group(1).strip()


def named_step_block(text: str, name: str, indent: int) -> str:
    marker = " " * indent + f"- name: {name}\n"
    start = text.find(marker)
    if start < 0:
        raise AssertionError(f"missing step: {name}")
    next_step = text.find("\n" + " " * indent + "- name:", start + len(marker))
    if next_step < 0:
        next_step = len(text)
    return text[start:next_step]


def step_fields(block: str, indent: int) -> dict[str, str]:
    """The executable fields of one workflow step: `key -> value`, the value of a block scalar
    joined on spaces (a folded `run` is one line to the shell). Comment lines between keys are
    skipped, so a field that was commented out is missing. A step line that is not a field is
    refused, and so is a key given twice."""
    fields: dict[str, list[str]] = {}
    key = None
    for line in block.split("\n")[1:]:
        if not line.strip():
            continue
        pad = len(line) - len(line.lstrip())
        text = line.strip()
        if pad == indent + 2 and not text.startswith("#"):
            match = re.fullmatch(r"([A-Za-z_-]+):\s*(.*)", text)
            if not match or match.group(1) in fields:
                raise AssertionError(f"unreadable or repeated step field: {line!r}")
            key = match.group(1)
            fields[key] = [match.group(2)]
        elif pad > indent + 2 and key is not None:
            fields[key].append(text)
        elif text.startswith("#") and pad >= indent + 2:
            continue
        else:
            raise AssertionError(f"unexpected line in a step: {line!r}")
    values = {}
    for name, parts in fields.items():
        value = " ".join(part for part in parts if part).strip()
        values[name] = re.sub(r"^[>|][-+]?\s*", "", value)
    return values


def validate_exact_step(job: str, name: str, expected: dict[str, str]) -> None:
    """A step that must run exactly as written: its fields are `expected`, no more (no
    `continue-on-error`, `shell`, `working-directory` or any other key), and its `run` text is
    the whole command, so `|| true`, a `;`-chained command, a command in a comment and a
    weakened `if` all fail (the job's failure then reaches `ci-pass`)."""
    fields = step_fields(named_step_block(job, name, 6), 6)
    fields.pop("name", None)
    assert fields == expected, (
        f"step {name!r} must be exactly {expected!r}, found {fields!r}"
    )


def validate_sherpa_refresh(job: str, build_marker: str) -> None:
    """A release-profile Rust cache restore must be followed by the sherpa guard.

    rust-cache can restore a partial hit that keeps the sherpa-onnx-sys build
    fingerprint but not its native libraries, failing the build with "could not
    find native static library". The guard has to run after the restore and
    before the first step that compiles the application.
    """
    guard = named_step_block(job, "Refresh sherpa-onnx native libraries", 6)
    assert "cd app/src-tauri" in guard
    assert "rm -rf target/sherpa-onnx-prebuilt" in guard
    # Release builds use the release profile; plain `cargo clean -p` only
    # cleans the dev profile and would leave the stale fingerprint in place.
    assert "cargo clean --release -p sherpa-onnx-sys" in guard
    restore = job.index("uses: swatinem/rust-cache@v2")
    assert restore < job.index(guard) < job.index(build_marker)


def validate_single_pass_native_build(job: str, step_name: str) -> None:
    """The app, capture helper and capture worker build in one cargo invocation.

    `tauri build` forwards the app and helper packages to one `cargo build`
    (the dependency graph the binaries share compiles once). build.rs drops
    externalBin from the tauri-build config only, and beforeBundleCommand stages
    the four binaries after cargo and before the bundler.
    """
    step = named_step_block(job, step_name, 6)
    assert 'MURMUR_DEFER_EXTERNAL_BIN_STAGE: "1"' in step
    assert (
        '"beforeBundleCommand":"python3 ../scripts/build_capture_helpers.py '
        '--release --stage-only"' in step
    )
    assert "-- --locked -p ui -p murmur-capture-helper" in step
    assert "-p murmur-speech-helper" in step
    assert "--bins" not in step, "tauri-cli already appends --bins"
    for marker in (
        "CCACHE_DIR: ${{ github.workspace }}/.ci-ccache",
        'CCACHE_NOHASHDIR: "1"',
        "CCACHE_BASEDIR: ${{ github.workspace }}",
        'CCACHE_COMPILERCHECK: "%compiler% --version"',
        "CCACHE_MAXSIZE: 150M",
        'CFLAGS: "-g0"',
        'CXXFLAGS: "-g0"',
        "PKG_CONFIG_LIBDIR: /var/empty",
        "unset PKG_CONFIG_PATH",
        "export MURMUR_APP_VERSION",
        "CMAKE_C_COMPILER_LAUNCHER=ccache",
    ):
        assert marker in step, marker
    # The launcher is only valid where ccache was installed (Rust-cache miss).
    assert "if command -v ccache" in step


def should_run_release_build(
    event_name: str, head_commit_message: Optional[str]
) -> bool:
    return event_name == "workflow_dispatch" or (
        event_name == "push"
        and (head_commit_message or "").startswith("chore: bump version")
    )


def should_auto_promote(
    *,
    event_name: str,
    workflow_name: str,
    workflow_path: str,
    conclusion: str,
    head_branch: str,
    source_event: str,
    head_commit_message: Optional[str],
) -> bool:
    return (
        event_name == "workflow_run"
        and workflow_name == "Release Build"
        and workflow_path.split("@", 1)[0] == ".github/workflows/release-build.yml"
        and conclusion == "success"
        and head_branch == "main"
        and source_event == "push"
        and (head_commit_message or "").startswith("chore: bump version")
    )


def release_tag_for_versions(
    tauri_version: str,
    cargo_version: str,
    lock_version: str,
    package_version: str,
    package_lock_version: str,
    changelog_version: str,
) -> str:
    if not SEMVER.fullmatch(tauri_version):
        raise AssertionError(f"invalid release version: {tauri_version}")
    if any(
        version != tauri_version
        for version in (
            cargo_version,
            lock_version,
            package_version,
            package_lock_version,
            changelog_version,
        )
    ):
        raise AssertionError("release version surfaces differ")
    return f"v{tauri_version}"


def tag_action(existing_sha: Optional[str], source_sha: str) -> str:
    if existing_sha is None:
        return "create"
    if existing_sha != source_sha:
        raise AssertionError("existing tag points to a different commit")
    return "reuse"


def validate_frontend_jobs(ci: str) -> None:
    unit, chromium, compatibility = (job_block(ci, job) for job in CI_FRONTEND_JOBS)
    for job in (unit, chromium, compatibility):
        assert scalar(job, "runs-on") == "ubuntu-latest"
        assert "continue-on-error:" not in job, "frontend failures must reach ci-pass"
    for job in (unit, chromium):
        assert "\n    container:" not in job
        shards = re.search(
            r"^    strategy:\n      fail-fast: false\n      matrix:\n        shard: \[([0-9, ]+)\]$",
            job,
            re.MULTILINE,
        )
        assert shards, "frontend shard matrix missing"
        indices = [int(index) for index in shards[1].split(",")]
        assert indices == list(range(1, len(indices) + 1)), "frontend shards must cover 1 through N"
        if job == unit:
            assert 3 in indices, "unit-tests shard 3 runs TypeScript"
        else:
            assert 4 in indices, "ui-tests shard 4 runs the dev-server checks"
        assert "      - uses: ./.github/actions/setup-frontend\n" in job

    validate_exact_step(unit, "TypeScript check", {
        "if": "matrix.shard == 3",
        "working-directory": "app",
        "run": "./node_modules/.bin/tsc --noEmit",
    })
    validate_exact_step(chromium, "Playwright dev-server checks", {
        "if": "matrix.shard == 4",
        "working-directory": "app",
        "env": "MURMUR_VISUAL_PREVIEW: '0' PLAYWRIGHT_BROWSERS_PATH: ${{ runner.temp }}/murmur-chromium",
        "run": "npm run test:visual -- --project=chromium-dev --workers=4",
    })
    for job, name, command in (
        (unit, "Unit tests", "npm test -- --shard="),
        (chromium, "Playwright Chromium UI tests", "npm run test:visual -- --project=chromium "),
        (compatibility, "Playwright compatibility tests", "npm run test:visual -- --project=chromium-container --project=webkit "),
    ):
        step = step_fields(named_step_block(job.split("\n  #", 1)[0], name, 6), 6)
        assert "if" not in step, f"{name} must run whenever its job is selected"
        assert step.get("run", "").startswith(command), f"missing command for {name}"
        if job in (unit, chromium):
            assert "${{ matrix.shard }}/${{ strategy.job-total }}" in step["run"]


def validate_frontend_cache(workflow: str, action: str) -> None:
    triggers = workflow.split("\non:\n", 1)[1].split("\n\n", 1)[0]
    assert triggers.startswith("  push:\n    branches: [main]\n    paths:\n")
    assert not re.search(r"^  (?!push:)[a-z_]", triggers, re.MULTILINE), (
        "only a push to main may warm frontend caches"
    )
    for name, miss in (
        ("Save node_modules", "steps.modules.outputs.cache-hit != 'true'"),
        (
            "Save Chromium headless shell",
            "inputs.chromium == 'true' && steps.chromium.outputs.cache-hit != 'true'",
        ),
    ):
        step = step_fields(named_step_block(action, name, 4), 4)
        assert step["uses"] == "actions/cache/save@v4"
        assert step["if"] == "github.ref == 'refs/heads/main' && inputs.save == 'true' && " + miss
    assert "uses: actions/cache@" not in action, "restore must never implicitly save a PR cache"


def validate_linux_ci(job: str) -> None:
    assert scalar(job, "runs-on") == "ubuntu-latest"
    assert "components: clippy, rustfmt" in named_step_block(job, "Install Rust", 6)
    metadata = (
        "cargo nextest run --cargo-metadata target/ci-cargo-metadata.json"
        " --binaries-metadata target/ci-test-binaries.json"
    )
    for step, suite, selection in (
        ("Run tests", "default", "kind(lib) | binary(c13_3_bug_replays)"),
        ("Run admission tests with internal-benchmark", "internal-benchmark", "test(/dictation_admission::/) | test(/corpus::/)"),
    ):
        validate_exact_step(job, step, {
            "if": suite_condition(suite),
            "run": f"{metadata} -E '{selection}'",
        })
    validate_exact_step(job, "Run golden dictation scenarios 100 times", {
        "if": suite_condition("default"),
        "timeout-minutes": "5",
        "env": 'MURMUR_GOLDEN_REPEAT: "100"',
        "run": f"{metadata} -E 'kind(lib) & test(/golden_tests::golden_/)'",
    })
    validate_exact_step(job, "Build and run deterministic dictation evaluation", {
        "if": suite_condition("internal-benchmark"),
        "run": "cargo build --locked --example murmur-eval"
        " target/debug/examples/murmur-eval deterministic --output target/murmur-eval/ci-report.json",
    })
    needs_cache = "steps.rust-cache-lookup.outputs.cache-hit != 'true'"
    lint = "matrix.suite == 'lint'"
    validate_exact_step(job, "Check Rust formatting", {"if": lint, "run": "cargo fmt --all -- --check"})
    lint_or_seed = (
        f"{lint} || (github.ref == 'refs/heads/main' && matrix.suite == 'default' && "
        f"{needs_cache} && steps.rust-cache.outputs.cache-hit != 'true')"
    )
    validate_exact_step(job, "Lint Rust", {
        "if": lint_or_seed,
        "run": "cargo clippy --locked --workspace --all-targets -- -D warnings",
    })
    test_setup = f"{needs_cache} && matrix.suite != 'lint'"
    assert step_fields(named_step_block(job, "Install cargo-nextest", 6), 6)["if"] == test_setup
    build = step_fields(named_step_block(job, "Build test binaries", 6), 6)
    assert set(build) == {"if", "env", "run"}
    assert build["if"] == test_setup, "a cache miss must build test binaries outside the lint job"
    assert build["env"] == "SUITE: ${{ matrix.suite }}"
    for command in (
        "default) targets=(--workspace --exclude murmur-capture-helper --lib --test c13_3_bug_replays) ;;",
        'internal-benchmark) targets=(--lib --features "$SUITE") ;;',
        'cargo nextest list --locked "${targets[@]}" --message-format json --list-type binaries-only > target/ci-test-binaries.json',
        "cargo metadata --locked --filter-platform x86_64-unknown-linux-gnu --format-version 1 > target/ci-cargo-metadata.json",
    ):
        assert command in build["run"], command
    cache = step_fields(named_step_block(job, "Cache Rust dependencies", 6), 6)
    lookup = step_fields(named_step_block(job, "Look up the main Rust cache", 6), 6)
    for step in (lookup, cache):
        assert step["uses"] == "swatinem/rust-cache@v2"
        assert "add-rust-environment-hash-key: false" in step["with"]
        assert "key: rust-${{ steps.native-deps.outputs.rust }}-v3-${{ steps.native-deps.outputs.cache }}" in step["with"]
    assert '\n      SOURCE_DATE_EPOCH: "0"\n' in job, "the shared cache needs ggml built for any runner CPU"
    assert cache["if"] == needs_cache
    assert cache["id"] == "rust-cache"
    assert "save-if: ${{ github.ref == 'refs/heads/main' && matrix.suite == 'default' }}" in cache["with"]
    assert lookup["id"] == "rust-cache-lookup"
    assert lookup["if"] == "needs.changes.outputs.cache_only == 'true'"
    assert 'lookup-only: "true"' in lookup["with"] and 'save-if: "false"' in lookup["with"]
    key_recipe = named_step_block(job, "Read native dependency versions", 6)
    assert '[p for p in packages if "source" in p]' in key_recipe
    assert '["rustc", "--version"]' in key_recipe


def validate_native_ci(job: str) -> None:
    assert scalar(job, "runs-on") == "macos-latest"
    assert not re.search(r"^    strategy:", job, re.MULTILINE), "one macOS runner per selected tree"
    assert re.search(r'^      CI_RUST_VERSION: "\d+\.\d+\.\d+"$', job, re.MULTILINE)
    assert re.search(r'^      CI_NEXTEST_VERSION: "\d+\.\d+\.\d+"$', job, re.MULTILINE)
    assert "configure_ci_rust_library.py" in named_step_block(job, "Configure test-only Rust library", 6)
    assert job.index("name: Configure test-only Rust library") < job.index("name: Cache Rust dependencies")
    validate_exact_step(job, "Read native dependency versions", {
        "id": "native-deps",
        "run": "python3 scripts/ci_macos_inputs.py key",
    })
    cache = step_fields(named_step_block(job, "Cache Rust dependencies", 6), 6)
    assert cache["id"] == "rust-cache" and cache["uses"] == "swatinem/rust-cache@v2"
    for setting in (
        "add-rust-environment-hash-key: false",
        "key: rust-${{ env.CI_RUST_VERSION }}-nextest-${{ env.CI_NEXTEST_VERSION }}-v1-${{ steps.native-deps.outputs.cache }}",
        "save-if: ${{ github.ref == 'refs/heads/main' }}",
        ".ci-macos",
    ):
        assert setting in cache["with"], setting
    cache_miss = "steps.rust-cache.outputs.cache-hit != 'true'"
    for name in ("Install Rust", "Install cargo-nextest", "Fetch native build inputs"):
        step = step_fields(named_step_block(job, name, 6), 6)
        assert step["if"] == cache_miss, f"{name} must run only on a cache miss"
        assert 0 < int(step["timeout-minutes"]) < 10
    assert 'rustup toolchain install "$CI_RUST_VERSION" --profile minimal --component clippy' in job
    nextest_install = named_step_block(job, "Install cargo-nextest", 6)
    assert "uses: taiki-e/install-action@v2" in nextest_install
    assert "tool: cargo-nextest@${{ env.CI_NEXTEST_VERSION }}" in nextest_install
    assert "run: python3 scripts/ci_macos_inputs.py prepare" in named_step_block(job, "Fetch native build inputs", 6)
    setup = step_fields(named_step_block(job, "Set up offline native build", 6), 6)
    assert set(setup) == {"run"}, "offline setup must apply on both cache paths"
    assert 'test -d "$index/.cache"' in setup["run"]
    assert "https://static.crates.io/crates" in setup["run"] and '> "$index/config.json"' in setup["run"]
    assert "CARGO_NET_OFFLINE=true" in setup["run"]
    assert "GIT_ALLOW_PROTOCOL=file" in setup["run"]
    assert ".ci-macos/sherpa.tar.bz2" in setup["run"]
    assert "SHERPA_ONNX_LIB_DIR: ${{ github.workspace }}/.ci-sherpa-onnx/lib" in job
    assert "MESON_PACKAGE_CACHE_DIR: ${{ github.workspace }}/.ci-macos/meson-packages" in job
    assert "brew " not in job and "cargo clean -p sherpa-onnx-sys" not in job
    assert job.index("name: Cache Rust dependencies") < job.index("name: Fetch native build inputs")
    assert job.index("name: Fetch native build inputs") < job.index("name: Set up offline native build")
    assert job.index("name: Set up offline native build") < job.index("name: Build capture isolation helpers")
    capture = step_fields(named_step_block(job, "Build capture isolation helpers", 6), 6)
    assert set(capture) == {"run"}, "always build native helpers on a selected tree"
    for command in (
        "swiftc -warnings-as-errors",
        "sidecars/capture-agent/main.swift",
        "cargo build --locked -p murmur-capture-helper -p murmur-speech-helper --bins",
        "cp target/debug/murmur-speech-helper",
        "binaries/murmur-speech-helper-aarch64-apple-darwin",
        "cp target/debug/murmur-capture-worker",
        "cp target/debug/murmur-capture-helper",
        "binaries/murmur-capture-worker-aarch64-apple-darwin",
        "binaries/murmur-capture-helper-aarch64-apple-darwin",
    ):
        assert command in capture["run"], command
    assert "MURMUR_CAPTURE_ROLE" not in capture["run"]
    assert "CARGO_TARGET_DIR" not in capture["run"]
    build = step_fields(named_step_block(job, "Build native test binaries", 6), 6)
    assert set(build) == {"run"}
    for command in (
        "cargo nextest list --locked -p ui -p murmur-capture-helper",
        "--lib --bin murmur-capture-helper --test topology_watch",
        "--message-format json --list-type binaries-only > target/ci-native-test-binaries.json",
        "cargo metadata --locked --format-version 1 > target/ci-native-cargo-metadata.json",
    ):
        assert command in build["run"], command
    nextest = (
        "cargo nextest run --cargo-metadata target/ci-native-cargo-metadata.json"
        " --binaries-metadata target/ci-native-test-binaries.json"
    )
    for name, command in (
        ("Run native Rust tests", nextest + " --profile ci-macos-native"),
        ("Run passive capture topology test", nextest + " --run-ignored only -E 'binary(=topology_watch)'"),
        ("Lint Rust", "cargo clippy --locked --workspace --all-targets -- -D warnings"),
    ):
        validate_exact_step(job, name, {"run": f"cd app/src-tauri && {command}"})
    assert job.count("cargo clippy") == 1
    assert "cargo fmt" not in job and "MURMUR_GOLDEN_REPEAT" not in job


def validate_policy_job(policy: str) -> None:
    assert not re.search(r"^    if:", policy, re.MULTILINE), "policy must run on every CI event"
    assert "needs:" not in policy, "policy must start without waiting"
    assert "continue-on-error:" not in policy, "policy failures must reach ci-pass"
    validate_exact_step(
        policy,
        "Run repository policy checks",
        {
            "env": (
                "PR_BASE_SHA: ${{ github.event.pull_request.base.sha }} "
                "PYTHONPATH: ${{ runner.temp }}/policy-python"
            ),
            "run": "python3 scripts/run_policy.py",
        },
    )
    install = named_step_block(policy, "Install pinned Python test dependencies", 6)
    assert "install --target \"$RUNNER_TEMP/policy-python\" -r requirements-test.txt" in install
    restore = named_step_block(policy, "Restore Python test dependencies", 6)
    assert "hashFiles('requirements-test.txt')" in restore
    save = named_step_block(policy, "Save Python test dependencies on main", 6)
    assert "github.event_name == 'push' && github.ref == 'refs/heads/main'" in save


def validate_dependency_audit(workflow: str) -> None:
    paths = (
        "    paths:\n"
        "      - '**/Cargo.lock'\n"
        "      - '**/package-lock.json'\n"
        "      - '**/.cargo/audit.toml'\n"
        "      - '**/.npmrc'\n"
        "      - '.github/workflows/dependency-audit.yml'\n"
    )
    assert f"\non:\n  pull_request:\n{paths}  push:\n    branches: [main]\n{paths}" in workflow
    assert re.search(r"^  schedule:\n    - cron: '[0-9]+ [0-9]+ \* \* [0-6]'$", workflow, re.M)
    dependency_audit = job_block(workflow, "dependency-audit")
    rust_audit = named_step_block(
        dependency_audit, "Audit Rust dependencies (advisory)", 6
    )
    assert "continue-on-error: true" in rust_audit
    assert "cargo audit" in rust_audit
    audit_install = named_step_block(dependency_audit, "Install cargo-audit", 6)
    assert "uses: taiki-e/install-action@v2" in audit_install
    assert "tool: cargo-audit@0.22.2" in audit_install
    npm_audit = named_step_block(
        dependency_audit, "Audit npm dependencies (advisory)", 6
    )
    assert "continue-on-error: true" in npm_audit
    assert "npm audit --audit-level=high" in npm_audit


def validate_site_check(job: str) -> None:
    """The landing-page check runs the whole suite and leaves the tracked screenshots alone."""
    assert scalar(job, "runs-on") == "ubuntu-latest"
    assert "continue-on-error:" not in job, "site failures must reach ci-pass"
    validate_exact_step(job, "Set up frontend and Chromium", {
        "uses": "./.github/actions/setup-frontend",
        "timeout-minutes": "4",
        "with": "chromium: 'true'",
    })
    validate_exact_step(job, "Check the landing page", {
        "env": "PLAYWRIGHT_BROWSERS_PATH: ${{ runner.temp }}/murmur-chromium",
        "run": "node site/tools/check-landing.mjs --no-shots",
    })


def validate_pages(workflow: str) -> None:
    """Pages deploys only staged public files from main, with least privilege."""
    assert (
        "\non:\n  push:\n    branches: [main]\n    paths:\n      - 'site/**'\n"
        "      - '.github/workflows/pages.yml'\n  workflow_dispatch:\n"
    ) in workflow, "Pages must deploy on main pushes touching site/ and on manual dispatch"
    permissions = re.search(r"^permissions:\n(?P<body>(?:  [^\n]+\n)+)", workflow, re.MULTILINE)
    assert permissions and set(permissions["body"].splitlines()) == {
        "  contents: read",
        "  pages: write",
        "  id-token: write",
    }, "Pages must use only the permission scopes the deploy needs"
    assert workflow.count("permissions:") == 1, "Pages permissions must be declared once"
    assert "\nconcurrency:\n  group: pages\n  cancel-in-progress: false\n" in workflow
    assert "secrets." not in workflow, "Pages must use only the built-in token"

    preflight = job_block(workflow, "preflight")
    assert scalar(preflight, "if") == "github.ref == 'refs/heads/main'", (
        "Pages preflight must only run on main"
    )
    assert "continue-on-error:" not in preflight
    assert (
        "    outputs:\n"
        "      enabled: ${{ steps.pages_status.outputs.enabled }}\n"
    ) in preflight, "Pages preflight must forward pages_status.outputs.enabled"
    status_step = named_step_block(preflight, "Check whether GitHub Pages is enabled", 6)
    status_fields = step_fields(status_step, 6)
    assert set(status_fields) == {"id", "env", "run"}, f"unexpected preflight fields: {status_fields}"
    assert status_fields["id"] == "pages_status"
    assert status_fields["env"] == "GH_TOKEN: ${{ github.token }}", (
        "Pages preflight must pass github.token as GH_TOKEN"
    )
    assert "/repos/${GITHUB_REPOSITORY}/pages" in status_fields["run"]
    assert '"$code" = "200"' in status_fields["run"]
    assert '"$code" = "404"' in status_fields["run"]
    assert "exit 1" in status_fields["run"]

    deploy = job_block(workflow, "deploy")
    assert scalar(deploy, "needs") == "preflight"
    assert (
        scalar(deploy, "if")
        == "github.ref == 'refs/heads/main' && needs.preflight.outputs.enabled == 'true'"
    ), "Pages deploy must require main and an enabled Pages site"
    assert "continue-on-error:" not in deploy
    assert (
        "    environment:\n"
        "      name: github-pages\n"
        "      url: ${{ steps.deployment.outputs.page_url }}\n"
    ) in deploy, "Pages deploy must target the github-pages environment"
    stage_step = named_step_block(deploy, "Stage public site files", 6)
    assert stage_step.rstrip("\n") == (
        "      - name: Stage public site files\n"
        "        run: |\n"
        '          out="$RUNNER_TEMP/site-dist"\n'
        '          rm -rf "$out"\n'
        '          mkdir -p "$out"\n'
        '          cp site/index.html site/styles.css site/main.js "$out/"\n'
        '          cp -R site/assets "$out/assets"\n'
        '          test -f "$out/index.html"\n'
        '          test ! -e "$out/tools"\n'
        '          test ! -e "$out/README.md"'
    ), f"Pages staging step must preserve exact line-separated commands: {stage_step!r}"
    validate_exact_step(deploy, "Configure Pages", {
        "uses": "actions/configure-pages@v5",
    })
    validate_exact_step(deploy, "Upload Pages artifact", {
        "uses": "actions/upload-pages-artifact@v3",
        "with": "path: ${{ runner.temp }}/site-dist",
    })
    validate_exact_step(deploy, "Deploy to GitHub Pages", {
        "id": "deployment",
        "uses": "actions/deploy-pages@v4",
    })


def validate_ci(ci: str) -> None:
    assert "\non:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:\n" in ci
    changes = job_block(ci, "changes")
    validate_policy_job(job_block(ci, "policy"))
    rust_macos = job_block(ci, "rust-macos")
    rust_linux = job_block(ci, "rust-linux")
    ci_pass = job_block(ci, "ci-pass")
    assert not re.search(r"^    if:", changes, re.MULTILINE), "main pushes must check native code and warm Rust caches"
    verified = named_step_block(changes, "Check whether this tree already passed on its PR", 6)
    assert "if: github.event_name == 'push'" in verified
    assert "run: bash scripts/ci_verified_tree.sh" in verified
    assert "fetch-depth: 0" in changes, "the PR-head diff needs its merge base"
    assert changes.count("run:") == 4, "changes must only filter paths and inspect the verified tree"
    assert CI_MODE_STEP in changes, "verified and release-bump pushes only refresh Linux caches"
    assert CI_NATIVE_STEP in changes, "native checks must run for changed Apple code and every main push not already checked"
    assert re.search(
        r"^    strategy:\n      fail-fast: false\n      matrix:\n"
        r"        suite: \$\{\{ fromJSON\(needs\.changes\.outputs\.rust_suites\) \}\}\n",
        rust_linux,
        re.MULTILINE,
    ), "Linux must run the selected test and lint jobs from the rust_suites output"
    validate_linux_ci(rust_linux)
    validate_native_ci(rust_macos)
    assert not re.search(r"^  rust-lint:", ci, re.MULTILINE), "macOS lint belongs in the single native job"
    for suite in CI_RUST_SUITES:
        assert f'"{suite}"' in CI_CHANGES_OUTPUTS["rust_suites"], suite
    for job in CI_BUILD_JOBS:
        assert scalar(job_block(ci, job), "needs") == "changes"
        assert scalar(job_block(ci, job), "if") == CI_JOB_CONDITIONS[job], (
            f"{job} must run when its change filters select it"
        )
    validate_frontend_jobs(ci)
    validate_site_check(job_block(ci, "site-check"))
    assert scalar(ci_pass, "needs") == f"[changes, policy, {', '.join(CI_BUILD_JOBS)}]"
    assert scalar(ci_pass, "if") == "always()"
    ci_pass_step = named_step_block(ci_pass, "Check CI result", 6)
    assert CI_REQUIRED_RESULTS in ci_pass_step, "only unselected jobs may be skipped"
    for job, condition in CI_SELECTED_EXPRESSIONS.items():
        selected = f'${{{{ {condition} }}}}' if condition else 'true'
        assert (
            f'          require_selected "{selected}" "${{{{ needs.{job}.result }}}}" {job}\n'
            in ci_pass_step
        ), f"ci-pass must check {job} against its selector"
    # The filter step and what it selects, pinned exactly (a glob that matches nothing, or an
    # output that is always false, would let a Rust-only PR skip both Rust jobs).
    assert "      - uses: dorny/paths-filter@v3\n        id: filter\n        with:\n" in changes
    # The filter step runs on every event: no `if:` (a `github.event_name == 'push'` would skip
    # it on a PR and leave every selector false), and no `continue-on-error`.
    filter_start = changes.index("      - uses: dorny/paths-filter@v3\n")
    filter_end = changes.find("\n      - ", filter_start + 1)
    filter_step = changes[filter_start : filter_end if filter_end >= 0 else len(changes)]
    assert (
        "          base: ${{ github.event_name == 'workflow_dispatch' && 'main' || '' }}\n"
        in filter_step
    ), "dispatched CI must filter the train against main"
    assert not re.search(r"^        (if|continue-on-error):", filter_step, re.MULTILINE), (
        "the paths-filter step must run unconditionally"
    )
    # And `changes` fails when the filter produced no answer: every output exactly true/false.
    assert CI_FILTER_RESULT_STEP in changes, "changes must require the change filter result"
    for name, expected in CI_FILTER_PATHS.items():
        found = re.search(
            rf"^            {re.escape(name)}:\n(?P<paths>(?:^              (?:- |#).*\n)+)",
            changes,
            re.MULTILINE,
        )
        assert found, f"missing {name} paths filter"
        listed = tuple(
            line.strip()[2:].strip().strip("'")
            for line in found.group("paths").splitlines()
            if line.strip().startswith("- ")
        )
        assert listed == expected, f"the {name} change filter is not the pinned list: {listed}"
    outputs = re.search(r"^    outputs:\n(?P<body>(?:^      .+\n)+)", changes, re.MULTILINE)
    assert outputs, "missing changes outputs"
    declared = dict(
        (line.split(":", 1)[0].strip(), line.split(":", 1)[1].strip())
        for line in outputs.group("body").splitlines()
    )
    assert declared == CI_CHANGES_OUTPUTS, f"the changes outputs are not the pinned expressions: {declared}"
    assert all("continue-on-error" not in job for job in (rust_macos, rust_linux)), "Rust failures must fail CI"
    assert "uses: dtolnay/rust-toolchain@1.96.0" in named_step_block(rust_linux, "Install Rust", 6)
    nextest_install = named_step_block(rust_linux, "Install cargo-nextest", 6)
    assert "uses: taiki-e/install-action@v2" in nextest_install
    assert re.search(r"tool: cargo-nextest@[0-9]+\.[0-9]+\.[0-9]+\n", nextest_install)
    ci_commands = "\n".join(line for line in ci.splitlines() if not line.lstrip().startswith("#"))
    assert "--config-file" not in ci_commands, "a nextest --config-file replaces the per-test timeout"


def validate_merge_train(workflow: str) -> None:
    triggers = re.search(r"^on:\n(?P<body>(?: +[^\n]+\n)+)", workflow, re.MULTILINE)
    assert triggers and re.findall(r"^  ([\w-]+):", triggers["body"], re.MULTILINE) == [
        "workflow_dispatch"
    ], "merge train must only run on manual dispatch"
    assert "\nconcurrency:\n  group: merge-train\n  cancel-in-progress: false\n" in workflow
    permissions = re.search(r"^permissions:\n(?P<body>(?:  [^\n]+\n)+)", workflow, re.MULTILINE)
    assert permissions and set(permissions["body"].splitlines()) == {
        "  contents: write",
        "  pull-requests: write",
        "  actions: write",
        "  checks: read",
    }, "merge train must use only the permission scopes needed to publish and verify"
    assert workflow.count("permissions:") == 1, "merge train permissions must be declared once"
    assert "secrets." not in workflow, "merge train must use only GITHUB_TOKEN"
    train = job_block(workflow, "train")
    assert scalar(train, "runs-on") == "ubuntu-latest"
    assert "          GH_TOKEN: ${{ github.token }}\n" in train
    assert "          PR_NUMBERS: ${{ inputs.prs }}\n" in train
    assert "        run: bash scripts/ci_merge_train.sh\n" in train


def _kill_budget(slow_timeout: object, where: str) -> int:
    """The seconds a `slow-timeout` setting lets a test run before nextest kills it."""
    assert isinstance(slow_timeout, dict), (
        f"{where}: slow-timeout must be a table with a period and a terminate-after,"
        f" not {slow_timeout!r} (a bare duration only warns and never kills the test)"
    )
    period = slow_timeout.get("period")
    match = re.fullmatch(r"(\d+)s", period) if isinstance(period, str) else None
    assert match and int(match.group(1)) > 0, f"{where}: period must be a positive \"Ns\""
    terminate_after = slow_timeout.get("terminate-after")
    assert (
        isinstance(terminate_after, int)
        and not isinstance(terminate_after, bool)
        and terminate_after > 0
    ), f"{where}: terminate-after must be a positive integer (a timeout without one never kills)"
    return int(match.group(1)) * terminate_after


def validate_nextest_config(config: str) -> None:
    """Every nextest run must kill a test that runs for ever (30 s x 4 = 120 s).

    The default profile needs a kill budget of at most 120 s, and every override (in any
    profile) that sets `slow-timeout` needs a real one too: a warning-only override
    would let a matching test run past the default.
    """
    import tomllib

    parsed = tomllib.loads(config)
    profiles = parsed.get("profile", {})
    default = profiles.get("default")
    assert default is not None, "nextest.toml needs a [profile.default] table"
    assert "slow-timeout" in default, "[profile.default] needs a slow-timeout"
    budget = _kill_budget(default["slow-timeout"], "[profile.default]")
    assert budget <= 120, (
        f"the default per-test kill budget is {budget} s; keep it at 120 s or less and"
        " give a slower test a named override"
    )
    for name, profile in profiles.items():
        for index, override in enumerate(profile.get("overrides", [])):
            if "slow-timeout" in override:
                _kill_budget(
                    override["slow-timeout"],
                    f"[[profile.{name}.overrides]] #{index + 1} ({override.get('filter', '?')})",
                )


def validate_release_build(workflow: str) -> int:
    assert "configure_ci_rust_library.py" not in workflow, "release builds must keep all library outputs"
    assert "push:\n    branches: [main]" in workflow
    assert "\n  workflow_dispatch:" in workflow
    assert "pull_request" not in workflow
    assert "self-hosted" not in workflow
    assert "contents: write" not in workflow
    assert "tests/test_release_version.py" in workflow
    assert (
        "group: release-build-${{ github.event_name }}-${{ github.ref }}-${{ github.sha }}"
        in workflow
    )
    assert scalar(job_block(workflow, "context"), "if") == RELEASE_BUILD_GUARD
    for job in ("typecheck", "release-macos"):
        assert scalar(job_block(workflow, job), "needs") == "context"

    # The native build and frontend verification share only `context`, so both
    # enter the queue concurrently instead of serializing behind typecheck.
    assert "needs: [typecheck]" not in workflow
    assert "macos-release-${{ needs.context.outputs.source-sha }}" in workflow
    assert "capture-helper-tcc-evidence-${{ needs.context.outputs.source-sha }}" in workflow
    assert (
        "--capture-helper-entitlements app/src-tauri/capture-helper.entitlements.plist"
        in workflow
    )
    assert (
        "--capture-agent-entitlements app/src-tauri/capture-agent.entitlements.plist"
        in workflow
    )
    assert "--capture-agent-info-plist app/src-tauri/capture-agent-info.plist" in workflow
    assert (
        "--capture-helper-info-plist app/src-tauri/sidecars/capture/Info.plist"
        in workflow
    )
    assert (
        "--capture-worker-info-plist app/src-tauri/sidecars/capture/WorkerInfo.plist"
        in workflow
    )
    assert (
        "--capture-worker-entitlements app/src-tauri/capture-worker.entitlements.plist"
        in workflow
    )
    assert (
        "--speech-helper-entitlements app/src-tauri/speech-helper.entitlements.plist"
        in workflow
    )
    speech_smoke = named_step_block(workflow, "Smoke test signed speech helper", 6)
    assert "scripts/smoke_test_speech_helper.py" in speech_smoke
    assert workflow.index("Finalize, notarize, and repackage") < workflow.index(
        "Smoke test signed speech helper"
    )
    worker_smoke = named_step_block(
        workflow, "Smoke test signed capture worker protocol", 6
    )
    assert "scripts/smoke_test_capture_worker.py" in worker_smoke
    assert '--worker "$CAPTURE_WORKER"' in worker_smoke
    assert workflow.index("Finalize, notarize, and repackage") < workflow.index(
        "Smoke test signed capture worker protocol"
    )
    assert workflow.index("Smoke test signed capture worker protocol") < workflow.index(
        "Smoke test signed application"
    )
    assert (
        "--capture-agent-launchd-plist "
        "app/src-tauri/macos/com.localdictation.capture-agent.plist"
        in workflow
    )
    assert '--capture-helper-sha256 "$CAPTURE_HELPER_SHA"' in workflow
    assert '--capture-agent-sha256 "$CAPTURE_AGENT_SHA"' in workflow
    assert '--capture-worker-sha256 "$CAPTURE_WORKER_SHA"' in workflow
    capture_evidence = named_step_block(
        workflow, "Record capture-helper signing and non-interactive probe evidence", 6
    )
    assert "scripts/capture_helper_evidence.py collect-signature" in capture_evidence
    assert "--kind capture-agent" in capture_evidence
    assert "--kind capture-worker" in capture_evidence
    assert "scripts/capture_helper_evidence.py validate-probe" in capture_evidence
    assert '--signed-bundle-artifact "macos-release-$SOURCE_SHA"' in capture_evidence
    assert "signature.json" in capture_evidence
    assert "codesign.txt" not in capture_evidence
    assert "designated-requirement.txt" not in capture_evidence
    assert "shared-key: macos-release-v2" in workflow
    assert "Print :CFBundleExecutable" in workflow
    assert '$(ls "$APP/Contents/MacOS/" | head -1)' not in workflow
    assert workflow.count("${{ needs.context.outputs.cache-write == 'true' }}") == 1
    release_macos = job_block(workflow, "release-macos")
    rust_cache_step = named_step_block(release_macos, "Restore release-profile Rust cache", 6)
    assert "add-rust-environment-hash-key: false" in rust_cache_step
    assert "python3 scripts/release_cache_key.py" in release_macos
    assert release_macos.index("python3 scripts/release_cache_key.py") < release_macos.index(
        rust_cache_step
    )
    partial_step = named_step_block(release_macos, "Restore partial release-profile Rust cache", 6)
    assert "uses: actions/cache/restore@v4" in partial_step
    assert "uses: actions/cache@" not in partial_step
    assert "if: steps.rust-cache.outputs.cache-hit != 'true'" in partial_step
    assert "${{ steps.release-deps.outputs.cargo_home }}/registry" in partial_step
    assert "${{ steps.release-deps.outputs.target_dir }}" in partial_step
    assert "~/.cargo/" not in partial_step
    validate_sherpa_refresh(
        release_macos, "- name: Build unsigned application"
    )
    assert "- name: Build capture helpers" not in release_macos
    validate_single_pass_native_build(
        release_macos, "Build unsigned application"
    )
    assert "brew install meson ninja pkg-config ccache" in release_macos
    assert partial_step.count(".ci-ccache") == 1
    assert rust_cache_step.count(".ci-ccache") == 1
    # Both cache restores must list the same literal paths in the same order
    # so @actions/cache derives one version hash.
    assert partial_step.index(".ci-sherpa-onnx/archive") < partial_step.index(".ci-ccache")
    prune = named_step_block(release_macos, "Prune release build cache", 6)
    assert "if: steps.rust-cache.outputs.cache-hit != 'true'" in prune
    assert (
        "python3 scripts/prune_release_build_cache.py --target-dir app/src-tauri/target"
        in prune
    )
    assert release_macos.index("- name: Upload immutable macOS artifacts") < release_macos.index(
        prune
    ) < release_macos.index("- name: Summarize macOS cache")
    assert release_macos.index(rust_cache_step) < release_macos.index(partial_step) < release_macos.index(
        "- name: Refresh sherpa-onnx native libraries"
    )

    cases = (
        ("push", "chore: bump version to 0.17.0", True),
        ("push", "feat: normal merge", False),
        ("pull_request", "chore: bump version to 0.17.0", False),
        ("workflow_dispatch", None, True),
    )
    for event_name, message, expected in cases:
        assert should_run_release_build(event_name, message) is expected
    return len(cases)


def validate_release_rehearsal(workflow: str) -> int:
    assert "name: Release Rehearsal" in workflow
    assert "\n  workflow_dispatch:" in workflow
    for forbidden_trigger in ("\n  push:", "\n  pull_request:", "\n  workflow_run:"):
        assert forbidden_trigger not in workflow
    assert "permissions:\n  contents: read" in workflow
    assert "tests/test_release_version.py" in workflow
    for forbidden in (
        "secrets.",
        "GITHUB_TOKEN",
        "contents: write",
        "actions: write",
        "id-token: write",
        "pull-requests: write",
        "gh release",
        "git tag",
        "tauri-action",
    ):
        assert forbidden not in workflow

    context = job_block(workflow, "context")
    assert "ref: main" in context
    assert 'if [ "$GITHUB_REF" != "refs/heads/main" ]' in workflow
    assert "source_sha must be an exact lowercase 40-character commit SHA" in workflow
    assert 'git fetch --no-tags --depth=1 origin "$SOURCE_SHA"' in workflow
    assert 'RESOLVED=$(git rev-parse "$SOURCE_SHA^{commit}")' in workflow
    assert 'echo "source_sha=$RESOLVED" >> "$GITHUB_OUTPUT"' in workflow
    assert 'echo "workflow_sha=$GITHUB_SHA" >> "$GITHUB_OUTPUT"' in workflow

    for job in ("typecheck", "rehearse-macos"):
        assert scalar(job_block(workflow, job), "needs") == "context"
    assert workflow.count("ref: ${{ needs.context.outputs.source-sha }}") == 2
    assert workflow.count("persist-credentials: false") == 3

    assert (
        "shared-key: macos-release-rehearsal-${{ needs.context.outputs.source-sha }}"
        in workflow
    )
    assert "macos-release-v1" not in workflow
    assert "macos-release-v2" not in workflow
    rehearse_macos = job_block(workflow, "rehearse-macos")
    validate_sherpa_refresh(rehearse_macos, "- name: Build unsigned macOS release proxy")
    assert "- name: Build capture helpers" not in rehearse_macos
    validate_single_pass_native_build(
        rehearse_macos, "Build unsigned macOS release proxy"
    )
    assert "brew install meson ninja pkg-config ccache" in rehearse_macos
    assert ".ci-ccache" in named_step_block(
        rehearse_macos, "Restore isolated macOS release cache", 6
    )
    rehearsal_prune = named_step_block(rehearse_macos, "Prune release build cache", 6)
    assert "if: steps.rust-cache.outputs.cache-hit != 'true'" in rehearsal_prune
    assert (
        "python3 scripts/prune_release_build_cache.py --target-dir app/src-tauri/target"
        in rehearsal_prune
    )
    assert rehearse_macos.index("- name: Record macOS timing and size metrics") < rehearse_macos.index(
        rehearsal_prune
    )
    assert workflow.count("--no-sign") == 1
    assert '"proxy": "unsigned-release-build"' in workflow
    assert '"workflow_sha": os.environ["WORKFLOW_SHA"]' in workflow
    assert '"source_sha": os.environ["SOURCE_SHA"]' in workflow
    assert '"build_seconds": int(os.environ["BUILD_SECONDS"])' in workflow
    assert workflow.count("uses: actions/upload-artifact@v4") == 1
    return 2


def validate_release_profile(cargo_toml: str) -> None:
    profile = cargo_toml.split("[profile.release]", 1)[1]
    profile = profile.split("\n[", 1)[0]
    assert re.search(r"^strip\s*=\s*false\s*$", profile, re.MULTILINE)


def validate_release_start(workflow: str) -> None:
    assert "name: Release Murmur" in workflow
    assert "\n  workflow_dispatch:" in workflow
    assert "options: [patch, minor]" in workflow
    assert "group: release-start" in workflow
    assert "cancel-in-progress: false" in workflow
    for marker in (
        '[ "$GITHUB_REF" != "refs/heads/main" ]',
        '[ -z "$RELEASE_TOKEN" ]',
        "token: ${{ secrets.RELEASE_TOKEN }}",
        "run: python3 scripts/release_start.py --bump \"$BUMP\" --expected-sha \"$GITHUB_SHA\"",
        "timeout-minutes: 5",
    ):
        assert marker in workflow
    assert "self-hosted" not in workflow


def validate_ota_canary(workflow: str) -> None:
    assert "\n  workflow_call:" in workflow
    assert "\n  workflow_dispatch:" in workflow
    assert "\n  pull_request:" in workflow
    assert scalar(job_block(workflow, "canary"), "runs-on") == "macos-latest"
    assert "contents: read" in workflow
    assert "secrets." not in workflow
    assert "contents: write" not in workflow
    assert "self-hosted" not in workflow
    assert "--remote --isolated" in workflow
    assert '--root "$RUNNER_TEMP/murmur-ota-canary"' in workflow
    assert "ref: ${{ inputs.source_sha || github.sha }}" in workflow
    assert "persist-credentials: false" in workflow
    assert "--dry-run" not in workflow
    assert "timeout-minutes: 20" in workflow


def validate_promotion_policy(workflow: str) -> int:
    assert "tags:\n      - 'v*'" in workflow
    assert "workflow_run:\n    workflows: [Release Build]\n    types: [completed]" in workflow
    assert "\n  workflow_dispatch:" in workflow
    assert "self-hosted" not in workflow
    canary = job_block(workflow, "ota-canary")
    assert "needs: [resolve, promote]" in canary
    assert "needs.resolve.outputs.publish == 'true'" in canary
    assert "needs.promote.result == 'success'" in canary
    assert "needs.resolve.outputs.already-published == 'true'" in canary
    assert "uses: ./.github/workflows/ota-canary.yml" in canary
    assert "source_sha: ${{ needs.resolve.outputs.source-sha }}" in canary
    assert "tag: ${{ needs.resolve.outputs.tag }}" in canary
    assert "actions/cache" not in workflow
    assert "swatinem/rust-cache" not in workflow
    assert scalar(job_block(workflow, "promote"), "needs") == "resolve"
    assert scalar(job_block(workflow, "promote"), "if") == (
        "needs.resolve.outputs.eligible == 'true' && "
        "needs.resolve.outputs.already-published != 'true'"
    )
    assert "github.event.workflow_run.head_sha || github.sha" in workflow
    for gate in (
        'WORKFLOW_RUN_NAME: ${{ github.event.workflow_run.name }}',
        'WORKFLOW_RUN_PATH: ${{ github.event.workflow_run.path }}',
        'WORKFLOW_RUN_BRANCH: ${{ github.event.workflow_run.head_branch }}',
        'WORKFLOW_RUN_EVENT: ${{ github.event.workflow_run.event }}',
        'WORKFLOW_RUN_CONCLUSION: ${{ github.event.workflow_run.conclusion }}',
        '[ "$WORKFLOW_RUN_NAME" != "Release Build" ]',
        '[ "$WORKFLOW_RUN_CONCLUSION" != "success" ]',
        '[ "$WORKFLOW_RUN_BRANCH" != "main" ]',
        '[ "$WORKFLOW_RUN_EVENT" != "push" ]',
        '[[ "$SUBJECT" != "chore: bump version"* ]]',
    ):
        assert gate in workflow
    assert "head_branch == \"main\"" in workflow
    assert ".head_sha == $sha" in workflow
    assert ".event == \"push\"" in workflow
    assert 'split("@")[0]) == ".github/workflows/release-build.yml"' in workflow
    assert "expired == false" in workflow
    assert "scripts/release_artifacts.py validate" in workflow
    assert 'for NAME in "macos-release-${SOURCE_SHA}"; do' in workflow
    assert "scripts/release_version.py check" in workflow
    assert '--git-ref "$SOURCE_SHA"' in workflow
    assert "--require-macos-capture-helper" in workflow
    assert "--require-macos-capture-agent" in workflow
    assert "--require-macos-capture-worker" in workflow
    assert "release versions or CHANGELOG differ" in workflow
    assert "already_published=true" in workflow
    assert "contains unexpected asset" in workflow
    assert 'gh release view "$TAG"' in workflow
    assert "--json body --jq .body > release-notes.md" in workflow
    assert "--release-notes release-notes.md" in workflow
    assert ".github/updater-policy.json" in workflow
    assert "updater policy must contain exactly one null or string min_version" in workflow
    assert '--min-version "$MIN_VERSION"' in workflow
    assert "published updater policy differs from the trusted source policy" in workflow
    assert workflow.index("scripts/release_artifacts.py validate") < workflow.index(
        "Create automatic release tag"
    )

    publish_steps = (
        "Create automatic release tag",
        "Create or reuse draft release",
        "Upload signed release assets",
        "Verify uploaded updater signatures",
        "Generate updater channel manifests from verified signatures",
        "Upload and verify updater manifests",
        "Verify release metadata matches updater manifest",
        "Publish release",
        "Promote highest published release to latest",
    )
    for name in publish_steps:
        block = named_step_block(workflow, name, 6)
        assert "if: needs.resolve.outputs.publish == 'true'" in block
    assert workflow.index("Verify release metadata matches updater manifest") < workflow.index(
        "Publish release"
    )
    # Concurrent version builds can finish out of order, so publication never
    # lets GitHub pick "latest"; the promotion step converges on the highest.
    publish = named_step_block(workflow, "Publish release", 6)
    assert "--draft=false --latest=false" in publish
    promote = named_step_block(workflow, "Promote highest published release to latest", 6)
    assert "scripts/release_artifacts.py highest-release" in promote
    assert "--exclude-drafts --exclude-pre-releases" in promote
    assert workflow.index("Publish release") < workflow.index(
        "Promote highest published release to latest"
    )
    metadata_check = named_step_block(
        workflow, "Verify release metadata matches updater manifest", 6
    )
    assert "scripts/release_artifacts.py verify-notes" in metadata_check
    assert "--json body --jq .body > draft-release-notes.md" in metadata_check
    assert "--manifest remote-manifests/latest-v2.json" in metadata_check
    assert "--release-notes draft-release-notes.md" in metadata_check
    assert "RELEASE_NOTES=$(" not in metadata_check
    assert ".notes == $notes" not in metadata_check
    rehearsal = named_step_block(
        workflow, "Report non-publishing promotion rehearsal", 6
    )
    assert "if: needs.resolve.outputs.publish != 'true'" in rehearsal
    trusted = dict(
        event_name="workflow_run",
        workflow_name="Release Build",
        workflow_path=".github/workflows/release-build.yml",
        conclusion="success",
        head_branch="main",
        source_event="push",
        head_commit_message="chore: bump version to 0.18.0",
    )
    auto_cases = (
        trusted,
        {**trusted, "source_event": "workflow_dispatch"},
        {**trusted, "head_branch": "feature"},
        {**trusted, "conclusion": "failure"},
        {**trusted, "head_commit_message": "fix: ordinary main commit"},
    )
    expected = (True, False, False, False, False)
    for case, result in zip(auto_cases, expected):
        assert should_auto_promote(**case) is result
    assert release_tag_for_versions(*(["0.18.0"] * 6)) == "v0.18.0"
    assert tag_action(None, "a" * 40) == "create"
    assert tag_action("a" * 40, "a" * 40) == "reuse"
    return len(publish_steps) + len(auto_cases)


DEV_SIGNING_MARKERS = ("MURMUR_DEV_SIGNING_IDENTITY", "build_dev_bundle")


def validate_cache_hygiene(workflow: str) -> None:
    assert "name: Cache Hygiene" in workflow
    assert "\n  schedule:" in workflow
    assert "\n  workflow_dispatch:" in workflow
    for forbidden in (
        "\n  pull_request:",
        "self-hosted",
        "secrets.",
        "contents: write",
        "pull-requests: write",
        "id-token: write",
    ):
        assert forbidden not in workflow, f"cache-hygiene must not contain {forbidden!r}"
    permissions = re.search(r"^permissions:\n(?P<body>(?:  [^\n]+\n)+)", workflow, re.MULTILINE)
    assert permissions and set(permissions["body"].splitlines()) == {
        "  contents: read",
        "  actions: write",
        "  pull-requests: read",
    }, "cache-hygiene must use only minimal cache-pruning permissions"
    prune = job_block(workflow, "prune")
    assert scalar(prune, "if") == "github.ref == 'refs/heads/main'"
    assert scalar(prune, "runs-on") == "ubuntu-latest"
    assert "ref: main" in prune
    assert "persist-credentials: false" in prune
    assert "python3 scripts/prune_github_caches.py" in prune


def validate_dev_signing_isolation(workflows: dict[str, str]) -> int:
    """Keep the opt-in dev signing identity out of CI and release paths."""
    for name, workflow in workflows.items():
        for marker in DEV_SIGNING_MARKERS:
            assert marker not in workflow, f"{name} must not use dev signing ({marker})"
    return len(workflows)


def main() -> None:
    ci = CI_WORKFLOW.read_text()
    release_build = RELEASE_BUILD_WORKFLOW.read_text()
    release_rehearsal = RELEASE_REHEARSAL_WORKFLOW.read_text()
    release = RELEASE_WORKFLOW.read_text()
    cargo_toml = CARGO_TOML.read_text()

    validate_ci(ci)
    validate_dependency_audit(DEPENDENCY_AUDIT_WORKFLOW.read_text())
    validate_pages(PAGES_WORKFLOW.read_text())
    validate_merge_train(MERGE_TRAIN_WORKFLOW.read_text())
    validate_frontend_cache(FRONTEND_CACHE_WORKFLOW.read_text(), FRONTEND_SETUP_ACTION.read_text())
    validate_cache_hygiene(CACHE_HYGIENE_WORKFLOW.read_text())
    validate_nextest_config(NEXTEST_CONFIG.read_text())
    release_build_cases = validate_release_build(release_build)
    rehearsal_jobs = validate_release_rehearsal(release_rehearsal)
    validate_release_profile(cargo_toml)
    validate_release_start(RELEASE_START_WORKFLOW.read_text())
    validate_ota_canary(OTA_CANARY_WORKFLOW.read_text())
    publication_steps = validate_promotion_policy(release)
    validate_dev_signing_isolation(
        {
            path.name: path.read_text()
            for path in sorted((ROOT / ".github/workflows").glob("*.yml"))
        }
    )

    print(
        "workflow policy validation passed "
        f"({release_build_cases} release-build cases; "
        f"{rehearsal_jobs} secretless rehearsal jobs; "
        f"{publication_steps} publication gates; trusted cache ownership intact)"
    )


if __name__ == "__main__":
    main()
