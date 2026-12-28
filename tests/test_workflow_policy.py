from pathlib import Path
import os
import tempfile
import unittest
from unittest.mock import patch

from scripts.validate_workflow_policy import (
    job_block,
    named_step_block,
    release_tag_for_versions,
    should_auto_promote,
    tag_action,
    validate_cache_hygiene,
    validate_ci,
    validate_dependency_audit,
    validate_dev_signing_isolation,
    validate_frontend_cache,
    validate_merge_train,
    validate_nextest_config,
    validate_pages,
    validate_promotion_policy,
    validate_release_build,
    validate_release_rehearsal,
    validate_release_profile,
    validate_release_start,
    validate_ota_canary,
)


ROOT = Path(__file__).resolve().parents[1]


def screenshot_policy_violations(app: Path) -> list[str]:
    for required in (app / "src", app / "visual-tests"):
        if not required.is_dir():
            raise FileNotFoundError(f"required app source directory missing: {required}")

    def raise_walk_error(error: OSError) -> None:
        raise error

    violations = []
    for directory, dirs, files in os.walk(app, onerror=raise_walk_error):
        # Installed and generated dependencies are not repository source.
        current = Path(directory)
        visual = app / "visual-tests"
        if current != visual and visual not in current.parents:
            dirs[:] = [d for d in dirs if d not in {
                "node_modules", "target", "dist", "test-results", "playwright-report", ".vite"
            }]
        if current == visual or visual in current.parents:
            violations.extend(str(current / d) for d in dirs if d.endswith("-snapshots"))
            violations.extend(str(current / f) for f in files if f.lower().endswith(".png"))
        for filename in files:
            path = current / filename
            if b"toHave" + b"Screenshot" in path.read_bytes():
                violations.append(str(path))
    return violations


class ScreenshotPolicyTests(unittest.TestCase):
    def test_repository_has_no_pixel_baselines(self):
        self.assertEqual(screenshot_policy_violations(ROOT / "app"), [])

    def test_guard_detects_assertions_directories_and_images(self):
        with tempfile.TemporaryDirectory() as temp:
            app = Path(temp)
            visual = app / "visual-tests"
            visual.mkdir()
            (app / "src").mkdir()
            (app / "test.ts").write_text("toHave" + "Screenshot")
            (visual / "example-snapshots").mkdir()
            (visual / "example.png").write_bytes(b"png")
            self.assertEqual(len(screenshot_policy_violations(app)), 3)

    def test_guard_rejects_missing_source_roots(self):
        with tempfile.TemporaryDirectory() as temp:
            app = Path(temp)
            with self.assertRaises(FileNotFoundError):
                screenshot_policy_violations(app)
            (app / "src").mkdir()
            with self.assertRaises(FileNotFoundError):
                screenshot_policy_violations(app)
            (app / "src").rmdir()
            (app / "visual-tests").mkdir()
            with self.assertRaises(FileNotFoundError):
                screenshot_policy_violations(app)

    def test_guard_propagates_traversal_errors(self):
        with tempfile.TemporaryDirectory() as temp:
            app = Path(temp)
            (app / "src").mkdir()
            (app / "visual-tests").mkdir()
            with patch("os.scandir", side_effect=PermissionError("unreadable")):
                with self.assertRaises(PermissionError):
                    screenshot_policy_violations(app)


