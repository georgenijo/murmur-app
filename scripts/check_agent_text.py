#!/usr/bin/env python3
"""Checks that replace agent-facing prose with enforcement.

Each check stands in for a rule that used to live only in CLAUDE.md or a doc:

* the root instructions stay a short file that `AGENTS.md` links to (a budget, so rules
  move into checks instead of growing the prose back);
* every repository path the agent-facing text names exists (stale paths were the most
  common defect the audit found: a skill loading a prompt that no longer existed, a
  prompt naming an archived doc);
* the rdev keyboard listener runs only after `set_is_main_thread(false)` in the same
  function (macOS TIS/TSM crashes otherwise);
* `dictation-core` stays a pure crate: no dependencies and `#![forbid(unsafe_code)]`.

`tests/test_agent_text.py` runs these against the repository in CI.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# The root instructions hold only judgment calls no check can make. Anything enforceable
# belongs in a test or lint, not here; raise the budget only with that argument in review.
ROOT_INSTRUCTIONS_BUDGET = 2_000

FENCE = re.compile(r"^(```|~~~)")
LINK = re.compile(r"\]\(([^)\s]+)\)")
CODE = re.compile(r"`([^`\n]+)`")
PATHLIKE = re.compile(r"^\.?[\w-]+(?:/[\w.*-]+)+/?$|^[\w-]+\.(?:md|py|rs|ts|tsx|json|toml|yml|sh)$")


def agent_text_files(root: Path) -> list[Path]:
    """The markdown an agent loads as instructions: the root file and repo skills and prompts."""
    files = [root / "CLAUDE.md"]
    files += sorted((root / ".claude" / "skills").glob("*/SKILL.md"))
    files += sorted((root / "prompts").glob("*.md"))
    return [f for f in files if f.is_file()]


def _prose_lines(text: str):
    fenced = False
    for number, line in enumerate(text.splitlines(), 1):
        if FENCE.match(line.strip()):
            fenced = not fenced
            continue
        if not fenced:
            yield number, line


def missing_paths(root: Path, path: Path) -> list[str]:
    """Links and backticked repository paths in `path` that do not exist."""
    problems = []
    tops = {p.name for p in root.iterdir()}
    for number, line in _prose_lines(path.read_text()):
        candidates = []
        for target in LINK.findall(line):
            if re.match(r"^[a-z]+:", target) or target.startswith("#"):
                continue
            candidates.append((target.split("#")[0], path.parent))
        for token in CODE.findall(line):
            token = token.strip()
            if PATHLIKE.match(token) and token.split("/")[0] in tops:
                candidates.append((token, root))
        for target, base in candidates:
            if not target:
                continue
            resolved = base / target
            exists = any(resolved.parent.glob(resolved.name)) if "*" in target else resolved.exists()
            if not exists:
                problems.append(f"{path.relative_to(root)}:{number}: `{target}` does not exist")
    return problems


def root_instruction_problems(root: Path) -> list[str]:
    problems = []
    claude, agents = root / "CLAUDE.md", root / "AGENTS.md"
    if not (agents.is_symlink() and agents.resolve() == claude.resolve()):
        problems.append("AGENTS.md must be a symlink to CLAUDE.md, so every agent reads one file")
    size = len(claude.read_bytes()) if claude.exists() else 0
    if size > ROOT_INSTRUCTIONS_BUDGET:
        problems.append(
            f"CLAUDE.md is {size} bytes, over the {ROOT_INSTRUCTIONS_BUDGET}-byte budget: "
            "turn the new rule into a check instead of prose"
        )
    for path in agent_text_files(root):
        problems += missing_paths(root, path)
    return problems


RDEV_IMPORT = re.compile(r"use\s+rdev::(?:\{[^}]*\b(listen|grab)\b[^}]*\}|(listen|grab)\b)")
FN_START = re.compile(r"^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+\w+")


def rdev_listener_problems(root: Path) -> list[str]:
    """Every rdev `listen`/`grab` call follows `set_is_main_thread(false)` in its function."""
    problems = []
    for path in sorted((root / "app/src-tauri/src").rglob("*.rs")):
        text = path.read_text()
        imported = {m.group(1) or m.group(2) for m in RDEV_IMPORT.finditer(text)}
        names = "|".join(sorted(imported))
        call = re.compile(
            rf"\brdev::(?:listen|grab)\s*\(" + (rf"|(?<![\w:.])(?:{names})\s*\(" if names else "")
        )
        lines = text.splitlines()
        for index, line in enumerate(lines):
            code = line.split("//", 1)[0]
            if not call.search(code) or FN_START.match(line):
                continue
            indent = len(line) - len(line.lstrip())
            start = 0
            for back in range(index - 1, -1, -1):
                fn = FN_START.match(lines[back])
                if fn and len(fn.group(1)) < indent:
                    start = back
                    break
            body = "\n".join(l.split("//", 1)[0] for l in lines[start:index])
            if "set_is_main_thread(false)" not in body:
                problems.append(
                    f"{path.relative_to(root)}:{index + 1}: rdev listener without a prior "
                    "`set_is_main_thread(false)` in the same function (macOS TIS/TSM crash)"
                )
    return problems


def dictation_core_problems(root: Path) -> list[str]:
    crate = root / "app/src-tauri/crates/dictation-core"
    problems = []
    manifest = (crate / "Cargo.toml").read_text()
    deps = re.search(r"^\[dependencies\]\n(?P<body>(?:(?!\[).*\n?)*)", manifest, re.MULTILINE)
    if deps and any(l.strip() and not l.strip().startswith("#") for l in deps.group("body").splitlines()):
        problems.append("dictation-core must have no dependencies: it is the pure, I/O-free core")
    if "#![forbid(unsafe_code)]" not in (crate / "src/lib.rs").read_text():
        problems.append("dictation-core/src/lib.rs must keep #![forbid(unsafe_code)]")
    return problems


def main(root: Path = ROOT) -> int:
    problems = root_instruction_problems(root) + rdev_listener_problems(root) + dictation_core_problems(root)
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
