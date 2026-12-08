from datetime import datetime, timezone
import unittest

from scripts.prune_github_caches import main_cache_family, select_caches_to_delete


NOW = datetime(2026, 12, 8, 12, 0, 0, tzinfo=timezone.utc)


def make_cache(
    cache_id: int,
    key: str,
    *,
    ref: str = "refs/heads/main",
    size: int = 100_000_000,
    created: str = "2026-12-06T08:00:00Z",
    accessed: str | None = None,
) -> dict:
    return {
        "id": cache_id,
        "key": key,
        "ref": ref,
        "size_in_bytes": size,
        "created_at": created,
        "last_accessed_at": accessed or created,
    }


class PruneGithubCachesTests(unittest.TestCase):
    def test_keeps_newest_main_cache_per_family_and_prunes_older_idle_entries(self) -> None:
        caches = [
            make_cache(
                1,
                "v0-rust-macos-release-v2-Darwin-arm64-876f0bc0-eb911f93",
                size=1_310_000_000,
                created="2026-12-06T16:22:00Z",
                accessed="2026-12-07T08:11:00Z",
            ),
            make_cache(
                2,
                "v0-rust-macos-release-v2-rust-1.96.0-abc12345-Darwin-arm64",
                size=1_310_000_000,
                created="2026-12-08T00:47:00Z",
                accessed="2026-12-08T00:47:00Z",
            ),
            # Recently accessed superseded cache must be protected for min_age_seconds.
            make_cache(
                3,
                "v0-rust-macos-release-v2-rust-1.96.0-old11111-Darwin-arm64",
                size=1_310_000_000,
                created="2026-12-07T08:00:00Z",
                accessed="2026-12-08T11:45:00Z",
            ),
        ]
        decisions = select_caches_to_delete(
            caches, active_branches={"main"}, open_pr_numbers=set(), now=NOW
        )
        self.assertEqual([d.cache_id for d in decisions], [1])
        self.assertIn("rust-macos-release-v2", decisions[0].reason)

    def test_prunes_closed_pr_deleted_branch_and_legacy_prefixes_only_when_old(self) -> None:
        caches = [
            make_cache(10, "v0-rust-rust-macos-Darwin-arm64-old", created="2026-12-06T09:00:00Z"),
            make_cache(11, "v0-rust-rust-1.96.0-v1-abc-rust-linux-Linux-x64", created="2026-12-08T11:50:00Z"),
            make_cache(12, "any-key", ref="refs/pull/1297/merge", created="2026-12-06T08:00:00Z"),
            make_cache(13, "any-key", ref="refs/pull/1400/merge", created="2026-12-06T08:00:00Z"),
            make_cache(14, "any-key", ref="refs/heads/deleted-branch", created="2026-12-06T08:00:00Z"),
            make_cache(15, "any-key", ref="refs/heads/active-branch", created="2026-12-06T08:00:00Z"),
        ]
        decisions = select_caches_to_delete(
            caches,
            active_branches={"main", "active-branch"},
            open_pr_numbers={1400},
            now=NOW,
        )
        self.assertEqual({d.cache_id for d in decisions}, {10, 12, 14})

    def test_unknown_main_cache_families_are_never_deleted(self) -> None:
        caches = [
            make_cache(20, "custom-experiment-a", created="2026-12-05T00:00:00Z"),
            make_cache(21, "custom-experiment-b", created="2026-12-06T00:00:00Z"),
        ]
        decisions = select_caches_to_delete(
            caches, active_branches={"main"}, open_pr_numbers=set(), now=NOW
        )
        self.assertEqual(decisions, [])

    def test_sherpa_targets_stay_separate_families(self) -> None:
        self.assertEqual(
            main_cache_family("sherpa-onnx-1.13.3-linux-x64-static"),
            "sherpa-onnx-linux-x64-static",
        )
        self.assertEqual(
            main_cache_family("sherpa-onnx-1.13.3-osx-arm64-static"),
            "sherpa-onnx-osx-arm64-static",
        )
        caches = [
            make_cache(30, "sherpa-onnx-1.13.3-linux-x64-static"),
            make_cache(31, "sherpa-onnx-1.13.3-osx-arm64-static"),
        ]
        decisions = select_caches_to_delete(
            caches, active_branches={"main"}, open_pr_numbers=set(), now=NOW
        )
        self.assertEqual(decisions, [])


if __name__ == "__main__":
    unittest.main()