class WorkflowPolicyMutationTests(unittest.TestCase):
    def test_release_button_requires_main_credential_and_exact_source(self):
        workflow = (ROOT / ".github/workflows/release-start.yml").read_text()
        validate_release_start(workflow)
        for marker in ('[ "$GITHUB_REF" != "refs/heads/main" ]',
                       '[ -z "$RELEASE_TOKEN" ]', '--expected-sha "$GITHUB_SHA"',
                       'token: ${{ secrets.RELEASE_TOKEN }}'):
            with self.subTest(marker=marker), self.assertRaises(AssertionError):
                validate_release_start(workflow.replace(marker, "", 1))

    def test_ota_job_cannot_use_personal_runner_or_skip_real_install(self):
        workflow = (ROOT / ".github/workflows/ota-canary.yml").read_text()
        validate_ota_canary(workflow)
        for old, new in (("macos-latest", "self-hosted"),
                         ("--remote --isolated", "--remote --dry-run"),
                         ("contents: read", "contents: write"),
                         ('--root "$RUNNER_TEMP/murmur-ota-canary"', "")):
            with self.subTest(old=old), self.assertRaises(AssertionError):
                validate_ota_canary(workflow.replace(old, new, 1))

    def test_publication_includes_ota_gate_and_already_published_recovery(self):
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        start = workflow.index("  ota-canary:\n")
        for marker in ("needs.resolve.outputs.publish == 'true'",
                       "needs.resolve.outputs.already-published == 'true'",
                       "source_sha: ${{ needs.resolve.outputs.source-sha }}"):
            mutated = workflow[:start] + workflow[start:].replace(marker, "", 1)
            with self.subTest(marker=marker), self.assertRaises(AssertionError):
                validate_promotion_policy(mutated)

    def test_test_library_configuration_precedes_rust_cache(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        configured = workflow.replace(
            "      - name: Configure test-only Rust library\n",
            "      - name: Unrelated\n",
            1,
        )
        self.assertNotEqual(workflow, configured)
        with self.assertRaises(AssertionError):
            validate_ci(configured)
        step = named_step_block(workflow, "Configure test-only Rust library", 6)
        late = workflow.replace(step, "", 1).replace(
            "      - name: Build capture isolation helpers\n",
            step + "      - name: Build capture isolation helpers\n",
            1,
        )
        self.assertNotEqual(workflow, late)
        with self.assertRaises(AssertionError):
            validate_ci(late)
        marker = "              - 'scripts/configure_ci_rust_library.py'\n"
        self.assertEqual(workflow.count(marker), 1)
        with self.assertRaises(AssertionError):
            validate_ci(workflow.replace(marker, '', 1))

    def test_release_build_rejects_test_library_override(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        mutated = workflow.replace(
            "    steps:\n",
            "    steps:\n      - run: python3 scripts/configure_ci_rust_library.py\n",
            1,
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_release_build(mutated)

    def test_release_build_concurrency_is_commit_scoped(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        group = "group: release-build-${{ github.event_name }}-${{ github.ref }}-${{ github.sha }}"
        self.assertIn(group, workflow)
        for replacement in (
            "group: release-build-${{ github.ref }}",
            "group: release-build-${{ github.sha }}",
        ):
            mutated = workflow.replace(group, replacement, 1)
            self.assertNotEqual(workflow, mutated)
            with self.assertRaises(AssertionError):
                validate_release_build(mutated)

    def test_release_build_rejects_pre_openssl_fix_cache(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        mutated = workflow.replace(
            "shared-key: macos-release-v2", "shared-key: macos-release-v1", 1
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_release_build(mutated)

    def test_publication_never_lets_an_older_release_become_latest(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        for old, new in (
            ("--draft=false --latest=false", "--draft=false"),
            ("Promote highest published release to latest", "Promote release"),
        ):
            mutated = workflow.replace(old, new, 1)
            self.assertNotEqual(workflow, mutated)
            with self.assertRaises(AssertionError):
                validate_promotion_policy(mutated)

    def test_ci_rust_filter_includes_root_rustfmt_config(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        without_rust_path = workflow.replace("              - 'rustfmt.toml'\n", "", 1)
        moved_to_github = without_rust_path.replace(
            "            github:\n",
            "            github:\n              - 'rustfmt.toml'\n",
            1,
        )
        for name, mutated in (
            ("removed", without_rust_path),
            ("moved to another filter", moved_to_github),
        ):
            with self.subTest(mutation=name):
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_ci_runs_reference_doc_drift_check(self) -> None:
        from scripts.run_policy import VALIDATORS, select_checks

        self.assertIn("validate_reference_docs", VALIDATORS)
        for path in ("docs/reference/commands.md", "app/src-tauri/src/lib.rs"):
            with self.subTest(path=path):
                validators, tests = select_checks([path])
                self.assertIn("validate_reference_docs", validators)
                self.assertIn("reference_docs", tests)

    def test_ci_runs_dev_signing_tests(self) -> None:
        from scripts.run_policy import select_checks

        self.assertTrue((ROOT / "tests/test_dev_signing.py").is_file())
        _, tests = select_checks(["app/src-tauri/tauri.conf.json"])
        self.assertIn("dev_signing", tests)

    def test_workflows_never_use_dev_signing(self) -> None:
        workflows = {
            path.name: path.read_text()
            for path in sorted((ROOT / ".github/workflows").glob("*.yml"))
        }
        self.assertIn("release-build.yml", workflows)
        self.assertEqual(validate_dev_signing_isolation(workflows), len(workflows))
        for marker in (
            "          MURMUR_DEV_SIGNING_IDENTITY: x\n",
            "          python3 scripts/build_dev_bundle.py\n",
        ):
            for name in ("release-build.yml", "release-rehearsal.yml", "release.yml", "ci.yml"):
                with self.subTest(workflow=name, marker=marker.strip()):
                    mutated = {**workflows, name: workflows[name] + marker}
                    with self.assertRaises(AssertionError):
                        validate_dev_signing_isolation(mutated)

    def test_ci_installs_and_caches_pinned_python_test_dependencies(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for marker in (
            'install --target "$RUNNER_TEMP/policy-python" -r requirements-test.txt',
            "hashFiles('requirements-test.txt')",
            "github.event_name == 'push' && github.ref == 'refs/heads/main'",
        ):
            with self.subTest(marker=marker):
                mutated = workflow.replace(marker, "", 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_ci_requires_the_policy_runner_to_succeed(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        command = "        run: python3 scripts/run_policy.py\n"
        for replacement in ("", command.rstrip() + " || true\n",
                            command + "        if: false\n",
                            command + "        continue-on-error: true\n"):
            with self.subTest(replacement=replacement):
                mutated = workflow.replace(command, replacement, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_ci_requires_policy_on_every_event(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("  policy:\n", "  policy:\n    if: github.event_name == 'pull_request'\n"),
            ('require_selected "true"', 'require_selected "false"'),
        ):
            with self.subTest(old=old):
                self.assertIn(old, workflow)
                with self.assertRaises(AssertionError):
                    validate_ci(workflow.replace(old, new, 1))

    def test_the_parallel_runner_is_a_pinned_test_dependency(self) -> None:
        pins = {
            line.split("==")[0]: line.split("==")[1]
            for line in (ROOT / "requirements-test.txt").read_text().split()
            if "==" in line
        }
        # pytest-xdist drives the parallel run; execnet is its one transport dependency.
        for name in ("pytest", "pytest-xdist", "execnet"):
            self.assertIn(name, pins)

    def test_every_python_test_file_is_collected_by_the_one_pytest_run(self) -> None:
        # The CI command is `pytest tests`: a test module outside tests/ or named off-pattern
        # would never run.
        self.assertEqual(
            sorted(p.name for p in ROOT.glob("tests/*.py") if not p.name.startswith("test_")),
            [],
        )
        self.assertEqual(
            sorted(str(p.relative_to(ROOT)) for p in ROOT.glob("scripts/test_*.py")), []
        )

    def test_ci_pins_and_enforces_clippy_and_rustfmt(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old in (
            "        uses: dtolnay/rust-toolchain@1.96.0\n",
            "          components: clippy, rustfmt\n",
            "        run: cargo fmt --all -- --check\n\n",
            "        run: cd app/src-tauri && cargo clippy --locked --workspace --all-targets -- -D warnings\n",
            "          -E 'kind(lib) | binary(c13_3_bug_replays)'\n",
            " --test c13_3_bug_replays)",
            "          tool: cargo-nextest@0.9.150\n",
        ):
            with self.subTest(policy=old.strip()):
                mutated = workflow.replace(old, "", 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_every_nextest_run_has_a_per_test_kill_budget(self) -> None:
        config = (ROOT / "app/src-tauri/.config/nextest.toml").read_text()
        validate_nextest_config(config)
        for old, new in (
            # No default timeout at all.
            ('slow-timeout = { period = "30s", terminate-after = 4 }\n', ""),
            # A timeout that only warns (no terminate-after).
            ('slow-timeout = { period = "30s", terminate-after = 4 }', 'slow-timeout = { period = "30s" }'),
            # A budget over 120 s.
            ("terminate-after = 4", "terminate-after = 5"),
            # The profile renamed away from the one nextest runs by default.
            ("[profile.default]", "[profile.ci]"),
            # An override that only warns.
            ('slow-timeout = { period = "20s", terminate-after = 3 }', 'slow-timeout = { period = "20s" }'),
            # An override that is a bare duration: it never kills (Sol round 3).
            ('slow-timeout = { period = "20s", terminate-after = 3 }', 'slow-timeout = "1s"'),
            ('slow-timeout = { period = "60s", terminate-after = 4 }', 'slow-timeout = "1s"'),
            # A zero or non-integer kill count.
            ("terminate-after = 3", "terminate-after = 0"),
            ('terminate-after = 3', 'terminate-after = "3"'),
        ):
            with self.subTest(rewrite=new):
                mutated = config.replace(old, new, 1)
                self.assertNotEqual(config, mutated)
                with self.assertRaises(AssertionError):
                    validate_nextest_config(mutated)

    def test_an_extra_warning_only_override_is_rejected(self) -> None:
        config = (ROOT / "app/src-tauri/.config/nextest.toml").read_text()
        extra = '\n[[profile.default.overrides]]\nfilter = \'test(/golden_tests::golden_/)\'\nslow-timeout = "1s"\n'
        with self.assertRaises(AssertionError):
            validate_nextest_config(config + extra)
        # An override that only sets other things is fine.
        validate_nextest_config(
            config + "\n[[profile.default.overrides]]\nfilter = 'test(/x/)'\nretries = 1\n"
        )

    def test_a_nextest_config_file_argument_cannot_replace_the_timeout(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        old = "          -E 'kind(lib) & test(/golden_tests::golden_/)'\n"
        mutated = workflow.replace(
            old, "          --config-file ../../.github/other.toml\n" + old, 1
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_ci(mutated)

    def test_ci_clippy_and_tests_cannot_drop_workspace(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            (
                "cargo clippy --locked --workspace --all-targets",
                "cargo clippy --locked --all-targets",
            ),
            (
                "targets=(--workspace --exclude murmur-capture-helper",
                "targets=(--exclude murmur-capture-helper",
            ),
        ):
            with self.subTest(rewrite=f"{old} -> {new}"):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_macos_prepares_network_dependencies_only_on_a_cache_miss(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        prefix, native_and_rest = workflow.split("  rust-macos:\n", 1)
        native, rest = native_and_rest.split("  rust-linux:\n", 1)
        for original, replacement in (
            ("add-rust-environment-hash-key: false", "add-rust-environment-hash-key: true"),
            ("save-if: ${{ github.ref == 'refs/heads/main' }}", 'save-if: "true"'),
            ("steps.rust-cache.outputs.cache-hit != 'true'", "always()"),
            ('> "$index/config.json"', '> "$index/index-config.json"'),
            ("CARGO_NET_OFFLINE=true", "CARGO_NET_OFFLINE=false"),
            ("GIT_ALLOW_PROTOCOL=file", "GIT_ALLOW_PROTOCOL=https"),
            ("SHERPA_ONNX_LIB_DIR", "SHERPA_ONNX_ARCHIVE_DIR"),
        ):
            with self.subTest(original=original), self.assertRaises(AssertionError):
                self.assertIn(original, native)
                validate_ci(prefix + "  rust-macos:\n" + native.replace(original, replacement, 1) + "  rust-linux:\n" + rest)

    def test_ci_builds_and_tests_the_feature_suite(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        validate_ci(workflow)
        for old, new in (
            ('targets=(--lib --features "$SUITE")', "targets=(--lib)"),
            ("      - name: Build test binaries", "      - name: Unrelated build"),
            ("--binaries-metadata target/ci-test-binaries.json", "--binaries-metadata target/ci-other-binaries.json"),
            ("        suite: ${{ fromJSON(needs.changes.outputs.rust_suites) }}", "        suite: [default]"),
            ("      fail-fast: false\n      matrix:\n        suite:", "      matrix:\n        suite:"),
        ):
            self.assertIn(old, workflow)
            with self.subTest(rewrite=old), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_the_macos_lint_and_goldens_cannot_be_weakened_into_passing(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        lint = "        run: cd app/src-tauri && cargo clippy --locked --workspace --all-targets -- -D warnings\n"
        goldens = "          -E 'kind(lib) & test(/golden_tests::golden_/)'"
        for old, new in (
            (lint, "        continue-on-error: true\n" + lint),
            (lint, "        # " + lint.strip() + "\n"),
            (lint, lint.rstrip() + " || true\n"),
            (lint, lint.replace("cargo clippy", "true; cargo clippy").replace("-D warnings", "-D warnings; true")),
            (goldens, goldens + " || true"),
            ("        timeout-minutes: 5\n        env:\n          MURMUR_GOLDEN_REPEAT", "        timeout-minutes: 5\n        shell: bash {0} || true\n        env:\n          MURMUR_GOLDEN_REPEAT"),
            ('          MURMUR_GOLDEN_REPEAT: "100"', '          MURMUR_GOLDEN_REPEAT: "1"'),
            ("  rust-macos:\n    needs: changes", "  rust-macos:\n    continue-on-error: true\n    needs: changes"),
        ):
            self.assertIn(old, workflow)
            with self.subTest(rewrite=old), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_a_commented_out_run_line_is_a_missing_step_field(self) -> None:
        from scripts.validate_workflow_policy import step_fields

        block = "      - name: x\n        # run: cargo clippy\n        timeout-minutes: 5\n"
        self.assertEqual(step_fields(block, 6), {"timeout-minutes": "5"})

    def test_the_goldens_skip_on_a_verified_push(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        old = (
            "      - name: Run golden dictation scenarios 100 times\n"
            "        if: needs.changes.outputs.cache_only != 'true' && matrix.suite == 'default'\n"
        )
        self.assertIn(old, workflow)
        for guard in ("always()", "matrix.suite == 'default'"):
            new = old.replace("needs.changes.outputs.cache_only != 'true' && matrix.suite == 'default'", guard)
            with self.subTest(guard=guard), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_dependency_audits_are_present_and_advisory(self) -> None:
        workflow = (ROOT / ".github/workflows/dependency-audit.yml").read_text()
        validate_dependency_audit(workflow)
        for old in (
            "          cargo audit\n",
            "          npm audit --audit-level=high\n",
            "        continue-on-error: true\n",
        ):
            with self.subTest(policy=old.strip()):
                mutated = workflow.replace(old, "", 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_dependency_audit(mutated)

    def test_dependency_audit_requires_lockfile_filters_and_weekly_schedule(self) -> None:
        workflow = (ROOT / ".github/workflows/dependency-audit.yml").read_text()
        for line in (
            "      - '**/Cargo.lock'\n",
            "      - '**/package-lock.json'\n",
            "      - '**/.cargo/audit.toml'\n",
            "    - cron: '23 9 * * 1'\n",
        ):
            with self.subTest(line=line):
                self.assertIn(line, workflow)
                with self.assertRaises(AssertionError):
                    validate_dependency_audit(workflow.replace(line, "", 1))

    def test_ci_step_policy_is_independent_of_job_order(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        policy = "  policy:\n" + job_block(workflow, "policy")
        reordered = workflow.replace(policy, "", 1).replace(
            "  changes:\n", policy + "  changes:\n", 1
        )
        validate_ci(reordered)

    def test_ci_runs_capture_worker_unit_tests(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("      - name: Run native Rust tests", "      - name: Unrelated"),
            ("-p ui -p murmur-capture-helper", "-p ui"),
            ("--test topology_watch", ""),
            ("--profile ci-macos-native", "--profile default"),
            ("--run-ignored only -E 'binary(=topology_watch)'", "--run-ignored only"),
        ):
            self.assertIn(old, workflow)
            with self.subTest(policy=old), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_ci_pass_requires_ui_tests_result(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        # Every mention goes: the success-required block names it too.
        mutated = "".join(
            line for line in workflow.splitlines(keepends=True) if "needs.ui-tests.result" not in line
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_ci(mutated)

    def test_ci_pass_requires_every_parallel_job(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for job in ("policy", "unit-tests", "ui-tests", "ui-compat", "rust-macos", "rust-linux", "site-check"):
            with self.subTest(job=job):
                result = f"needs.{job}.result"
                mutated = "".join(
                    line for line in workflow.splitlines(keepends=True) if result not in line
                )
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)
                needs = "needs: [changes, policy, unit-tests, ui-tests, ui-compat, rust-macos, rust-linux, site-check]"
                dropped = workflow.replace(needs, needs.replace(f", {job}", ""), 1)
                self.assertNotEqual(workflow, dropped)
                with self.assertRaises(AssertionError):
                    validate_ci(dropped)

    def test_landing_page_check_runs_the_suite_without_rewriting_screenshots(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("        run: node site/tools/check-landing.mjs --no-shots\n", "        run: node site/tools/check-landing.mjs\n"),
            ("        run: node site/tools/check-landing.mjs --no-shots\n", "        run: node site/tools/check-landing.mjs --no-shots || true\n"),
            ("        with:\n          chromium: 'true'\n\n      - name: Check the landing page", "        with:\n          chromium: 'false'\n\n      - name: Check the landing page"),
            ("      - name: Set up frontend and Chromium\n        uses: ./.github/actions/setup-frontend\n        timeout-minutes: 4\n        with:\n          chromium: 'true'\n\n      - name: Check the landing page", "      - name: Set up frontend and Chromium\n        uses: ./.github/actions/setup-frontend\n        timeout-minutes: 4\n        with:\n          chromium: 'true'\n        if: runner.os == 'macOS'\n\n      - name: Check the landing page"),
            ("            site:\n              - 'site/**'\n", "            site:\n              - 'sites/**'\n"),
            ("              - '.github/actions/setup-frontend/**'\n", ""),
            ("      site: ${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.site == 'true' }}\n", "      site: false\n"),
            ('"$GITHUB_CHANGED" "$SITE" "$NATIVE"', '"$GITHUB_CHANGED" "$NATIVE"'),
        ):
            with self.subTest(old=old.strip()[:50], new=new.strip()[:40]):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_pages_deploys_only_site_from_main_with_least_privilege(self) -> None:
        workflow = (ROOT / ".github/workflows/pages.yml").read_text()
        validate_pages(workflow)
        for old, new in (
            ("    branches: [main]\n", "    branches: [main, dev]\n"),
            ("  pages: write\n", "  pages: write\n  contents: write\n"),
            ("  cancel-in-progress: false\n", "  cancel-in-progress: true\n"),
            ("    if: github.ref == 'refs/heads/main'\n", ""),
            ("      enabled: ${{ steps.pages_status.outputs.enabled }}\n", "      enabled: ${{ steps.missing.outputs.enabled }}\n"),
            ("          GH_TOKEN: ${{ github.token }}\n", "          GH_TOKEN: ''\n"),
            ("    if: github.ref == 'refs/heads/main' && needs.preflight.outputs.enabled == 'true'\n", "    if: needs.preflight.outputs.enabled == 'true'\n"),
            ("    environment:\n      name: github-pages\n      url: ${{ steps.deployment.outputs.page_url }}\n", ""),
            ("          path: ${{ runner.temp }}/site-dist\n", "          path: site\n"),
            ("      - name: Stage public site files\n        run: |\n", "      - name: Stage public site files\n        run: >\n"),
            ('          test ! -e "$out/tools"\n', '          # test ! -e "$out/tools"\n'),
            ("      - name: Configure Pages\n        uses: actions/configure-pages@v5\n\n", ""),
            ("      - name: Deploy to GitHub Pages\n        id: deployment\n", "      - name: Deploy to GitHub Pages\n        if: false\n        id: deployment\n"),
        ):
            with self.subTest(old=old.strip()[:50]):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_pages(mutated)

    def test_frontend_checks_keep_all_shards_and_browsers(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("shard: [1, 2", "shard: [1, 1"),
            ("${{ strategy.job-total }}", "3"),
            ("--project=webkit", "--project=chromium"),
            ("if: matrix.shard == 3", "if: false"),
        ):
            with self.subTest(old=old):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_only_main_warms_frontend_caches(self) -> None:
        workflow = (ROOT / ".github/workflows/frontend-cache.yml").read_text()
        action = (ROOT / ".github/actions/setup-frontend/action.yml").read_text()
        validate_frontend_cache(workflow, action)
        with self.assertRaises(AssertionError):
            validate_frontend_cache(workflow.replace("on:\n", "on:\n  pull_request:\n", 1), action)
        for old, new in (
            ("github.ref == 'refs/heads/main' && ", ""),
            ("uses: actions/cache/restore@v4", "uses: actions/cache@v4"),
        ):
            with self.subTest(old=old), self.assertRaises(AssertionError):
                validate_frontend_cache(workflow, action.replace(old, new, 1))

    def test_build_jobs_run_under_the_filters_that_select_them(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for condition in (
            "needs.changes.outputs.native == 'true'",
            "needs.changes.outputs.linux == 'true'",
            "needs.changes.outputs.site == 'true'",
            "needs.changes.outputs.frontend == 'true' || needs.changes.outputs.github == 'true'",
        ):
            old = f"    if: {condition}\n"
            self.assertIn(old, workflow)
            for replacement in ("    if: always()\n", "", "    if: needs.changes.outputs.github == 'true'\n"):
                with self.subTest(job=condition, replacement=replacement), self.assertRaises(AssertionError):
                    validate_ci(workflow.replace(old, replacement, 1))

    def test_a_rust_change_cannot_bypass_the_rust_jobs_through_the_filters(self) -> None:
        # Sol round 3, finding 2: a misspelt glob, or an output forced to false, leaves a
        # Rust-only PR with all Rust jobs skipped, and `ci-pass` accepts that.
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("              - 'app/src-tauri/**'\n", "              - 'app/src-taurii/**'\n"),
            ("              - 'app/src-tauri/**'\n", ""),
            ("              - '.github/**'\n", "              - '.githubb/**'\n"),
            ("              - 'app/src/**'\n", "              - 'app/sr/**'\n"),
            ("      linux: ${{ github.event_name == 'push' || steps.filter.outputs.rust == 'true' || steps.filter.outputs.github == 'true' }}", "      linux: false"),
            ("      native: ${{ steps.native.outputs.native }}", "      native: false"),
            ("      github: ${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.github == 'true' }}", "      github: false"),
            ("      frontend: ${{ steps.mode.outputs.cache_only != 'true' && steps.filter.outputs.frontend == 'true' }}", "      frontend: false"),
            ("        id: filter\n", "        id: filtered\n"),
        ):
            with self.subTest(old=old.strip()[:50], new=new.strip()[:40]):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_linux_covers_each_shared_rust_suite(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        prefix, linux_and_rest = workflow.split("  rust-linux:\n", 1)
        for original, replacement in (
            (" --test c13_3_bug_replays)", ")"),
            ('targets=(--lib --features "$SUITE")', "targets=(--lib)"),
            (" -E 'test(/dictation_admission::/) | test(/corpus::/)'", " -E 'test(/corpus::/)'"),
            ('MURMUR_GOLDEN_REPEAT: "100"', 'MURMUR_GOLDEN_REPEAT: "1"'),
            ("add-rust-environment-hash-key: false", "add-rust-environment-hash-key: true"),
            ("steps.native-deps.outputs.rust", "'stale-toolchain'"),
        ):
            with self.subTest(original=original):
                self.assertIn(original, linux_and_rest)
                mutated = prefix + "  rust-linux:\n" + linux_and_rest.replace(original, replacement, 1)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_linux_lint_runs_on_prs_and_seeds_the_main_cache(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ('"internal-benchmark","lint"', '"internal-benchmark"'),
            ("        if: matrix.suite == 'lint'\n", "        if: matrix.suite == 'default'\n"),
            ("          matrix.suite == 'lint' ||\n", "          matrix.suite == 'internal-benchmark' ||\n"),
            ("          (github.ref == 'refs/heads/main' && matrix.suite == 'default' &&\n", "          (false &&\n"),
            ("        id: rust-cache\n", "        id: renamed-cache\n"),
            ("-v3-${{ steps.native-deps.outputs.cache }}", "-v2-${{ steps.native-deps.outputs.cache }}"),
            ('      SOURCE_DATE_EPOCH: "0"\n', ""),
        ):
            with self.subTest(mutation=old):
                self.assertIn(old, workflow)
                with self.assertRaises(AssertionError):
                    validate_ci(workflow.replace(old, new, 1))

    def test_the_filter_step_cannot_be_skipped_and_its_result_is_required(self) -> None:
        # Sol round 4, finding 2: `if: github.event_name == 'push'` on the paths-filter step
        # skips it on a PR and leaves the Rust and GitHub selectors false.
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        step = "      - uses: dorny/paths-filter@v3\n        id: filter\n        with:\n"
        self.assertEqual(workflow.count(step), 1)
        for replacement in (
            "      - uses: dorny/paths-filter@v3\n        id: filter\n        if: github.event_name == 'push'\n        with:\n",
            "      - uses: dorny/paths-filter@v3\n        id: filter\n        if: always()\n        with:\n",
            "      - uses: dorny/paths-filter@v3\n        id: filter\n        continue-on-error: true\n        with:\n",
        ):
            with self.subTest(replacement=replacement.splitlines()[2].strip()):
                mutated = workflow.replace(step, replacement, 1)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)
        start = workflow.index("      - name: Require the change filter result\n")
        end = workflow.index("  policy:\n")
        for mutated in (
            workflow[:start] + workflow[end:],
            workflow.replace(
                "      - name: Require the change filter result\n",
                "      - name: Require the change filter result\n        if: github.event_name == 'push'\n",
                1,
            ),
            workflow.replace('[ "$value" != "true" ] && [ "$value" != "false" ]', '[ "$value" = "maybe" ]', 1),
            workflow.replace("              exit 1\n            fi\n          done\n\n  policy:", "              exit 0\n            fi\n          done\n\n  policy:", 1),
            workflow.replace("RUST: ${{ steps.filter.outputs.rust }}", "RUST: true", 1),
        ):
            self.assertNotEqual(workflow, mutated)
            with self.assertRaises(AssertionError):
                validate_ci(mutated)

    def test_the_filter_result_step_fails_on_a_missing_or_malformed_answer(self) -> None:
        import subprocess

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        start = workflow.index("      - name: Require the change filter result\n")
        block = workflow[start : workflow.index("  policy:\n")]
        script = block.split("        run: |\n", 1)[1]
        script = "\n".join(line[10:] for line in script.splitlines())
        base = {"FRONTEND": "false", "RUST": "true", "GITHUB_CHANGED": "false", "SITE": "false", "NATIVE": "false", "CACHE_ONLY": "false", "PATH": "/usr/bin:/bin"}
        ok = subprocess.run(["bash", "-c", script], env=base, capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        for key in ("FRONTEND", "RUST", "GITHUB_CHANGED", "SITE", "NATIVE", "CACHE_ONLY"):
            for bad in ("", "True", "yes"):
                with self.subTest(key=key, value=bad):
                    result = subprocess.run(["bash", "-c", script], env={**base, key: bad}, capture_output=True, text=True)
                    self.assertEqual(result.returncode, 1)
                    self.assertIn("no answer", result.stdout)

    def test_ci_pass_requires_success_from_a_job_its_filters_selected(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ('[ "$selected" = "false" ] && [ "$result" = "skipped" ]', '[ "$result" = "skipped" ]'),
            ('echo "$job did not succeed: $result"\n            exit 1', 'echo "skipped"'),
            ('require_selected "${{ needs.changes.outputs.native }}"', 'require_selected "false"'),
            ('require_selected "${{ needs.changes.outputs.linux }}"', 'require_selected "false"'),
        ):
            self.assertIn(old, workflow)
            with self.subTest(policy=old), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_ci_changes_job_stays_filter_only(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        mutated = workflow.replace(
            "  policy:\n",
            "      - name: Slow validation\n"
            "        run: python3 scripts/validate_workflow_policy.py\n\n"
            "  policy:\n",
            1,
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_ci(mutated)

    def test_dispatched_ci_must_compare_the_train_against_main(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for line in (
            "  workflow_dispatch:\n",
            "          base: ${{ github.event_name == 'workflow_dispatch' && 'main' || '' }}\n",
        ):
            with self.subTest(line=line):
                self.assertIn(line, workflow)
                with self.assertRaises(AssertionError):
                    validate_ci(workflow.replace(line, "", 1))

    def test_merge_train_requires_manual_dispatch_serial_runs_and_builtin_token(self) -> None:
        workflow = (ROOT / ".github/workflows/merge-train.yml").read_text()
        validate_merge_train(workflow)
        for old, new in (
            ("  workflow_dispatch:\n", "  pull_request:\n  workflow_dispatch:\n"),
            ("  cancel-in-progress: false", "  cancel-in-progress: true"),
            ("  checks: read", "  checks: write"),
            ("${{ github.token }}", "${{ secrets.MERGE_TRAIN_TOKEN }}"),
        ):
            with self.subTest(old=old):
                self.assertIn(old, workflow)
                with self.assertRaises(AssertionError):
                    validate_merge_train(workflow.replace(old, new, 1))

    def test_verified_push_skips_tests_but_not_ci_pass(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for old, new in (
            ("        if: github.event_name == 'push'\n", ""),
            ("        run: bash scripts/ci_verified_tree.sh\n", "        run: true\n"),
            ("      verified: ${{ steps.verified.outputs.verified == 'true' }}\n", ""),
            (
                "      - name: Run tests\n"
                "        if: needs.changes.outputs.cache_only != 'true' && matrix.suite == 'default'\n",
                "      - name: Run tests\n",
            ),
            (
                "      - name: Build and run deterministic dictation evaluation\n"
                "        if: needs.changes.outputs.cache_only != 'true' && matrix.suite == 'internal-benchmark'\n",
                "      - name: Build and run deterministic dictation evaluation\n",
            ),
        ):
            with self.subTest(policy=old.strip()):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_ci(mutated)

    def test_rust_caches_are_saved_only_from_main(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        lines = (
            "          save-if: ${{ github.ref == 'refs/heads/main' }}\n",
            "          save-if: ${{ github.ref == 'refs/heads/main' && matrix.suite == 'default' }}\n",
        )
        for line in lines:
            self.assertEqual(workflow.count(line), 1)
            with self.subTest(cache=line.strip()), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(line, '', 1))

    def test_only_the_default_suite_saves_the_shared_rust_cache(self) -> None:
        # The suites share one cache key and only the default suite builds the whole
        # dependency graph: a cache saved by the first suite to finish would be incomplete.
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        saves_for_every_suite = (
            "          save-if: ${{ github.ref == 'refs/heads/main' && matrix.suite == 'default' }}\n"
        )
        mutated = workflow.replace(
            saves_for_every_suite,
            "          save-if: ${{ github.ref == 'refs/heads/main' }}\n",
            1,
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_ci(mutated)

    def test_cargo_audit_installs_pinned_prebuilt(self) -> None:
        workflow = (ROOT / ".github/workflows/dependency-audit.yml").read_text()
        mutated = workflow.replace(
            "          tool: cargo-audit@0.22.2\n", "          tool: cargo-audit\n", 1
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_dependency_audit(mutated)

    def test_the_evaluation_example_is_built_before_it_runs_and_not_with_the_tests(self) -> None:

        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        step = (
            "      - name: Build and run deterministic dictation evaluation\n"
            "        if: needs.changes.outputs.cache_only != 'true' && matrix.suite == 'internal-benchmark'\n"
        )
        for old, new in (
            ("          cargo build --locked --example murmur-eval\n", ""),
            (step, step.replace("internal-benchmark", "default")),
            (" --test c13_3_bug_replays)", " --test c13_3_bug_replays --example murmur-eval)"),
        ):
            self.assertIn(old, workflow)
            with self.subTest(policy=old), self.assertRaises(AssertionError):
                validate_ci(workflow.replace(old, new, 1))

    def test_macos_compile_check_builds_capture_worker(self) -> None:
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        mutated = workflow.replace(
            "          cargo build --locked -p murmur-capture-helper -p murmur-speech-helper --bins\n",
            "          cargo build --locked -p murmur-capture-helper -p murmur-speech-helper\n",
            1,
        )
        self.assertNotEqual(workflow, mutated)
        with self.assertRaises(AssertionError):
            validate_ci(mutated)

    def test_release_build_keeps_the_single_pass_native_build_and_ccache(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        for old, new in (
            ('          MURMUR_DEFER_EXTERNAL_BIN_STAGE: "1"\n', ""),
            ("--release --stage-only", "--release"),
            ("-- --locked -p ui -p murmur-capture-helper", "-- --locked -p ui"),
            ("-p murmur-speech-helper\n          if command -v", "-p murmur-speech-helper --bins\n          if command -v"),
            (" -p murmur-speech-helper\n", "\n"),
            ("          python3 scripts/smoke_test_speech_helper.py", "          true"),
            ("          export MURMUR_APP_VERSION\n", ""),
            ('          CFLAGS: "-g0"\n', ""),
            ("          PKG_CONFIG_LIBDIR: /var/empty\n", ""),
            ("          CCACHE_MAXSIZE: 150M\n", ""),
            ("brew install meson ninja pkg-config ccache", "brew install meson ninja pkg-config"),
            ("            .ci-ccache\n          save-if", "          save-if"),
            ("            .ci-ccache\n          key:", "          key:"),
            ("      - name: Prune release build cache\n", "      - name: Unrelated\n"),
            (
                "      - name: Prune release build cache\n        if: steps.rust-cache.outputs.cache-hit != 'true'\n",
                "      - name: Prune release build cache\n",
            ),
        ):
            self.assertIn(old, workflow)
            with self.subTest(policy=old), self.assertRaises(AssertionError):
                validate_release_build(workflow.replace(old, new, 1))

    def test_release_rehearsal_keeps_the_single_pass_native_build_and_ccache(self) -> None:
        workflow = (ROOT / ".github/workflows/release-rehearsal.yml").read_text()
        for old, new in (
            ('          MURMUR_DEFER_EXTERNAL_BIN_STAGE: "1"\n', ""),
            ("--release --stage-only", "--release"),
            ("CARGO_ARGS=(-- --locked -p ui -p murmur-capture-helper)", "CARGO_ARGS=(-- --locked -p ui)"),
            ('          CXXFLAGS: "-g0"\n', ""),
            ("          cache-directories: |\n            .ci-ccache\n", ""),
            ("      - name: Prune release build cache\n", "      - name: Unrelated\n"),
        ):
            self.assertIn(old, workflow)
            with self.subTest(policy=old), self.assertRaises(AssertionError):
                validate_release_rehearsal(workflow.replace(old, new, 1))

    def test_automatic_promotion_requires_workflow_run_trigger(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        mutated = workflow.replace(
            "  workflow_run:\n    workflows: [Release Build]\n    types: [completed]\n",
            "",
            1,
        )
        with self.assertRaises(AssertionError):
            validate_promotion_policy(mutated)

    def test_automatic_promotion_requires_trusted_main_push_gates(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        for old, new in (
            ('[ "$WORKFLOW_RUN_CONCLUSION" != "success" ]', "false"),
            ('[ "$WORKFLOW_RUN_BRANCH" != "main" ]', "false"),
            ('[ "$WORKFLOW_RUN_EVENT" != "push" ]', "false"),
            ('[[ "$SUBJECT" != "chore: bump version"* ]]', "false"),
        ):
            with self.subTest(gate=old):
                with self.assertRaises(AssertionError):
                    validate_promotion_policy(workflow.replace(old, new, 1))

    def test_automatic_promotion_decision_rejects_negative_cases(self) -> None:
        base = dict(
            event_name="workflow_run",
            workflow_name="Release Build",
            workflow_path=".github/workflows/release-build.yml",
            conclusion="success",
            head_branch="main",
            source_event="push",
            head_commit_message="chore: bump version to 0.18.0",
        )
        self.assertTrue(should_auto_promote(**base))
        for key, value in (
            ("event_name", "workflow_dispatch"),
            ("workflow_name", "CI"),
            ("workflow_path", ".github/workflows/other.yml"),
            ("conclusion", "failure"),
            ("head_branch", "feature"),
            ("source_event", "workflow_dispatch"),
            ("head_commit_message", "fix: ordinary main commit"),
        ):
            case = {**base, key: value}
            with self.subTest(key=key):
                self.assertFalse(should_auto_promote(**case))

    def test_release_versions_must_match(self) -> None:
        self.assertEqual(
            release_tag_for_versions(*(["0.18.0"] * 6)), "v0.18.0"
        )
        for versions in (
            ("0.18",) * 6,
            ("0.18.0", "0.17.1", "0.18.0", "0.18.0", "0.18.0", "0.18.0"),
            ("0.18.0", "0.18.0", "0.18.0", "0.17.1", "0.18.0", "0.18.0"),
            ("0.18.0", "0.18.0", "0.18.0", "0.18.0", "0.17.1", "0.18.0"),
            ("0.18.0", "0.18.0", "0.18.0", "0.18.0", "0.18.0", "0.17.1"),
        ):
            with self.subTest(versions=versions):
                with self.assertRaises(AssertionError):
                    release_tag_for_versions(*versions)

    def test_promotion_requires_release_version_and_changelog_gate(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        for marker in (
            "scripts/release_version.py check",
            '--git-ref "$SOURCE_SHA"',
        ):
            with self.subTest(marker=marker):
                mutated = workflow.replace(marker, "echo skipped", 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_promotion_policy(mutated)

    def test_existing_tag_must_match_source_commit(self) -> None:
        source = "a" * 40
        self.assertEqual(tag_action(None, source), "create")
        self.assertEqual(tag_action(source, source), "reuse")
        with self.assertRaises(AssertionError):
            tag_action("b" * 40, source)

    def test_publish_check_requires_shared_release_note_normalization(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        for marker in (
            "scripts/release_artifacts.py verify-notes",
            "--json body --jq .body > draft-release-notes.md",
            "--manifest remote-manifests/latest-v2.json",
            "--release-notes draft-release-notes.md",
        ):
            with self.subTest(marker=marker):
                mutated = workflow.replace(marker, "echo skipped", 1)
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_promotion_policy(mutated)

    def test_tag_workflow_rejects_cache_save_action(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        mutated = workflow.replace(
            "jobs:\n", "jobs:\n  # uses: actions/cache/save@v4\n", 1
        )
        with self.assertRaises(AssertionError):
            validate_promotion_policy(mutated)

    def test_tag_workflow_rejects_rust_cache_action(self) -> None:
        workflow = (ROOT / ".github/workflows/release.yml").read_text()
        mutated = workflow.replace(
            "jobs:\n", "jobs:\n  # uses: swatinem/rust-cache@v2\n", 1
        )
        with self.assertRaises(AssertionError):
            validate_promotion_policy(mutated)

    def test_release_build_rejects_pull_request_trigger(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        mutated = workflow.replace(
            "  workflow_dispatch:\n", "  pull_request:\n  workflow_dispatch:\n", 1
        )
        with self.assertRaises(AssertionError):
            validate_release_build(mutated)

    def test_capture_evidence_must_use_structured_collector_and_strict_validator(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        for marker in (
            "scripts/capture_helper_evidence.py collect-signature",
            "scripts/capture_helper_evidence.py validate-probe",
        ):
            with self.subTest(marker=marker):
                mutated = workflow.replace(marker, "echo skipped")
                self.assertNotEqual(workflow, mutated)
                with self.assertRaises(AssertionError):
                    validate_release_build(mutated)

        without_agent = workflow.replace("--kind capture-agent", "--kind capture-helper", 1)
        with self.assertRaises(AssertionError):
            validate_release_build(without_agent)
        without_worker = workflow.replace("--kind capture-worker", "--kind capture-helper", 1)
        with self.assertRaises(AssertionError):
            validate_release_build(without_worker)

        leaked = workflow.replace(
            "          # Collect only allowlisted signature facts.",
            '          codesign -d --verbose=4 "$CAPTURE_HELPER" '
            '> "$EVIDENCE/codesign.txt" 2>&1\n'
            "          # Collect only allowlisted signature facts.",
            1,
        )
        with self.assertRaises(AssertionError):
            validate_release_build(leaked)

    def test_release_cache_restores_must_refresh_sherpa_libraries(self) -> None:
        for path, validate in (
            (".github/workflows/release-build.yml", validate_release_build),
            (".github/workflows/release-rehearsal.yml", validate_release_rehearsal),
        ):
            workflow = (ROOT / path).read_text()
            step = "      - name: Refresh sherpa-onnx native libraries\n"
            self.assertIn(step, workflow)
            for label, mutated in (
                (
                    "step removed",
                    workflow.replace(step, "      - name: Something else\n", 1),
                ),
                (
                    "dev-profile clean",
                    workflow.replace("cargo clean --release -p", "cargo clean -p", 1),
                ),
                (
                    "directory not removed",
                    workflow.replace("rm -rf target/sherpa-onnx-prebuilt", "true", 1),
                ),
            ):
                with self.subTest(path=path, mutation=label):
                    self.assertNotEqual(workflow, mutated)
                    with self.assertRaises(AssertionError):
                        validate(mutated)

    def test_sherpa_refresh_must_run_before_the_build_and_after_the_restore(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        start = workflow.index("      - name: Refresh sherpa-onnx native libraries\n")
        end = workflow.index("      - name: Install frontend dependencies")
        guard = workflow[start:end]
        without = workflow[:start] + workflow[end:]
        anchor = "      - name: Finalize, notarize, and repackage\n"
        late = without.replace(anchor, guard + anchor, 1)
        with self.assertRaises(AssertionError):
            validate_release_build(late)

    def test_release_rehearsal_requires_main_workflow_definition(self) -> None:
        workflow = (ROOT / ".github/workflows/release-rehearsal.yml").read_text()
        mutated = workflow.replace(
            'if [ "$GITHUB_REF" != "refs/heads/main" ]',
            'if [ -z "$GITHUB_REF" ]',
            1,
        )
        with self.assertRaises(AssertionError):
            validate_release_rehearsal(mutated)

    def test_release_rehearsal_rejects_secrets_and_write_permissions(self) -> None:
        workflow = (ROOT / ".github/workflows/release-rehearsal.yml").read_text()
        for mutated in (
            workflow + "\n# ${{ secrets.APPLE_ID }}\n",
            workflow.replace("contents: read", "contents: write", 1),
        ):
            with self.subTest(mutated=mutated[-40:]):
                with self.assertRaises(AssertionError):
                    validate_release_rehearsal(mutated)

    def test_release_rehearsal_requires_isolated_cache_namespaces(self) -> None:
        workflow = (ROOT / ".github/workflows/release-rehearsal.yml").read_text()
        mutated = workflow.replace(
            "macos-release-rehearsal-${{ needs.context.outputs.source-sha }}",
            "macos-release-v2",
            1,
        )
        with self.assertRaises(AssertionError):
            validate_release_rehearsal(mutated)

    def test_release_rehearsal_requires_immutable_source_checkouts(self) -> None:
        workflow = (ROOT / ".github/workflows/release-rehearsal.yml").read_text()
        mutated = workflow.replace(
            "ref: ${{ needs.context.outputs.source-sha }}",
            "ref: main",
            1,
        )
        with self.assertRaises(AssertionError):
            validate_release_rehearsal(mutated)

    def test_release_profile_must_retain_tauri_bundle_marker(self) -> None:
        cargo_toml = (ROOT / "app/src-tauri/Cargo.toml").read_text()
        with self.assertRaises(AssertionError):
            validate_release_profile(cargo_toml.replace("strip = false", "strip = true"))

    def test_release_build_keeps_stable_cache_key_and_read_only_partial_fallback(self) -> None:
        workflow = (ROOT / ".github/workflows/release-build.yml").read_text()
        validate_release_build(workflow)
        for old, new in (
            ("add-rust-environment-hash-key: false", "add-rust-environment-hash-key: true"),
            ("uses: actions/cache/restore@v4", "uses: actions/cache@v4"),
            ("python3 scripts/release_cache_key.py", "true"),
            ("${{ steps.release-deps.outputs.cargo_home }}/registry", "~/.cargo/registry"),
            ("${{ steps.release-deps.outputs.target_dir }}", "app/src-tauri/target"),
        ):
            with self.subTest(old=old), self.assertRaises(AssertionError):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                validate_release_build(mutated)

    def test_cache_hygiene_is_main_only_secretless_and_minimally_privileged(self) -> None:
        workflow = (ROOT / ".github/workflows/cache-hygiene.yml").read_text()
        validate_cache_hygiene(workflow)
        for old, new in (
            ("github.ref == 'refs/heads/main'", "always()"),
            ("contents: read", "contents: write"),
            ("ubuntu-latest", "self-hosted"),
            ("persist-credentials: false", "persist-credentials: true"),
            ("workflow_dispatch:", "pull_request:\n  workflow_dispatch:"),
        ):
            with self.subTest(old=old), self.assertRaises(AssertionError):
                mutated = workflow.replace(old, new, 1)
                self.assertNotEqual(workflow, mutated)
                validate_cache_hygiene(mutated)


if __name__ == "__main__":
    unittest.main()
