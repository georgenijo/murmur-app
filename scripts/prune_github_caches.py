#!/usr/bin/env python3
"""Prune superseded and orphaned GitHub Actions caches to stay under the 10 GB cap.

GitHub Actions enforces a 10 GB per-repository cache limit and LRU-evicts old
entries when exceeded. Without hygiene, dead PR/branch caches and superseded
1.3 GB Rust release caches push the repository past 10 GB and evict the active
macOS release cache, triggering ~18-minute cold release builds.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
import re
import subprocess
from typing import Any


LEGACY_RETIRED_PREFIXES = (
    "v0-rust-rust-macos-Darwin-",
    "v0-rust-rust-1.96.0-v1-",
    "linux-ui-incremental-v1-",
    "linux-apt-v1-",
)

PR_REF_RE = re.compile(r"^refs/pull/(\d+)/merge$")
BRANCH_REF_RE = re.compile(r"^refs/heads/(.+)$")
SHERPA_KEY_RE = re.compile(r"^sherpa-onnx-[^-]+-(.+)$")


@dataclass(frozen=True)
class PruneDecision:
    cache_id: int
    key: str
    ref: str
    size_bytes: int
    reason: str


def _parse_iso(timestamp: str) -> datetime:
    return datetime.fromisoformat(timestamp.replace("Z", "+00:00"))


def main_cache_family(key: str) -> str | None:
    """Group known main-branch cache keys into deduplication families.

    Unknown keys return None and are never automatically pruned on `main`.
    """
    if key.startswith("v0-rust-macos-release-v2-"):
        return "rust-macos-release-v2"
    if key.startswith("v0-rust-rust-") and "-rust-macos-" in key:
        return "rust-ci-macos"
    if key.startswith("v0-rust-rust-") and "-rust-linux-" in key:
        return "rust-ci-linux"
    if key.startswith("frontend-modules-v1-"):
        return "frontend-modules-v1"
    if key.startswith("frontend-chromium-shell-v1-"):
        return "frontend-chromium-shell-v1"
    if key.startswith("node-cache-Linux-"):
        return "node-cache-linux"
    if key.startswith("node-cache-macOS-"):
        return "node-cache-macos"
    if key.startswith("policy-ubuntu"):
        return "policy-python"
    sherpa_match = SHERPA_KEY_RE.match(key)
    if sherpa_match:
        return f"sherpa-onnx-{sherpa_match.group(1)}"
    return None


def select_caches_to_delete(
    caches: list[dict[str, Any]],
    *,
    active_branches: set[str],
    open_pr_numbers: set[int],
    now: datetime,
    min_age_seconds: int = 3600,
) -> list[PruneDecision]:
    """Return conservative cache deletion decisions.

    Rules:
    1. Retired legacy prefixes older than `min_age_seconds` are deleted.
    2. Caches scoped to closed PRs or deleted branches older than `min_age_seconds`
       are deleted.
    3. Within each known `refs/heads/main` family, the newest entry (by
       `created_at`, tie-broken by `id`) is always kept; older superseded
       entries in that same family are deleted.
    4. Unknown cache families on `refs/heads/main` and caches on active branches
       or open PRs are never deleted.
    """
    decisions: list[PruneDecision] = []
    seen_ids: set[int] = set()
    main_families: dict[str, list[dict[str, Any]]] = {}

    for cache in caches:
        cache_id = int(cache["id"])
        key = str(cache["key"])
        ref = str(cache.get("ref") or "")
        size_bytes = int(cache.get("size_in_bytes") or 0)
        created_at = _parse_iso(str(cache["created_at"]))
        last_accessed = _parse_iso(str(cache.get("last_accessed_at") or cache["created_at"]))
        age_seconds = (now - max(created_at, last_accessed)).total_seconds()

        if any(key.startswith(prefix) for prefix in LEGACY_RETIRED_PREFIXES):
            if age_seconds >= min_age_seconds:
                decisions.append(
                    PruneDecision(cache_id, key, ref, size_bytes, "retired legacy cache prefix")
                )
                seen_ids.add(cache_id)
            continue

        pr_match = PR_REF_RE.match(ref)
        if pr_match:
            pr_number = int(pr_match.group(1))
            if pr_number not in open_pr_numbers and age_seconds >= min_age_seconds:
                decisions.append(
                    PruneDecision(cache_id, key, ref, size_bytes, f"closed PR #{pr_number}")
                )
                seen_ids.add(cache_id)
            continue

        branch_match = BRANCH_REF_RE.match(ref)
        if branch_match:
            branch = branch_match.group(1)
            if branch != "main":
                if branch not in active_branches and age_seconds >= min_age_seconds:
                    decisions.append(
                        PruneDecision(cache_id, key, ref, size_bytes, f"deleted branch {branch}")
                    )
                    seen_ids.add(cache_id)
                continue

            family = main_cache_family(key)
            if family is not None:
                main_families.setdefault(family, []).append(cache)

    for family, entries in sorted(main_families.items()):
        if len(entries) <= 1:
            continue
        ordered = sorted(
            entries,
            key=lambda item: (_parse_iso(str(item["created_at"])), int(item["id"])),
            reverse=True,
        )
        for stale in ordered[1:]:
            cache_id = int(stale["id"])
            if cache_id in seen_ids:
                continue
            created_at = _parse_iso(str(stale["created_at"]))
            last_accessed = _parse_iso(str(stale.get("last_accessed_at") or stale["created_at"]))
            if (now - max(created_at, last_accessed)).total_seconds() < min_age_seconds:
                continue
            decisions.append(
                PruneDecision(
                    cache_id=cache_id,
                    key=str(stale["key"]),
                    ref=str(stale.get("ref") or ""),
                    size_bytes=int(stale.get("size_in_bytes") or 0),
                    reason=f"superseded main cache in family {family}",
                )
            )
            seen_ids.add(cache_id)

    return sorted(decisions, key=lambda item: (-item.size_bytes, item.cache_id))


def _fetch_caches(repo: str) -> list[dict[str, Any]]:
    raw = subprocess.check_output(
        ["gh", "api", "--paginate", f"repos/{repo}/actions/caches?per_page=100", "--jq", ".actions_caches[]"],
        text=True,
        timeout=60,
    )
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def _fetch_active_branches(repo: str) -> set[str]:
    raw = subprocess.check_output(
        ["gh", "api", "--paginate", f"repos/{repo}/branches?per_page=100", "--jq", ".[].name"],
        text=True,
        timeout=60,
    )
    return {line.strip() for line in raw.splitlines() if line.strip()}


def _fetch_open_pr_numbers(repo: str) -> set[int]:
    raw = subprocess.check_output(
        ["gh", "api", "--paginate", f"repos/{repo}/pulls?state=open&per_page=100", "--jq", ".[].number"],
        text=True,
        timeout=60,
    )
    return {int(line.strip()) for line in raw.splitlines() if line.strip()}


def _delete_cache(repo: str, cache_id: int) -> None:
    subprocess.run(
        ["gh", "api", "-X", "DELETE", f"repos/{repo}/actions/caches/{cache_id}"],
        check=True,
        timeout=30,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    parser.add_argument("--apply", action="store_true", help="Delete selected caches (default is dry-run)")
    parser.add_argument("--min-age-seconds", type=int, default=3600)
    args = parser.parse_args()

    repo = args.repo.strip()
    if not repo:
        raise SystemExit("ERROR: --repo or GITHUB_REPOSITORY is required")

    caches = _fetch_caches(repo)
    active_branches = _fetch_active_branches(repo)
    open_prs = _fetch_open_pr_numbers(repo)
    now = datetime.now(timezone.utc)

    total_before = sum(int(c.get("size_in_bytes") or 0) for c in caches)
    decisions = select_caches_to_delete(
        caches,
        active_branches=active_branches,
        open_pr_numbers=open_prs,
        now=now,
        min_age_seconds=args.min_age_seconds,
    )
    reclaimable = sum(d.size_bytes for d in decisions)

    mode = "APPLY" if args.apply else "DRY-RUN"
    print(
        f"[{mode}] caches={len(caches)} total={total_before / 1e9:.2f} GB "
        f"selected={len(decisions)} reclaim={reclaimable / 1e9:.2f} GB "
        f"remaining={(total_before - reclaimable) / 1e9:.2f} GB"
    )
    for decision in decisions:
        print(
            f"  - id={decision.cache_id} ({decision.size_bytes / 1e9:.2f} GB) "
            f"[{decision.reason}] ref={decision.ref} key={decision.key}"
        )
        if args.apply:
            _delete_cache(repo, decision.cache_id)

    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as handle:
            handle.write("### GitHub Actions cache hygiene\n")
            handle.write(f"- mode: `{mode.lower()}`\n")
            handle.write(f"- total before: `{total_before / 1e9:.2f} GB` ({len(caches)} caches)\n")
            handle.write(f"- reclaimed: `{reclaimable / 1e9:.2f} GB` ({len(decisions)} caches)\n")
            handle.write(f"- remaining: `{(total_before - reclaimable) / 1e9:.2f} GB`\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
