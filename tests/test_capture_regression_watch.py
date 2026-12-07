from __future__ import annotations

import importlib.util
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest


WATCH_PATH = (
    Path(__file__).resolve().parents[1]
    / "infra"
    / "log-receiver"
    / "murmur-capture-watch.py"
)
SPEC = importlib.util.spec_from_file_location("murmur_capture_watch", WATCH_PATH)
assert SPEC and SPEC.loader
watch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(watch)


def event(
    summary: str,
    timestamp: str,
    *,
    version: str | None = None,
    data: dict | None = None,
) -> dict:
    item = {
        "timestamp": timestamp,
        "stream": "audio",
        "level": "info",
        "summary": summary,
        "data": data or {},
    }
    if version is not None:
        item["ingest_app_version"] = version
    return item


class CaptureRegressionWatchTests(unittest.TestCase):
    def write_install(self, root: str, install_id: str, events: list[dict]) -> None:
        directory = Path(root) / install_id
        directory.mkdir()
        (directory / "events.jsonl").write_text(
            "\n".join(json.dumps(item) for item in events) + "\n",
            encoding="utf-8",
        )

    def ready_events(
        self,
        version: str,
        prefix: str,
        startup_values: list[int],
    ) -> list[dict]:
        return [
            event(
                "audio readiness accepted",
                f"2026-08-{prefix}T00:00:{index:02d}Z",
                version=version,
                data={
                    "event_code": "audio.capture_ready",
                    "owner_kind": "dictation",
                    "startup_ms": value,
                },
            )
            for index, value in enumerate(startup_values)
        ]

    def test_aggregates_percentiles_timeouts_fallbacks_and_failures(self) -> None:
        install_id = "12345678-abcd"
        events = self.ready_events("1.2.3", "01", [100, 200, 300, 400, 500])
        events.extend(
            [
                event(
                    "capture backend exceeded its active initialization budget",
                    "2026-08-01T00:01:00Z",
                    version="1.2.3",
                    data={
                        "event_code": "audio.capture_backend_timeout",
                        "owner_kind": "dictation",
                        "backend": "auhal",
                        "last_setup_step": "stream_start",
                    },
                ),
                event(
                    "capture backend failed before retained audio; trying bounded fallback",
                    "2026-08-01T00:01:01Z",
                    version="1.2.3",
                    data={
                        "event_code": "audio.fallback_started",
                        "owner_kind": "dictation",
                    },
                ),
                event(
                    "both capture backend attempts failed before first PCM",
                    "2026-08-01T00:01:02Z",
                    version="1.2.3",
                    data={
                        "event_code": "audio.capture_failed",
                        "owner_kind": "dictation",
                    },
                ),
            ]
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, install_id, events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["startup_p50_ms"], 300)
        self.assertEqual(cohort["startup_p95_ms"], 500)
        self.assertEqual(cohort["fallback_count"], 1)
        self.assertEqual(cohort["both_backends_failed_count"], 1)
        self.assertEqual(
            cohort["capture_backend_timeouts"],
            [{"backend": "auhal", "last_setup_step": "stream_start", "count": 1}],
        )

    def test_microphone_benchmark_events_do_not_enter_dictation_health_counts(self) -> None:
        baseline_timestamp = "2026-08-01T00:00:00Z"
        events = [
            event(
                "startup_baseline",
                baseline_timestamp,
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
            event(
                "audio initialization accepted",
                "2026-08-02T00:00:00Z",
                version="9.9.9",
                data={
                    "event_code": "audio.capture_started",
                    "owner": 100,
                    "owner_kind": "microphone_benchmark",
                },
            ),
            event(
                "audio readiness accepted",
                "2026-08-02T00:00:01Z",
                version="9.9.9",
                data={
                    "event_code": "audio.capture_ready",
                    "owner": 100,
                    "owner_kind": "microphone_benchmark",
                    "startup_ms": 42,
                },
            ),
        ]
        for cycle in range(5):
            owner = cycle + 1
            events.extend(
                [
                    event(
                        "audio initialization accepted",
                        f"2026-08-02T00:00:{cycle * 3:02d}Z",
                        version="9.9.9",
                        data={
                            "event_code": "audio.capture_started",
                            "owner": owner,
                            "owner_kind": "microphone_benchmark",
                        },
                    ),
                    event(
                        "capture backend exceeded its active initialization budget",
                        f"2026-08-02T00:01:{cycle * 3:02d}Z",
                        version="9.9.9",
                        data={
                            "event_code": "audio.capture_backend_timeout",
                            "owner": owner,
                            "owner_kind": "microphone_benchmark",
                            "backend": "auhal",
                            "last_setup_step": "stream_start",
                        },
                    ),
                    event(
                        "capture backend failed before retained audio; trying bounded fallback",
                        f"2026-08-02T00:01:{cycle * 3 + 1:02d}Z",
                        version="9.9.9",
                        data={
                            "event_code": "audio.fallback_started",
                            "owner": owner,
                            "owner_kind": "microphone_benchmark",
                        },
                    ),
                    event(
                        "both capture backend attempts failed before first PCM",
                        f"2026-08-02T00:01:{cycle * 3 + 2:02d}Z",
                        version="9.9.9",
                        data={
                            "event_code": "audio.capture_failed",
                            "owner": owner,
                            "owner_kind": "microphone_benchmark",
                        },
                    ),
                ]
            )
        events.extend(
            [
                event(
                    "ignored benchmark-shaped pipeline request",
                    "2026-08-02T00:02:00Z",
                    version="9.9.9",
                    data={
                        "event_code": "pipeline.dictation_requested",
                        "owner_kind": "microphone_benchmark",
                        "recording_id": 91,
                    },
                ),
                event(
                    "ignored benchmark-shaped pipeline terminal",
                    "2026-08-02T00:02:01Z",
                    version="9.9.9",
                    data={
                        "event_code": "pipeline.dictation_terminal",
                        "owner_kind": "microphone_benchmark",
                        "recording_id": 91,
                        "outcome": "success",
                    },
                ),
                event(
                    "ignored benchmark-shaped store failure",
                    "2026-08-02T00:02:02Z",
                    version="9.9.9",
                    data={
                        "event_code": "performance.store_operation_failed",
                        "owner_kind": "microphone_benchmark",
                        "operation": "begin",
                        "error_class": "busyLocked",
                    },
                ),
            ]
        )

        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(len(report["cohorts"]), 1)
        self.assertEqual(cohort["app_version"], "1.2.3")
        self.assertEqual(cohort["first_event_at"], baseline_timestamp)
        self.assertEqual(cohort["last_event_at"], baseline_timestamp)
        self.assertEqual(cohort["startup_sample_count"], 0)
        self.assertEqual(cohort["capture_backend_timeouts"], [])
        self.assertEqual(cohort["fallback_count"], 0)
        self.assertEqual(cohort["both_backends_failed_count"], 0)
        self.assertEqual(cohort["performance_store_failure_total"], 0)
        self.assertEqual(cohort["attempted_sessions"], 0)
        self.assertEqual(cohort["dictation_lifecycle"]["requested"], 0)
        self.assertEqual(cohort["dictation_lifecycle"]["terminal_events"], 0)

    def test_performance_store_failures_are_counted_by_version_and_safe_class(self) -> None:
        events = [
            event(
                "untrusted diagnostic text",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={
                    "event_code": "performance.store_operation_failed",
                    "operation": "begin",
                    "error_class": "busyLocked",
                    "attempts": 3,
                    "recording_id": 35,
                },
            ),
            event(
                "another untrusted summary",
                "2026-08-01T00:00:01Z",
                version="1.2.3",
                data={
                    "event_code": "performance.store_operation_failed",
                    "operation": "begin",
                    "error_class": "busyLocked",
                    "attempts": 3,
                    "recording_id": 36,
                },
            ),
            event(
                "ignored",
                "2026-08-02T00:00:00Z",
                version="1.2.4",
                data={
                    "event_code": "performance.store_operation_failed",
                    "operation": "begin",
                    "error_class": "readOnly",
                    "attempts": 1,
                    "recording_id": 1,
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohorts = {row["app_version"]: row for row in report["cohorts"]}
        self.assertEqual(cohorts["1.2.3"]["performance_store_failure_total"], 2)
        self.assertEqual(
            cohorts["1.2.3"]["performance_store_failures"],
            [{"operation": "begin", "error_class": "busyLocked", "count": 2}],
        )
        self.assertEqual(cohorts["1.2.4"]["performance_store_failure_total"], 1)
        self.assertEqual(report["status"], "alert")
        self.assertEqual(
            report["alerts"],
            [
                {
                    "kind": "performance_store_failure",
                    "install_id": "12345678-abcd",
                    "app_version": "1.2.4",
                    "operation": "begin",
                    "error_class": "readOnly",
                    "count": 1,
                }
            ],
        )

    def test_performance_store_watch_collapses_untrusted_labels(self) -> None:
        events = [
            event(
                "ignored",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={
                    "event_code": "performance.store_operation_failed",
                    "operation": "SELECT private_path",
                    "error_class": "/Users/private/diagnostics.sqlite3",
                },
            )
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertEqual(
            report["cohorts"][0]["performance_store_failures"],
            [{"operation": "unknown", "error_class": "unknown", "count": 1}],
        )
        encoded = json.dumps(report)
        self.assertNotIn("private_path", encoded)
        self.assertNotIn("/Users/private", encoded)

    def test_alerts_when_newest_version_p50_is_more_than_twice_baseline(self) -> None:
        events = self.ready_events("1.0.0", "01", [180, 190, 200, 210, 220])
        events += self.ready_events("1.1.0", "02", [500, 520, 540, 560, 580])
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertEqual(report["status"], "alert")
        self.assertEqual(len(report["alerts"]), 1)
        alert = report["alerts"][0]
        self.assertEqual(alert["kind"], "startup_p50_regression")
        self.assertEqual(alert["baseline_version"], "1.0.0")
        self.assertEqual(alert["candidate_version"], "1.1.0")
        self.assertEqual(alert["baseline_p50_ms"], 200)
        self.assertEqual(alert["candidate_p50_ms"], 540)

    def test_persistent_p50_regression_uses_best_retained_earlier_baseline(self) -> None:
        events = self.ready_events("1.0.0", "01", [200] * 5)
        events += self.ready_events("1.1.0", "02", [500] * 5)
        events += self.ready_events("1.2.0", "03", [520] * 5)
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        alert = report["alerts"][0]
        self.assertEqual(alert["kind"], "startup_p50_regression")
        self.assertEqual(alert["baseline_version"], "1.0.0")
        self.assertEqual(alert["candidate_version"], "1.2.0")
        self.assertEqual(alert["ratio"], 2.6)

    def test_small_or_cross_install_cohorts_never_form_a_regression(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            self.write_install(
                root,
                "12345678-abcd",
                self.ready_events("1.0.0", "01", [100, 100, 100, 100]),
            )
            self.write_install(
                root,
                "87654321-abcd",
                self.ready_events("1.1.0", "02", [900, 900, 900, 900, 900]),
            )
            report = watch.build_report(root)

        self.assertEqual(report["alerts"], [])
        self.assertEqual(report["status"], "healthy")

    def test_repeated_completed_attempted_sessions_without_ready_alert(self) -> None:
        version = "1.2.3"
        events = []
        for day in ("01", "02", "03"):
            events.extend(
                [
                    event("startup_baseline", f"2026-08-{day}T00:00:00Z", version=version),
                    event(
                        "audio initialization accepted",
                        f"2026-08-{day}T00:00:01Z",
                        version=version,
                        data={"owner_kind": "dictation"},
                    ),
                ]
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["attempted_sessions"], 2)
        self.assertEqual(cohort["zero_ready_sessions"], 2)
        self.assertEqual(
            cohort["ready_recordings_per_session"],
            [
                {
                    "ready_recordings": 0,
                    "ready_recordings_capped": False,
                    "sessions": 2,
                }
            ],
        )
        self.assertEqual(report["alerts"][0]["kind"], "repeated_zero_ready_sessions")

    def test_recent_healthy_sessions_clear_zero_ready_alert(self) -> None:
        version = "1.2.3"
        events = []
        for day in range(1, 8):
            events.append(
                event(
                    "startup_baseline",
                    f"2026-08-{day:02d}T00:00:00Z",
                    version=version,
                )
            )
            events.append(
                event(
                    "audio initialization accepted",
                    f"2026-08-{day:02d}T00:00:01Z",
                    version=version,
                    data={"owner_kind": "dictation"},
                )
            )
            if day >= 3:
                events.append(
                    event(
                        "audio readiness accepted",
                        f"2026-08-{day:02d}T00:00:02Z",
                        version=version,
                        data={
                            "event_code": "audio.capture_ready",
                            "owner_kind": "dictation",
                            "startup_ms": 200,
                        },
                    )
                )
        events.append(
            event("startup_baseline", "2026-08-08T00:00:00Z", version=version)
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["attempted_sessions"], 7)
        self.assertEqual(cohort["evaluated_attempted_sessions"], 5)
        self.assertTrue(cohort["attempted_sessions_truncated"])
        self.assertEqual(cohort["zero_ready_sessions"], 0)
        self.assertEqual(report["alerts"], [])
        self.assertEqual(report["status"], "healthy")

    def test_healthy_attempt_on_new_version_supersedes_stale_zero_ready_cohort(self) -> None:
        events = [
            event("startup_baseline", "2026-08-01T00:00:00Z", version="1.0.0"),
            event(
                "audio initialization accepted",
                "2026-08-01T00:00:01Z",
                version="1.0.0",
                data={"owner_kind": "dictation"},
            ),
            event("startup_baseline", "2026-08-02T00:00:00Z", version="1.0.0"),
            event(
                "audio initialization accepted",
                "2026-08-02T00:00:01Z",
                version="1.0.0",
                data={"owner_kind": "dictation"},
            ),
            event("startup_baseline", "2026-08-03T00:00:00Z", version="1.1.0"),
            event(
                "audio initialization accepted",
                "2026-08-03T00:00:01Z",
                version="1.1.0",
                data={"owner_kind": "dictation"},
            ),
            event(
                "audio readiness accepted",
                "2026-08-03T00:00:02Z",
                version="1.1.0",
                data={
                    "event_code": "audio.capture_ready",
                    "owner_kind": "dictation",
                    "startup_ms": 200,
                },
            ),
            event("startup_baseline", "2026-08-04T00:00:00Z", version="1.1.0"),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohorts = {row["app_version"]: row for row in report["cohorts"]}
        self.assertEqual(cohorts["1.0.0"]["zero_ready_sessions"], 2)
        self.assertEqual(cohorts["1.1.0"]["zero_ready_sessions"], 0)
        self.assertEqual(report["alerts"], [])

    def test_idle_and_still_open_sessions_are_not_zero_ready(self) -> None:
        version = "1.2.3"
        events = [
            event("startup_baseline", "2026-08-01T00:00:00Z", version=version),
            event("heartbeat", "2026-08-01T00:01:00Z", version=version),
            event("startup_baseline", "2026-08-02T00:00:00Z", version=version),
            event(
                "audio initialization accepted",
                "2026-08-02T00:00:01Z",
                version=version,
                data={"owner_kind": "dictation"},
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["attempted_sessions"], 0)
        self.assertEqual(cohort["zero_ready_sessions"], 0)
        self.assertEqual(report["alerts"], [])
        self.assertEqual(report["status"], "insufficient_data")

    def test_historical_unversioned_events_remain_unknown_and_noncomparable(self) -> None:
        events = self.ready_events("1.2.3", "02", [900, 900, 900, 900, 900])
        events += [
            event(
                "audio readiness accepted",
                f"2026-08-01T00:00:0{index}Z",
                data={"owner_kind": "dictation", "startup_ms": 100},
            )
            for index in range(5)
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertEqual(
            {row["app_version"] for row in report["cohorts"]},
            {"1.2.3", "unknown"},
        )
        self.assertEqual(report["alerts"], [])

    def test_untrusted_labels_are_collapsed_and_malformed_lines_are_counted(self) -> None:
        items = [
            event(
                "capture backend exceeded its active initialization budget",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={
                    "owner_kind": "dictation",
                    "backend": "private-device-name",
                    "last_setup_step": "unsafe\nstep",
                },
            ),
            event(
                "capture backend exceeded its active initialization budget",
                "2026-08-01T00:00:01Z",
                version="1.2.3",
                data={
                    "owner_kind": "dictation",
                    "backend": "cpal",
                    "last_setup_step": "none",
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", items)
            path = Path(root) / "12345678-abcd" / "events.jsonl"
            with path.open("a", encoding="utf-8") as handle:
                deeply_nested = "[" * 2_000 + "0" + "]" * 2_000
                handle.write("{broken\n[]\n" + deeply_nested + "\n")
            (Path(root) / "12345678-abcd" / "ignored.jsonl").write_text(
                "{also broken\n",
                encoding="utf-8",
            )
            report = watch.build_report(root)

            # The hourly evaluator is a full rescan. Replacing a concurrently
            # partial tail with the next complete scan must self-heal instead
            # of persisting an integrity failure forever.
            path.write_text(
                "\n".join(json.dumps(item) for item in items) + "\n",
                encoding="utf-8",
            )
            healed = watch.build_report(root)

        self.assertEqual(report["malformed_lines"], 3)
        self.assertEqual(report["status"], "alert")
        self.assertEqual(
            report["reliability_slo"]["integrity"]["malformed_source_lines"],
            3,
        )
        self.assertEqual(
            report["reliability_slo"]["integrity"]["status"],
            "indeterminate",
        )
        self.assertFalse(
            report["reliability_slo"]["two_consecutive_complete_weeks_pass"]
        )
        self.assertEqual(healed["malformed_lines"], 0)
        self.assertEqual(
            healed["reliability_slo"]["integrity"]["malformed_source_lines"],
            0,
        )
        self.assertEqual(healed["reliability_slo"]["integrity"]["status"], "complete")
        timeouts = report["cohorts"][0]["capture_backend_timeouts"]
        self.assertIn(
            {"backend": "unknown", "last_setup_step": "unknown", "count": 1},
            timeouts,
        )
        self.assertIn(
            {"backend": "cpal", "last_setup_step": "none", "count": 1},
            timeouts,
        )

    def test_transform_capture_events_do_not_enter_dictation_health_cohorts(self) -> None:
        events = self.ready_events("1.0.0", "01", [200] * 5)
        events += [
            event("startup_baseline", "2026-08-02T00:00:00Z", version="1.1.0"),
            event(
                "audio initialization accepted",
                "2026-08-02T00:00:01Z",
                version="1.1.0",
                data={"owner_kind": "transform"},
            ),
        ]
        events += [
            event(
                "audio readiness accepted",
                f"2026-08-02T00:00:{index + 2:02d}Z",
                version="1.1.0",
                data={
                    "event_code": "audio.capture_ready",
                    "owner_kind": "transform",
                    "startup_ms": 10_000,
                },
            )
            for index in range(5)
        ]
        events.append(
            event("startup_baseline", "2026-08-03T00:00:00Z", version="1.1.0")
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohorts = {row["app_version"]: row for row in report["cohorts"]}
        self.assertEqual(cohorts["1.0.0"]["startup_sample_count"], 5)
        self.assertEqual(cohorts["1.1.0"]["startup_sample_count"], 0)
        self.assertEqual(cohorts["1.1.0"]["attempted_sessions"], 0)
        self.assertEqual(report["alerts"], [])

    def test_ready_recording_histogram_has_a_bounded_tail_bucket(self) -> None:
        version = "1.2.3"
        events = [
            event("startup_baseline", "2026-08-01T00:00:00Z", version=version),
            event(
                "audio initialization accepted",
                "2026-08-01T00:00:01Z",
                version=version,
                data={"owner_kind": "dictation"},
            ),
        ]
        events += [
            event(
                "audio readiness accepted",
                f"2026-08-01T00:{index // 60:02d}:{index % 60:02d}Z",
                version=version,
                data={
                    "event_code": "audio.capture_ready",
                    "owner_kind": "dictation",
                    "startup_ms": 100,
                },
            )
            for index in range(100)
        ]
        events.append(
            event("startup_baseline", "2026-08-02T00:00:00Z", version=version)
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertEqual(
            report["cohorts"][0]["ready_recordings_per_session"],
            [
                {
                    "ready_recordings": watch.MAX_READY_RECORDINGS_PER_SESSION,
                    "ready_recordings_capped": True,
                    "sessions": 1,
                }
            ],
        )

    def test_stable_lifecycle_codes_flag_closed_missing_and_duplicate_terminals(self) -> None:
        version = "1.2.3"
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version=version,
                data={"event_code": "system.startup_baseline"},
            ),
            event(
                "ignored",
                "2026-08-01T00:00:01Z",
                version=version,
                data={
                    "event_code": "audio.capture_started",
                    "recording_id": 1,
                    "owner_kind": "dictation",
                },
            ),
            event(
                "ignored",
                "2026-08-01T00:00:02Z",
                version=version,
                data={
                    "event_code": "audio.capture_started",
                    "recording_id": 2,
                    "owner_kind": "dictation",
                },
            ),
            event(
                "ignored",
                "2026-08-01T00:00:03Z",
                version=version,
                data={
                    "event_code": "pipeline.dictation_terminal",
                    "recording_id": 2,
                    "outcome": "success",
                },
            ),
            event(
                "ignored",
                "2026-08-01T00:00:04Z",
                version=version,
                data={
                    "event_code": "pipeline.dictation_terminal",
                    "recording_id": 2,
                    "outcome": "success",
                },
            ),
            event(
                "startup_baseline",
                "2026-08-02T00:00:00Z",
                version=version,
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        lifecycle_report = report["cohorts"][0]["dictation_lifecycle"]
        self.assertEqual(lifecycle_report["missing_terminals"], 1)
        self.assertEqual(lifecycle_report["duplicate_terminals"], 1)
        self.assertEqual(
            {alert["kind"] for alert in report["alerts"]},
            {"missing_dictation_terminals", "duplicate_dictation_terminals"},
        )

    def test_lifecycle_events_cannot_cross_the_startup_version_boundary(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.0.0",
                data={"event_code": "system.startup_baseline"},
            ),
            event(
                "ignored",
                "2026-08-01T00:00:01Z",
                version="1.0.0",
                data={
                    "event_code": "audio.capture_started",
                    "recording_id": 7,
                    "owner_kind": "dictation",
                },
            ),
            event(
                "ignored",
                "2026-08-01T00:00:02Z",
                version="1.1.0",
                data={
                    "event_code": "pipeline.dictation_terminal",
                    "recording_id": 7,
                    "outcome": "success",
                },
            ),
            event(
                "startup_baseline",
                "2026-08-02T00:00:00Z",
                version="1.1.0",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohorts = {row["app_version"]: row for row in report["cohorts"]}
        self.assertEqual(
            cohorts["1.0.0"]["dictation_lifecycle"]["missing_terminals"], 1
        )
        self.assertEqual(
            cohorts["1.1.0"]["dictation_lifecycle"]["orphan_stage_attempts"], 0
        )

    def test_version_cohort_cardinality_is_bounded(self) -> None:
        events = [
            event(
                "audio readiness accepted",
                f"2026-08-01T00:{index:02d}:00Z",
                version=f"1.0.{index}",
                data={"owner_kind": "dictation", "startup_ms": index},
            )
            for index in range(watch.MAX_VERSIONS_PER_INSTALL + 3)
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        versions = {row["app_version"] for row in report["cohorts"]}
        self.assertEqual(len(versions), watch.MAX_VERSIONS_PER_INSTALL + 1)
        self.assertIn("overflow", versions)

    def test_full_scan_adds_aggregate_slo_and_precontract_data_stays_insufficient(self) -> None:
        private_sentinel = "SENTINEL_PRIVATE_INSTALL_DEVICE_TRANSCRIPT"
        events = [
            event(
                private_sentinel,
                "2026-08-04T00:00:00Z",
                version="1.2.3",
                data={
                    "event_code": "pipeline.dictation_requested",
                    "recording_id": 1,
                    # No slo_contract: historical records are deliberately
                    # ineligible even if all later lifecycle stages exist.
                    "transcript": private_sentinel,
                    "device_id": private_sentinel,
                },
            ),
            event(
                private_sentinel,
                "2026-08-04T00:00:00.100Z",
                version="1.2.3",
                data={
                    "event_code": "audio.capture_ready",
                    "recording_id": 1,
                    "owner": 1,
                    "owner_kind": "dictation",
                    "startup_ms": 100,
                    "raw_error": private_sentinel,
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(
                root,
                now=datetime(2026, 8, 17, tzinfo=timezone.utc),
            )

        slo = report["reliability_slo"]
        self.assertEqual(slo["schema_version"], 2)
        self.assertEqual(slo["report"], "murmur-reliability-slo/v2")
        self.assertEqual(slo["privacy"], "aggregate_only")
        self.assertFalse(slo["two_consecutive_complete_weeks_pass"])
        self.assertTrue(all(week["verdict"] == "insufficient" for week in slo["weeks"]))
        encoded = json.dumps(slo, sort_keys=True)
        self.assertNotIn("12345678-abcd", encoded)
        self.assertNotIn("1.2.3", encoded)
        self.assertNotIn(private_sentinel, encoded)

    def test_complete_contract_week_can_alert_without_per_install_slo_output(self) -> None:
        baseline = datetime(2026, 8, 11, tzinfo=timezone.utc)
        events = [
            event(
                "startup_baseline",
                "2026-08-10T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            )
        ]
        for index in range(200):
            recording_id = index + 1
            requested_at = baseline + timedelta(seconds=index)
            ready_at = requested_at + timedelta(milliseconds=100)
            requested = requested_at.isoformat(timespec="milliseconds").replace(
                "+00:00", "Z"
            )
            ready = ready_at.isoformat(timespec="milliseconds").replace(
                "+00:00", "Z"
            )
            events.extend(
                [
                    # Production ordering intentionally permits state evidence
                    # immediately before the request marker.
                    event(
                        "ignored",
                        requested,
                        version="1.2.3",
                        data={
                            "event_code": "pipeline.dictation_state_changed",
                            "recording_id": recording_id,
                            "from": "idle",
                            "to": "starting",
                        },
                    ),
                    event(
                        "ignored",
                        requested,
                        version="1.2.3",
                        data={
                            "event_code": "pipeline.dictation_requested",
                            "recording_id": recording_id,
                            "slo_contract": 1,
                        },
                    ),
                    event(
                        "ignored",
                        requested,
                        version="1.2.3",
                        data={
                            "event_code": "audio.capture_started",
                            "recording_id": recording_id,
                            "owner": recording_id,
                            "owner_kind": "dictation",
                        },
                    ),
                ]
            )
            # One accepted request deliberately fails before first PCM and has
            # no actionable presentation. The other 199 are within 400 ms, so
            # the startup fraction is exactly 99.5% and the presentation clause
            # alone makes the complete week fail.
            if index < 199:
                events.append(
                    event(
                        "ignored",
                        ready,
                        version="1.2.3",
                        data={
                            "event_code": "audio.capture_ready",
                            "recording_id": recording_id,
                            "owner": recording_id,
                            "owner_kind": "dictation",
                            "startup_ms": 100,
                        },
                    )
                )
                outcome = "success"
            else:
                outcome = "pipeline_failure"
            events.append(
                event(
                    "ignored",
                    ready,
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_terminal",
                        "recording_id": recording_id,
                        "outcome": outcome,
                    },
                )
            )

        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(
                root,
                now=datetime(2026, 8, 24, tzinfo=timezone.utc),
            )

        complete = next(
            week
            for week in report["reliability_slo"]["weeks"]
            if week["week_start"] == "2026-08-10T00:00:00Z"
        )
        self.assertEqual(complete["sample_status"], "sufficient")
        self.assertEqual(complete["verdict"], "fail")
        self.assertEqual(complete["counts"]["eligible_requests"], 200)
        self.assertEqual(complete["counts"]["within_400"], 199)
        self.assertEqual(complete["startup_ms"]["within_400_fraction"], 0.995)
        self.assertEqual(
            complete["counts"]["failures_without_actionable_presentation"],
            1,
        )
        self.assertEqual(report["status"], "alert")
        self.assertEqual(report["alerts"], [])
        self.assertNotIn("install_id", json.dumps(report["reliability_slo"]))

    def test_unassigned_contract_request_forces_outer_watch_alert(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-10T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
            event(
                "ignored",
                "not-a-time",
                version="1.2.3",
                data={
                    "event_code": "pipeline.dictation_requested",
                    "recording_id": 1,
                    "slo_contract": 1,
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(
                root,
                now=datetime(2026, 8, 17, tzinfo=timezone.utc),
            )

        self.assertEqual(report["status"], "alert")
        self.assertEqual(report["alerts"], [])
        self.assertEqual(
            report["reliability_slo"]["integrity"],
            {
                "status": "indeterminate",
                "unassigned_contract_requests": 1,
                "overflowed_events": 0,
                "malformed_source_lines": 0,
            },
        )
        self.assertFalse(
            report["reliability_slo"]["two_consecutive_complete_weeks_pass"]
        )

    def test_cli_writes_report_before_returning_alert_exit(self) -> None:
        events = self.ready_events("1.0.0", "01", [100] * 5)
        events += self.ready_events("1.1.0", "02", [300] * 5)
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            output = Path(root) / "watch.json"
            result = watch.main(
                [
                    "--root",
                    root,
                    "--output",
                    str(output),
                    "--fail-on-alert",
                ]
            )
            saved = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(result, 2)
        self.assertEqual(saved["schema_version"], 1)
        self.assertEqual(saved["status"], "alert")

    def test_cli_malformed_source_persists_integrity_and_returns_alert(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root) / "12345678-abcd"
            directory.mkdir()
            (directory / "events.jsonl").write_text("{partial", encoding="utf-8")
            output = Path(root) / "watch.json"

            result = watch.main(
                [
                    "--root",
                    root,
                    "--output",
                    str(output),
                    "--fail-on-alert",
                ]
            )
            saved = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(result, 2)
        self.assertEqual(saved["status"], "alert")
        self.assertEqual(saved["malformed_lines"], 1)
        self.assertEqual(
            saved["reliability_slo"]["integrity"]["malformed_source_lines"],
            1,
        )
        self.assertFalse(
            saved["reliability_slo"]["two_consecutive_complete_weeks_pass"]
        )

    def test_post_stop_latency_aggregates_percentiles_within_a_session(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index, value in enumerate([100, 200, 300, 400, 500]):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": value,
                        "audio_secs": 5,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["post_stop_latency_sample_count"], 5)
        self.assertEqual(cohort["post_stop_latency_sample_total"], 5)
        self.assertFalse(cohort["post_stop_latency_samples_truncated"])
        self.assertEqual(cohort["post_stop_latency_p50_ms"], 300)
        self.assertEqual(cohort["post_stop_latency_p95_ms"], 500)
        self.assertEqual(cohort["post_stop_target_sample_count"], 5)
        self.assertEqual(cohort["post_stop_target_verdict"], "insufficient_data")

    def test_post_stop_target_uses_typical_utterances_and_strict_thresholds(
        self,
    ) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        values = [100] * 18 + [999, 1_999]
        for index, value in enumerate(values):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": value,
                        "audio_secs": 1 if index == 0 else 15,
                    },
                )
            )
        invalid_durations = [
            0.999,
            15.001,
            None,
            "5",
            True,
            float("nan"),
            float("inf"),
            -1,
            86_401,
            10**400,
        ]
        for index, audio_secs in enumerate(invalid_durations):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:01:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": 100 + index,
                        "char_count": 10,
                        "total_ms": 5_000,
                        "audio_secs": audio_secs,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(
            cohort["post_stop_latency_sample_count"], 20 + len(invalid_durations)
        )
        self.assertEqual(cohort["post_stop_target_sample_count"], 20)
        self.assertEqual(cohort["post_stop_target_p50_ms"], 100)
        self.assertEqual(cohort["post_stop_target_p95_ms"], 999)
        self.assertEqual(cohort["post_stop_target_verdict"], "met")
        self.assertEqual(
            report["policy"]["minimum_post_stop_target_samples"], 20
        )
        self.assertEqual(report["policy"]["post_stop_target_p50_ms"], 1_000)
        self.assertEqual(report["policy"]["post_stop_target_p95_ms"], 2_000)

    def test_press_to_paste_cohort_needs_release_default_model_and_auto_paste(
        self,
    ) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]

        def completion(recording_id, second, **extra):
            data = {
                "event_code": "pipeline.dictation_completed",
                "recording_id": recording_id,
                "char_count": 10,
                "total_ms": 150,
                "audio_secs": 5,
            }
            data.update(extra)
            return event(
                "dictation completed",
                f"2026-08-01T00:{second // 60:02d}:{second % 60:02d}Z",
                version="1.2.3",
                data=data,
            )

        eligible = {"default_model": True, "auto_paste_posted": True}
        values = [200] * 18 + [900, 1_900]
        for index, value in enumerate(values):
            events.append(
                completion(index + 1, index + 1, release_to_paste_ms=value, **eligible)
            )
        excluded = [
            {"release_to_paste_ms": 5_000, "default_model": False, "auto_paste_posted": True},
            {"release_to_paste_ms": 5_000, "default_model": True, "auto_paste_posted": False},
            {"release_to_paste_ms": 5_000, "auto_paste_posted": True},
            {"release_to_paste_ms": 5_000, "default_model": "true", "auto_paste_posted": True},
            dict(eligible),
            {"release_to_paste_ms": True, **eligible},
            {"release_to_paste_ms": -1, **eligible},
            {"release_to_paste_ms": 300_001, **eligible},
            {"release_to_paste_ms": float("nan"), **eligible},
            {"release_to_paste_ms": 5_000, "audio_secs": 30, **eligible},
        ]
        for index, extra in enumerate(excluded):
            events.append(completion(100 + index, 60 + index, **extra))
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["press_to_paste_sample_count"], 20)
        self.assertEqual(cohort["press_to_paste_sample_total"], 20)
        self.assertFalse(cohort["press_to_paste_samples_truncated"])
        self.assertEqual(cohort["press_to_paste_p50_ms"], 200)
        self.assertEqual(cohort["press_to_paste_p95_ms"], 900)
        self.assertEqual(cohort["press_to_paste_verdict"], "met")
        # The broad stop-to-delivery cohort still counts every target sample.
        self.assertEqual(cohort["post_stop_target_sample_count"], 29)
        self.assertEqual(
            report["policy"]["maximum_press_to_paste_samples_per_cohort"], 500
        )
        # Measurement only: no press-to-paste alert kind exists yet.
        self.assertFalse(
            any("press_to_paste" in item["kind"] for item in report["alerts"])
        )

    def test_press_to_paste_verdict_is_strict_and_preliminary_below_floor(
        self,
    ) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index in range(watch.MIN_POST_STOP_TARGET_SAMPLES):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": 150,
                        "audio_secs": 5,
                        "release_to_paste_ms": 1_000,
                        "default_model": True,
                        "auto_paste_posted": True,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events[:-1])
            preliminary = watch.build_report(root)["cohorts"][0]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            missed = watch.build_report(root)["cohorts"][0]

        self.assertEqual(preliminary["press_to_paste_verdict"], "insufficient_data")
        # p50 must be strictly below 1,000 ms.
        self.assertEqual(missed["press_to_paste_verdict"], "missed")
        self.assertEqual(missed["post_stop_target_verdict"], "met")

    def test_post_stop_target_miss_alerts_only_after_minimum_sample(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index in range(watch.MIN_POST_STOP_TARGET_SAMPLES - 1):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": 2_000,
                        "audio_secs": 5,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["post_stop_target_verdict"], "insufficient_data")
        self.assertFalse(
            any(
                item["kind"] == "post_stop_latency_target_missed"
                for item in report["alerts"]
            )
        )

        events.append(
            event(
                "dictation completed",
                "2026-08-01T00:00:20Z",
                version="1.2.3",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": watch.MIN_POST_STOP_TARGET_SAMPLES,
                    "char_count": 10,
                    "total_ms": 2_000,
                    "audio_secs": 5,
                },
            )
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["post_stop_target_verdict"], "missed")
        alert = next(
            item
            for item in report["alerts"]
            if item["kind"] == "post_stop_latency_target_missed"
        )
        self.assertEqual(alert["sample_count"], watch.MIN_POST_STOP_TARGET_SAMPLES)
        self.assertEqual(alert["p50_ms"], 2_000)
        self.assertEqual(alert["p95_ms"], 2_000)
        self.assertEqual(report["status"], "alert")

    def test_post_stop_target_never_judges_an_unknown_version(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index in range(watch.MIN_POST_STOP_TARGET_SAMPLES):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": 100,
                        "audio_secs": 5,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["app_version"], "unknown")
        self.assertEqual(
            cohort["post_stop_target_sample_count"],
            watch.MIN_POST_STOP_TARGET_SAMPLES,
        )
        self.assertEqual(cohort["post_stop_target_verdict"], "insufficient_data")
        self.assertFalse(
            any(
                item["kind"] == "post_stop_latency_target_missed"
                for item in report["alerts"]
            )
        )

    def test_post_stop_alert_uses_the_newest_cohort_with_enough_samples(
        self,
    ) -> None:
        def completions(
            version: str,
            minute: int,
            count: int,
            total_ms: int,
            start_index: int = 0,
        ):
            return [
                event(
                    "dictation completed",
                    f"2026-08-01T00:{minute:02d}:{index + start_index + 1:02d}Z",
                    version=version,
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": minute * 100 + index + start_index + 1,
                        "char_count": 10,
                        "total_ms": total_ms,
                        "audio_secs": 5,
                    },
                )
                for index in range(count)
            ]

        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.0.0",
                data={"event_code": "system.startup_baseline"},
            ),
            *completions("1.0.0", 0, watch.MIN_POST_STOP_TARGET_SAMPLES, 2_000),
            event(
                "startup_baseline",
                "2026-08-01T00:01:00Z",
                version="1.1.0",
                data={"event_code": "system.startup_baseline"},
            ),
            *completions("1.1.0", 1, 1, 100),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        latency_alerts = [
            item
            for item in report["alerts"]
            if item["kind"] == "post_stop_latency_target_missed"
        ]
        self.assertEqual(len(latency_alerts), 1)
        self.assertEqual(latency_alerts[0]["app_version"], "1.0.0")

        events.extend(
            completions(
                "1.1.0",
                1,
                watch.MIN_POST_STOP_TARGET_SAMPLES - 1,
                100,
                1,
            )
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertFalse(
            any(
                item["kind"] == "post_stop_latency_target_missed"
                for item in report["alerts"]
            )
        )

        events.extend(
            [
                event(
                    "startup_baseline",
                    "2026-08-01T00:02:00Z",
                    version="1.2.0",
                    data={"event_code": "system.startup_baseline"},
                ),
                *completions(
                    "1.2.0",
                    2,
                    watch.MIN_POST_STOP_TARGET_SAMPLES,
                    2_000,
                ),
            ]
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        latency_alerts = [
            item
            for item in report["alerts"]
            if item["kind"] == "post_stop_latency_target_missed"
        ]
        self.assertEqual(len(latency_alerts), 1)
        self.assertEqual(latency_alerts[0]["app_version"], "1.2.0")

    def test_post_stop_latency_ignores_malformed_negative_and_out_of_range_values(
        self,
    ) -> None:
        bad_totals = [
            None,
            "420",
            True,
            -1,
            float("nan"),
            float("inf"),
            300_001,
            10**400,
        ]
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index, total in enumerate(bad_totals):
            events.append(
                event(
                    "dictation completed",
                    f"2026-08-01T00:00:{index + 1:02d}Z",
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": total,
                    },
                )
            )
        # A missing/invalid recording_id must also be ignored even with a
        # well-formed total_ms.
        events.append(
            event(
                "dictation completed",
                "2026-08-01T00:00:09Z",
                version="1.2.3",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": -1,
                    "char_count": 10,
                    "total_ms": 250,
                },
            )
        )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(cohort["post_stop_latency_sample_count"], 0)
        self.assertEqual(cohort["post_stop_latency_sample_total"], 0)
        self.assertIsNone(cohort["post_stop_latency_p50_ms"])
        self.assertIsNone(cohort["post_stop_latency_p95_ms"])

    def test_post_stop_latency_ignores_pre_baseline_and_cross_session_values(
        self,
    ) -> None:
        events = [
            # No startup_baseline has been observed yet: pre-baseline.
            event(
                "dictation completed",
                "2026-08-01T00:00:00Z",
                version="1.0.0",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": 1,
                    "char_count": 10,
                    "total_ms": 111,
                },
            ),
            event(
                "startup_baseline",
                "2026-08-01T00:00:01Z",
                version="1.0.0",
                data={"event_code": "system.startup_baseline"},
            ),
            # A batch that arrives late, stamped with the version from a
            # different (closed) session: cross-session.
            event(
                "dictation completed",
                "2026-08-01T00:00:02Z",
                version="1.1.0",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": 2,
                    "char_count": 10,
                    "total_ms": 222,
                },
            ),
            # In-session, correct version: retained.
            event(
                "dictation completed",
                "2026-08-01T00:00:03Z",
                version="1.0.0",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": 3,
                    "char_count": 10,
                    "total_ms": 333,
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohorts = {row["app_version"]: row for row in report["cohorts"]}
        self.assertEqual(cohorts["1.0.0"]["post_stop_latency_sample_count"], 1)
        self.assertEqual(cohorts["1.0.0"]["post_stop_latency_p50_ms"], 333)
        self.assertEqual(cohorts["1.1.0"]["post_stop_latency_sample_count"], 0)

    def test_post_stop_latency_ignores_empty_completions(self) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
            event(
                "dictation completed",
                "2026-08-01T00:00:01Z",
                version="1.2.3",
                data={
                    "event_code": "pipeline.dictation_completed",
                    "recording_id": 1,
                    "char_count": 0,
                    "total_ms": 80,
                },
            ),
        ]
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        self.assertEqual(report["cohorts"][0]["post_stop_latency_sample_count"], 0)

    def press_to_paste_report(self, values: list[int]) -> dict:
        """Cohort of eligible press-to-paste completions, oldest first."""
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        for index, value in enumerate(values):
            events.append(
                event(
                    "dictation completed",
                    "2026-08-01T%02d:%02d:%02dZ"
                    % (index // 3600, (index // 60) % 60, index % 60),
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": 150,
                        "audio_secs": 5,
                        "release_to_paste_ms": value,
                        "default_model": True,
                        "auto_paste_posted": True,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            return watch.build_report(root)["cohorts"][0]

    def test_press_to_paste_p95_boundary_is_exactly_two_seconds(self) -> None:
        # Nearest rank over 20 samples makes the 19th value the p95; the
        # slowest sample alone can never decide it.
        self.assertEqual(watch.MIN_POST_STOP_TARGET_SAMPLES, 20)
        within = self.press_to_paste_report([200] * 18 + [1_999, 300_000])
        self.assertEqual(within["press_to_paste_p50_ms"], 200)
        self.assertEqual(within["press_to_paste_p95_ms"], 1_999)
        self.assertEqual(within["press_to_paste_verdict"], "met")

        at_limit = self.press_to_paste_report([200] * 18 + [2_000, 300_000])
        self.assertEqual(at_limit["press_to_paste_p95_ms"], 2_000)
        # p95 must be strictly below 2,000 ms.
        self.assertEqual(at_limit["press_to_paste_verdict"], "missed")

        # The p50 boundary is strict the same way (the 10th of 20 values).
        p50_in = self.press_to_paste_report([999] * 10 + [1_000] * 10)
        self.assertEqual(p50_in["press_to_paste_p50_ms"], 999)
        self.assertEqual(p50_in["press_to_paste_verdict"], "met")
        p50_out = self.press_to_paste_report([999] * 9 + [1_000] * 11)
        self.assertEqual(p50_out["press_to_paste_p50_ms"], 1_000)
        self.assertEqual(p50_out["press_to_paste_verdict"], "missed")

    def test_press_to_paste_samples_keep_the_newest_and_report_truncation(
        self,
    ) -> None:
        cap = watch.MAX_PRESS_TO_PASTE_SAMPLES
        self.assertEqual(cap, 500)
        # Thirty slow oldest samples are 5.7% of the 530 total: kept, they
        # would put the p95 at 5,000 ms. The cap retains only the newest 500.
        capped = self.press_to_paste_report([5_000] * 30 + [100] * cap)
        self.assertEqual(capped["press_to_paste_sample_count"], cap)
        self.assertEqual(capped["press_to_paste_sample_total"], cap + 30)
        self.assertTrue(capped["press_to_paste_samples_truncated"])
        self.assertEqual(capped["press_to_paste_p95_ms"], 100)
        self.assertEqual(capped["press_to_paste_verdict"], "met")

        exact = self.press_to_paste_report([100] * cap)
        self.assertEqual(exact["press_to_paste_sample_count"], cap)
        self.assertEqual(exact["press_to_paste_sample_total"], cap)
        self.assertFalse(exact["press_to_paste_samples_truncated"])

    def test_post_stop_latency_samples_are_bounded_and_report_truncation(
        self,
    ) -> None:
        events = [
            event(
                "startup_baseline",
                "2026-08-01T00:00:00Z",
                version="1.2.3",
                data={"event_code": "system.startup_baseline"},
            ),
        ]
        total_events = watch.MAX_POST_STOP_LATENCY_SAMPLES + 10
        for index in range(total_events):
            hour = index // 3600
            minute = (index // 60) % 60
            second = index % 60
            events.append(
                event(
                    "dictation completed",
                    "2026-08-01T%02d:%02d:%02dZ" % (hour, minute, second),
                    version="1.2.3",
                    data={
                        "event_code": "pipeline.dictation_completed",
                        "recording_id": index + 1,
                        "char_count": 10,
                        "total_ms": index,
                        "audio_secs": 5,
                    },
                )
            )
        with tempfile.TemporaryDirectory() as root:
            self.write_install(root, "12345678-abcd", events)
            report = watch.build_report(root)

        cohort = report["cohorts"][0]
        self.assertEqual(
            cohort["post_stop_latency_sample_count"],
            watch.MAX_POST_STOP_LATENCY_SAMPLES,
        )
        self.assertEqual(
            cohort["post_stop_latency_sample_total"], total_events
        )
        self.assertTrue(cohort["post_stop_latency_samples_truncated"])
        self.assertEqual(
            cohort["post_stop_target_sample_count"],
            watch.MAX_POST_STOP_TARGET_SAMPLES,
        )
        self.assertEqual(cohort["post_stop_target_sample_total"], total_events)
        self.assertTrue(cohort["post_stop_target_samples_truncated"])


if __name__ == "__main__":
    unittest.main()
