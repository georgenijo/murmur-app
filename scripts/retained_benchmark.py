#!/usr/bin/env python3
"""Local, opt-in speech benchmark over dictations the user chose to keep.

Input is the app's "Keep recordings to improve accuracy" store. Keeping a
recording is not consent to benchmark it, so this needs its own ``opt-in``, and
a clip only counts once a person has listened to it and written what Murmur
should have typed. Murmur's own text for the clip is never used as the reference by itself.

Subcommands:

* ``opt-in`` / ``opt-out`` — start, or erase every reference, split and report.
* ``review`` — listen to kept clips and type the reference text.
* ``exclude`` — never use one clip.
* ``status`` — counts only.
* ``run`` — score installed models on the ``dev`` or ``holdout`` split.
* ``fixtures`` — build a synthetic store to try all of this without recordings.

Privacy: reference text sits beside its recording (``<clip>.reference``), so the
app's 30-day expiry and "Delete recordings" erase it too. Inference runs with
the network denied. The transcripts it produces are deleted before the report is
written, and the report holds pooled numbers only. Nothing is uploaded and no
model is trained.
"""

from __future__ import annotations

import argparse
import contextlib
import dataclasses
import datetime as dt
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import random
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
from typing import Any, Callable, Iterator

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts import murmur_accuracy as accuracy  # noqa: E402

DEFAULT_STORE = accuracy.APP_SUPPORT / "com.localdictation" / "kept-recordings"
DEFAULT_STATE = accuracy.APP_SUPPORT / "Murmur Bench" / "retained"
HOLDOUT_FRACTION = 0.3
# A result pooled over fewer distinct texts than this can describe one dictation.
MIN_CELL = 5
BOOTSTRAP_ROUNDS = 2_000
SPLITS = ("dev", "holdout")
CLIP_NAME = re.compile(r"^\d+-\d+$")
MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
LANGUAGE = re.compile(r"^(?:auto|[a-z]{2,3})$")
SPEECH_HELPER = "murmur-speech-helper-aarch64-apple-darwin"
DENY_NETWORK = "(version 1)(allow default)(deny network*)"
NUMBER_WORDS = frozenset(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
    "sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety "
    "hundred thousand million billion".split()
)
DIMENSIONS = {
    "duration": ("under 5 s", "5 to 15 s", "over 15 s"),
    "pace": ("under 110 wpm", "110 to 170 wpm", "over 170 wpm"),
    "content": ("technical", "numbers", "prose"),
    "reference": ("typed blind", "typed after seeing Murmur's text"),
}


class BenchmarkError(ValueError):
    """A message that is safe to print: it never carries transcript text."""


# --- The kept-recordings store -------------------------------------------------


@dataclasses.dataclass
class Clip:
    name: str
    wav: Path
    seconds: float
    language: str
    draft: str
    reference: str | None = None
    saw_draft: bool = False

    @property
    def reference_path(self) -> Path:
        return self.wav.with_suffix(".reference")

    def strata(self) -> dict[str, str]:
        tokens = accuracy.tokenize(self.reference or "")
        words_per_minute = len(tokens) / self.seconds * 60 if self.seconds else 0
        duration, pace = DIMENSIONS["duration"], DIMENSIONS["pace"]
        if any(re.search(r"[a-z][A-Z]|[A-Z]{2}|[A-Za-z]\d|\d[A-Za-z]", t.raw) for t in tokens):
            content = "technical"
        elif any(t.norm.isdigit() or t.norm in NUMBER_WORDS for t in tokens):
            content = "numbers"
        else:
            content = "prose"
        return {
            "duration": duration[0 if self.seconds < 5 else 1 if self.seconds <= 15 else 2],
            "pace": pace[0 if words_per_minute < 110 else 1 if words_per_minute <= 170 else 2],
            "content": content,
            "reference": DIMENSIONS["reference"][int(self.saw_draft)],
            "language": self.language,
        }


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def write_private(path: Path, text: str) -> None:
    """Replace `path` atomically with a file only this user can read."""
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.unlink(missing_ok=True)
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as handle:
        handle.write(text)
    os.replace(temporary, path)


def load_clips(store: Path) -> list[Clip]:
    """Finished recordings the app kept. A reference whose audio changed is ignored."""
    clips = []
    for record_path in sorted(store.glob("*.json")) if store.is_dir() else []:
        wav = record_path.with_suffix(".wav")
        if not CLIP_NAME.match(record_path.stem) or wav.is_symlink() or not wav.is_file():
            continue
        record, info = _read_json(record_path), accuracy.wav_info(wav)
        if record is None or info is None or info[:3] != (accuracy.SAMPLE_RATE, 1, 2) or info[3] <= 0:
            continue
        language = str(record.get("language") or "").lower()
        clip = Clip(
            name=record_path.stem,
            wav=wav,
            seconds=info[3],
            language=language if LANGUAGE.match(language) else "other",
            draft=str(record.get("text") or ""),
        )
        saved = _read_json(clip.reference_path)
        if saved and saved.get("audioSha256") == accuracy._sha256(wav) and accuracy.tokenize(str(saved.get("text") or "")):
            clip.reference, clip.saw_draft = str(saved["text"]), saved.get("sawDraft") is not False
        clips.append(clip)
    return clips


def save_reference(clip: Clip, text: str, saw_draft: bool) -> None:
    text = " ".join(text.split())
    if not accuracy.tokenize(text) or len(text.encode("utf-8")) > accuracy.MAX_REFERENCE_BYTES:
        raise BenchmarkError("the reference must contain words and stay under 4,000 bytes")
    write_private(
        clip.reference_path,
        json.dumps({"schemaVersion": 1, "text": text, "sawDraft": saw_draft, "audioSha256": accuracy._sha256(clip.wav)}),
    )
    if not clip.wav.is_file():  # deleted in the app while it was being reviewed
        clip.reference_path.unlink(missing_ok=True)
        raise BenchmarkError("that recording was just deleted, so its reference was not kept")
    clip.reference, clip.saw_draft = text, saw_draft


def remove_orphan_references(store: Path) -> None:
    """Erase reference text whose recording an older app version deleted, and
    any half-written reference a killed review left."""
    if not store.is_dir():
        return
    for path in store.glob("*.reference"):
        if CLIP_NAME.match(path.stem) and not path.with_suffix(".wav").exists():
            path.unlink(missing_ok=True)
    for path in store.glob(".*.reference.tmp"):
        path.unlink(missing_ok=True)


# --- State: consent, splits, holdout ledger (never any text) --------------------


def _state_file(state_dir: Path) -> Path:
    return state_dir / "state.json"


def save_state(state_dir: Path, state: dict[str, Any]) -> None:
    write_private(_state_file(state_dir), json.dumps(state, indent=2) + "\n")


def new_state(source: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "source": source,
        "optedInOn": dt.date.today().isoformat(),
        "salt": secrets.token_hex(16),
        "assignments": {},
        "excluded": [],
        "holdoutLooks": [],
    }


def create_state(state_dir: Path, state: dict[str, Any]) -> None:
    if accuracy._inside(state_dir, REPO_ROOT):
        raise BenchmarkError("refusing to keep benchmark state inside the Git repository")
    if _state_file(state_dir).exists():
        raise BenchmarkError("already opted in; run opt-out first to start over")
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)
    save_state(state_dir, state)


@contextlib.contextmanager
def opened(args: argparse.Namespace) -> Iterator[tuple[dict[str, Any], list[Clip]]]:
    """The state and usable clips, after erasing what no longer belongs."""
    state = _read_json(_state_file(args.state))
    if state is None or state.get("schemaVersion") != 1:
        raise BenchmarkError("not opted in; run `opt-in` first (or `fixtures` to try it without recordings)")
    with (args.state / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BenchmarkError("another retained-benchmark command is running") from None
        for leftover in args.state.glob("run-*"):  # audio copies from a killed run
            shutil.rmtree(leftover, ignore_errors=True)
        remove_orphan_references(args.store)
        clips = load_clips(args.store)
        present = {clip.name for clip in clips}
        state["excluded"] = [name for name in state["excluded"] if name in present]
        clips = [clip for clip in clips if clip.name not in state["excluded"]]
        assign_splits(state, clips)
        save_state(args.state, state)
        yield state, clips


def text_group(salt: str, reference: str) -> str:
    words = " ".join(token.norm for token in accuracy.tokenize(reference))
    return hmac.new(bytes.fromhex(salt), words.encode(), hashlib.sha256).hexdigest()


def assign_splits(state: dict[str, Any], clips: list[Clip]) -> None:
    """Give every referenced clip a permanent split, balanced within each
    duration and language.

    Clips with the same words share a split, or a phrase tuned on in dev would
    be scored again in holdout. If an edited reference joins two groups, all of
    it becomes dev: dev clips may never move to holdout.
    """
    old = state["assignments"]
    current: dict[str, dict[str, str]] = {}
    groups: dict[str, list[Clip]] = {}
    for clip in clips:
        if clip.reference is not None:
            groups.setdefault(text_group(state["salt"], clip.reference), []).append(clip)
    counts: dict[str, list[int]] = {}
    fresh: list[tuple[str, str]] = []

    def stratum(members: list[Clip]) -> str:
        labels = members[0].strata()
        return f"{labels['duration']}|{labels['language']}"

    def place(group: str, split: str) -> None:
        for clip in groups[group]:
            current[clip.name] = {"group": group, "split": split}
        tally = counts.setdefault(stratum(groups[group]), [0, 0])
        tally[0] += 1
        tally[1] += split == "holdout"

    group_splits: dict[str, set[str]] = {}
    for entry in old.values():
        group_splits.setdefault(entry["group"], set()).add(entry["split"])
    for group, members in sorted(groups.items()):
        known = {old[clip.name]["split"] for clip in members if clip.name in old} | group_splits.get(group, set())
        if known:
            place(group, "dev" if "dev" in known else "holdout")
        else:
            fresh.append((stratum(members), group))
    for name, group in sorted(fresh):
        total, held = counts.get(name, [0, 0])
        place(group, "holdout" if held < int(HOLDOUT_FRACTION * (total + 1) + 0.5) else "dev")
    state["assignments"] = current


# --- Aggregation ---------------------------------------------------------------


@dataclasses.dataclass
class Score:
    """One clip under one model. Lives in memory only."""

    clip: str
    group: str
    strata: dict[str, str]
    raw_errors: int
    delivered_errors: int
    words: int
    punctuation: accuracy.PunctuationCounts
    starts: tuple[int, int]


def score_model(result: dict[str, Any], clips: list[Clip], state: dict[str, Any]) -> list[Score] | None:
    """Per-clip scores, or None when the model did not finish every clip."""
    fixtures = {f.get("fixtureId"): f for f in result.get("fixtures") or []}
    if result.get("error") or set(fixtures) != {clip.name for clip in clips}:
        return None
    scores = []
    for clip in clips:
        fixture, reference = fixtures[clip.name], clip.reference or ""
        delivered = fixture["deliveredTranscript"]
        scores.append(
            Score(
                clip=clip.name,
                group=state["assignments"][clip.name]["group"],
                strata=clip.strata(),
                raw_errors=fixture["normalizedWordErrors"],
                delivered_errors=fixture["deliveredNormalizedWordErrors"],
                words=fixture["normalizedReferenceWords"],
                punctuation=accuracy.punctuation_counts(reference, delivered),
                starts=accuracy.sentence_start_capitalization(reference, delivered),
            )
        )
    return scores


def _texts(scores: list[Score]) -> int:
    return len({score.group for score in scores})


def _rate(numerator: float, denominator: float) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def bootstrap_interval(scores: list[Score], numerator: Callable[[Score], int]) -> list[float] | None:
    """95% interval for a pooled per-word rate, resampling distinct texts."""
    totals: dict[str, list[int]] = {}
    for score in scores:
        pair = totals.setdefault(score.group, [0, 0])
        pair[0] += numerator(score)
        pair[1] += score.words
    pairs = [pair for _, pair in sorted(totals.items())]
    generator = random.Random(0)
    rates = []
    for _ in range(BOOTSTRAP_ROUNDS):
        sample = generator.choices(pairs, k=len(pairs))
        words = sum(pair[1] for pair in sample)
        if words:
            rates.append(sum(pair[0] for pair in sample) / words)
    if not rates:
        return None
    rates.sort()
    return [round(rates[int(len(rates) * 0.025)], 4), round(rates[int(len(rates) * 0.975) - 1], 4)]


def summarize(scores: list[Score]) -> dict[str, Any]:
    words = sum(score.words for score in scores)
    return {
        "clips": len(scores),
        "distinctTexts": _texts(scores),
        "referenceWords": words,
        "rawWer": _rate(sum(score.raw_errors for score in scores), words),
        "deliveredWer": _rate(sum(score.delivered_errors for score in scores), words),
        "deliveredWer95": bootstrap_interval(scores, lambda score: score.delivered_errors),
    }


def pooled_cells(scores: list[Score], dimension: str, min_cell: int) -> dict[str, list[Score]]:
    """Group by one dimension with every cell at `min_cell` distinct texts.

    Small cells merge into "other". If "other" is still small it also absorbs
    the smallest visible cell, because a single hidden cell could be recovered
    by subtracting the visible ones from the overall row.
    """
    cells: dict[str, list[Score]] = {}
    for score in scores:
        cells.setdefault(score.strata[dimension], []).append(score)
    small = [label for label, members in cells.items() if _texts(members) < min_cell]
    if not small:
        return dict(sorted(cells.items()))
    if "other" in cells and "other" not in small:  # an unrecognized language
        small.append("other")
    other = [score for label in small for score in cells.pop(label)]
    while cells and _texts(other) < min_cell:
        other += cells.pop(min(cells, key=lambda label: (_texts(cells[label]), label)))
    # Everything in one cell would only repeat the overall row.
    return {**dict(sorted(cells.items())), "other": other} if cells else {}


def compare(a: list[Score], b: list[Score]) -> dict[str, Any]:
    """Delivered WER of `a` minus `b` on the same clips."""
    b_errors = {score.clip: score.delivered_errors for score in b}

    def difference(score: Score) -> int:
        return score.delivered_errors - b_errors[score.clip]

    interval = bootstrap_interval(a, difference)
    verdict = "no clear difference"
    if interval and interval[1] < 0:
        verdict = "first is better"
    elif interval and interval[0] > 0:
        verdict = "second is better"
    words = sum(score.words for score in a)
    return {"deliveredWerDifference": _rate(sum(map(difference, a)), words), "interval95": interval, "verdict": verdict}


def build_report(
    raw: dict[str, Any], clips: list[Clip], state: dict[str, Any], split: str, min_cell: int, commit: str
) -> dict[str, Any]:
    models, finished = [], []
    for result in raw["results"]:
        name = str(result.get("modelName"))
        if not MODEL_NAME.match(name):
            raise BenchmarkError("the benchmark harness returned an invalid model name")
        scores = score_model(result, clips, state)
        if scores is None:
            models.append({"model": name, "failed": True})
            continue
        finished.append((name, scores))
        punctuation = accuracy.PunctuationCounts()
        for score in scores:
            punctuation.add(score.punctuation)
        f1 = punctuation.micro_f1()
        realtime = result.get("realtimeFactor")
        models.append(
            {
                "model": name,
                "failed": False,
                "overall": {
                    **summarize(scores),
                    "punctuationF1": None if f1 is None else round(f1, 4),
                    "sentenceCapitals": _rate(sum(s.starts[0] for s in scores), sum(s.starts[1] for s in scores)),
                    "realtimeFactor": None if realtime is None else round(float(realtime), 4),
                },
                "strata": {
                    dimension: {label: summarize(cell) for label, cell in pooled_cells(scores, dimension, min_cell).items()}
                    for dimension in (*DIMENSIONS, "language")
                },
            }
        )
    report = {
        "schemaVersion": 1,
        "source": state["source"],
        "split": split,
        "ranOn": dt.date.today().isoformat(),
        "gitCommit": commit,
        "minimumTextsPerCell": min_cell,
        "holdoutLooks": len(state["holdoutLooks"]),
        "models": models,
        "comparisons": [
            {"first": a, "second": b, **compare(a_scores, b_scores)}
            for index, (a, a_scores) in enumerate(finished)
            for b, b_scores in finished[index + 1 :]
        ],
    }
    assert_aggregate_only(report)
    return report


REPORT_KEYS = frozenset(
    "schemaVersion source split ranOn gitCommit minimumTextsPerCell holdoutLooks models comparisons model failed "
    "overall strata clips distinctTexts referenceWords rawWer deliveredWer deliveredWer95 punctuationF1 "
    "sentenceCapitals realtimeFactor first second deliveredWerDifference interval95 verdict language".split()
) | frozenset(DIMENSIONS)
REPORT_LABELS = frozenset(label for labels in DIMENSIONS.values() for label in labels) | {
    "other", "personal", "fixtures", *SPLITS, "no clear difference", "first is better", "second is better"
}


def assert_aggregate_only(report: dict[str, Any]) -> None:
    """Fail closed if a report ever gains a string outside its fixed vocabulary."""

    def check(value: Any, key: str) -> None:
        if isinstance(value, dict):
            for name, child in value.items():
                label = name in REPORT_LABELS or (key == "language" and LANGUAGE.match(name))
                if name not in REPORT_KEYS and not label:
                    raise BenchmarkError("internal error: the report has an unexpected field; nothing was written")
                check(child, name)
        elif isinstance(value, list):
            for child in value:
                check(child, key)
        elif isinstance(value, str):
            allowed = {
                "model": MODEL_NAME, "first": MODEL_NAME, "second": MODEL_NAME,
                "ranOn": re.compile(r"^\d{4}-\d\d-\d\d$"), "gitCommit": re.compile(r"^[0-9a-f]{7,40}$"),
            }.get(key)
            if not (allowed.match(value) if allowed else value in REPORT_LABELS):
                raise BenchmarkError("internal error: the report has unexpected text; nothing was written")
        elif value is not None and not isinstance(value, (bool, int, float)):
            raise BenchmarkError("internal error: the report has an unexpected value; nothing was written")

    check(report, "")


def _percent(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.1f}%"


def _interval(value: list[float] | None) -> str:
    return "n/a" if value is None else f"{value[0] * 100:.1f} to {value[1] * 100:.1f}%"


def _points(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:+.1f}"


def render(report: dict[str, Any]) -> str:
    kind = "synthetic fixtures, not real speech" if report["source"] == "fixtures" else "kept dictations"
    lines = [
        f"# Retained dictation benchmark: {report['split']}",
        "",
        f"{report['ranOn']} · {kind} · commit {report['gitCommit'][:12]} · "
        f"cells under {report['minimumTextsPerCell']} distinct texts are pooled",
    ]
    if report["split"] == "holdout":
        lines += ["", f"Holdout look {report['holdoutLooks']}. Choosing a model from these numbers uses the holdout up."]
    lines += [
        "",
        "| Model | Clips | Words | Raw WER | Delivered WER | 95% interval | Punctuation F1 | Sentence capitals | Realtime factor |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for model in report["models"]:
        if model["failed"]:
            lines.append(f"| {model['model']} | did not finish | | | | | | | |")
            continue
        row = model["overall"]
        f1, realtime = row["punctuationF1"], row["realtimeFactor"]
        lines.append(
            f"| {model['model']} | {row['clips']} | {row['referenceWords']} | {_percent(row['rawWer'])} | "
            f"{_percent(row['deliveredWer'])} | {_interval(row['deliveredWer95'])} | "
            f"{'n/a' if f1 is None else f'{f1:.3f}'} | {_percent(row['sentenceCapitals'])} | "
            f"{'n/a' if realtime is None else f'{realtime:.3f}'} |"
        )
    for comparison in report["comparisons"]:
        lines += [
            "",
            f"{comparison['first']} minus {comparison['second']}: {_points(comparison['deliveredWerDifference'])} points of "
            f"delivered WER (95% interval {' to '.join(map(_points, comparison['interval95'] or [None]))}), "
            f"{comparison['verdict']}.",
        ]
    lines += ["", "| Model | Stratum | Cell | Clips | Words | Delivered WER | 95% interval |", "|---|---|---|---|---|---|---|"]
    for model in report["models"]:
        for dimension, cells in model.get("strata", {}).items():
            for label, row in cells.items():
                lines.append(
                    f"| {model['model']} | {dimension} | {label} | {row['clips']} | {row['referenceWords']} | "
                    f"{_percent(row['deliveredWer'])} | {_interval(row['deliveredWer95'])} |"
                )
    return "\n".join(lines) + "\n"


# --- Running the models --------------------------------------------------------


def place_speech_helper(executable: Path) -> None:
    """Cohere runs in a helper that Murmur looks for beside its own executable.
    Git stores that helper without its execute bit."""
    helper = REPO_ROOT / "app" / "src-tauri" / "binaries" / SPEECH_HELPER
    if helper.is_file():
        beside = executable.with_name(SPEECH_HELPER)
        shutil.copyfile(helper, beside)
        beside.chmod(0o755)


def run_models(corpus: Path, raw_path: Path, models: list[str], thorough: bool) -> dict[str, Any]:
    """Build the existing headless harness, then run it with the network denied.
    The build happens first and separately, so it never sees the corpus."""
    tauri = REPO_ROOT / "app" / "src-tauri"
    build = subprocess.run(
        ["cargo", "test", "--release", "--features", "internal-benchmark", "--test", "headless_benchmark",
         "--no-run", "--message-format=json-render-diagnostics"],
        cwd=tauri, check=True, stdout=subprocess.PIPE, text=True,
    )
    for line in build.stdout.splitlines():
        executable = json.loads(line).get("executable") if line.startswith("{") else None
        if executable and Path(executable).name.startswith("headless_benchmark-"):
            place_speech_helper(Path(executable))
    command = [
        "/usr/bin/sandbox-exec", "-p", DENY_NETWORK,
        sys.executable, str(REPO_ROOT / "scripts" / "murmur_bench.py"), "run",
        "--corpus", "accuracy", "--corpus-dir", str(corpus), "--output", str(raw_path),
        "--preset", "thorough" if thorough else "standard",
    ]
    if models:
        command += ["--models", ",".join(models)]
    print("Running the models with the network denied...", flush=True)
    # Its stdout only names the raw report, which is about to be deleted.
    result = subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, errors="replace",
                            env={**os.environ, "CARGO_NET_OFFLINE": "true"})
    if result.returncode:
        useful = [line for line in result.stderr.splitlines() if not line.startswith("whisper_")]
        print("\n".join(useful[-15:]), file=sys.stderr)
        raise BenchmarkError("the benchmark harness failed; no report was written")
    return json.loads(raw_path.read_text(encoding="utf-8"))


def write_corpus(out: Path, clips: list[Clip], personal: bool) -> None:
    """A throwaway `accuracy-v1` corpus, the format the harness already verifies."""
    accuracy.prepare_output_dir(out)
    entries = []
    for number, clip in enumerate(clips, start=1):
        destination = out / "audio" / f"{clip.name}.wav"
        shutil.copyfile(clip.wav, destination)
        entries.append(
            accuracy._entry(number, clip.name, "Retained dictation", clip.reference or "", destination.name,
                            destination, clip.seconds, [], dt.date.today().isoformat())
        )
    # These are the harness's two provenance names: human-corrected or synthetic.
    accuracy.write_manifest(out, "corrected-history-export" if personal else "synthetic-say", personal, entries)


def run_command(args: argparse.Namespace) -> int:
    models = [name.strip() for name in (args.models or "").split(",") if name.strip()]
    if not all(MODEL_NAME.match(name) for name in models):
        raise BenchmarkError("--models must be comma-separated model IDs")
    if args.min_cell < MIN_CELL:
        raise BenchmarkError(f"--min-cell cannot go below {MIN_CELL}")
    if args.split == "holdout" and not models:
        raise BenchmarkError("holdout needs --models: name the ones you already chose on dev")
    with opened(args) as (state, clips):
        chosen = [c for c in clips if c.name in state["assignments"] and state["assignments"][c.name]["split"] == args.split]
        texts = len({state["assignments"][clip.name]["group"] for clip in chosen})
        if texts < args.min_cell:
            raise BenchmarkError(
                f"the {args.split} split has {texts} distinct texts and needs {args.min_cell}; review more clips"
            )
        commit = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, check=True, capture_output=True, text=True
        ).stdout.strip()
        with tempfile.TemporaryDirectory(prefix="run-", dir=args.state) as scratch:
            write_corpus(Path(scratch) / "corpus", chosen, state["source"] == "personal")
            raw = run_models(Path(scratch) / "corpus", Path(scratch) / "raw.json", models, args.thorough)
        if args.split == "holdout":
            # Recorded before the numbers are shown, so a look is never missed.
            state["holdoutLooks"].append({"on": dt.date.today().isoformat(), "models": models})
            save_state(args.state, state)
        report = build_report(raw, chosen, state, args.split, args.min_cell, commit)
        reports = args.state / "reports"
        reports.mkdir(mode=0o700, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y%m%dT%H%M%S")
        output = reports / f"{stamp}-{args.split}.json"
        write_private(output, json.dumps(report, indent=2) + "\n")
        write_private(output.with_suffix(".md"), render(report))
    print("\n" + render(report))
    for model in report["models"]:
        if model["failed"]:
            print(f"To see why {model['model']} did not finish: "
                  f"python3 scripts/murmur_bench.py run --corpus bundled --models {model['model']}")
    print(f"Report: {output}")
    return 0


# --- Consent and review --------------------------------------------------------


def require_person() -> None:
    if not sys.stdin.isatty():
        raise BenchmarkError("this step needs a person at a terminal")


def opt_in_command(args: argparse.Namespace) -> int:
    print(
        "This lets the benchmark read recordings Murmur kept on this Mac, but only the ones you\n"
        "listen to and write a reference for. Audio and text stay on this Mac, are never uploaded,\n"
        "and never train a model. Reports contain pooled numbers only. `opt-out` erases it all."
    )
    require_person()
    if input("Type yes to opt in: ").strip().lower() != "yes":
        print("Not opted in.")
        return 1
    create_state(args.state, new_state("personal"))
    print("Opted in. Next: review")
    return 0


def opt_out_command(args: argparse.Namespace) -> int:
    with opened(args):
        for path in args.store.glob("*.reference"):
            if CLIP_NAME.match(path.stem):
                path.unlink(missing_ok=True)
        shutil.rmtree(args.state / "reports", ignore_errors=True)
        _state_file(args.state).unlink()
    print("Opted out. References, splits and reports are erased; Murmur's kept recordings are untouched.")
    return 0


REVIEW_HELP = (
    "Type what Murmur should have written for this clip, then press Return.\n"
    "/r replay   /d show Murmur's text (Return then accepts it)   /s skip   /x never use   /q stop"
)


def play(clip: Clip) -> None:
    subprocess.run(["/usr/bin/afplay", str(clip.wav)], check=False)


def review_command(args: argparse.Namespace) -> int:
    require_person()
    with opened(args) as (state, clips):
        # A salted order, so stopping early still leaves an unbiased sample.
        waiting = sorted(
            (clip for clip in clips if clip.reference is None),
            key=lambda clip: hmac.new(bytes.fromhex(state["salt"]), clip.name.encode(), hashlib.sha256).digest(),
        )
        print(f"{len(waiting)} kept clips have no reference yet.")
        if waiting:
            print(REVIEW_HELP)
        done = 0
        for number, clip in enumerate(waiting, start=1):
            print(f"\nClip {number} of {len(waiting)}, {clip.seconds:.1f} s")
            play(clip)
            saw_draft = False
            while True:
                try:
                    answer = input("> ").strip()
                except EOFError:
                    answer = "/q"
                if answer == "/r":
                    play(clip)
                elif answer == "/d":
                    saw_draft = True
                    print(f"Murmur wrote: {clip.draft}")
                elif answer in ("/s", "/q"):
                    break
                elif answer == "/x":
                    state["excluded"].append(clip.name)
                    save_state(args.state, state)
                    break
                elif answer.startswith("/"):
                    print(REVIEW_HELP)
                elif answer or saw_draft:
                    try:
                        save_reference(clip, answer or clip.draft, saw_draft)
                    except BenchmarkError as error:
                        print(error)
                        if clip.wav.is_file():
                            continue
                    else:
                        done += 1
                    break
            if answer == "/q":
                break
        assign_splits(state, [clip for clip in clips if clip.name not in state["excluded"]])
        save_state(args.state, state)
    print(f"\nSaved {done} references.")
    return 0


def exclude_command(args: argparse.Namespace) -> int:
    with opened(args) as (state, clips):
        clip = next((clip for clip in clips if clip.name == args.clip), None)
        if clip is None:
            raise BenchmarkError("no usable kept clip has that name")
        clip.reference_path.unlink(missing_ok=True)
        state["excluded"].append(clip.name)
        state["assignments"].pop(clip.name, None)
        save_state(args.state, state)
    print("Excluded, and its reference is erased.")
    return 0


def status_command(args: argparse.Namespace) -> int:
    with opened(args) as (state, clips):
        splits = [entry["split"] for entry in state["assignments"].values()]
        print(json.dumps({
            "source": state["source"],
            "keptClips": len(clips),
            "withReference": len(splits),
            "excluded": len(state["excluded"]),
            **{split: splits.count(split) for split in SPLITS},
            "holdoutLooks": len(state["holdoutLooks"]),
        }, indent=2))
    return 0


# --- Synthetic fixtures ----------------------------------------------------------


def fixtures_command(args: argparse.Namespace) -> int:
    """The repository's benchmark clips plus its synthetic evaluation sentences
    spoken by `say`, laid out exactly as the app keeps dictations. Sentences that
    need a custom vocabulary or a certain app in front are left out."""
    if args.store == DEFAULT_STORE or args.state == DEFAULT_STATE:
        raise BenchmarkError("fixtures need their own --store and --state, away from real recordings")
    if args.store.exists() and any(args.store.iterdir()):
        raise BenchmarkError("the fixture --store must be empty")
    create_state(args.state, new_state("fixtures"))
    args.store.mkdir(parents=True, exist_ok=True)
    evaluation = json.loads(
        (REPO_ROOT / "app/src-tauri/eval/fixtures/deterministic/corpus-v1.json").read_text(encoding="utf-8")
    )
    recordings = [
        (path.with_suffix(".txt").read_text(encoding="utf-8"), path)
        for path in sorted((REPO_ROOT / "bench" / "audio").glob("*.wav"))
    ]
    sources = [(text, text, path) for text, path in recordings]
    sources += [
        (e["input"]["rawAsr"], e["expected"]["finalText"], None)
        for e in evaluation
        if e["provenance"]["containsRealUserData"] is False
        and e["expected"].get("finalText")
        and not {"resources", "bundleId"} & set(e.get("context") or {})
    ]
    for number, (spoken, reference, recorded) in enumerate(sources, start=1):
        wav = args.store / f"{number}-{number}.wav"
        if recorded:
            shutil.copyfile(recorded, wav)
        else:
            aiff = wav.with_suffix(".aiff")
            subprocess.run(["say", "-v", args.voice, "-o", str(aiff), spoken], check=True)
            subprocess.run(
                ["afconvert", "-f", "WAVE", "-d", f"LEI16@{accuracy.SAMPLE_RATE}", "-c", "1", str(aiff), str(wav)],
                check=True,
            )
            aiff.unlink()
        write_private(wav.with_suffix(".json"), json.dumps({"schemaVersion": 1, "language": "en", "text": ""}))
        clip = next(clip for clip in load_clips(args.store) if clip.name == wav.stem)
        save_reference(clip, reference, saw_draft=False)
    print(f"{len(sources)} synthetic clips with known text. Next: status, then run")
    return 0


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    root.add_argument("--store", type=Path, default=DEFAULT_STORE, help="kept-recordings folder")
    root.add_argument("--state", type=Path, default=DEFAULT_STATE, help="private folder for splits and reports")
    commands = root.add_subparsers(dest="command", required=True)
    commands.add_parser("opt-in", help="allow benchmarking clips you review").set_defaults(handler=opt_in_command)
    commands.add_parser("opt-out", help="erase references, splits and reports").set_defaults(handler=opt_out_command)
    commands.add_parser("review", help="listen to clips and type references").set_defaults(handler=review_command)
    commands.add_parser("status", help="show counts").set_defaults(handler=status_command)
    exclude = commands.add_parser("exclude", help="never use one clip")
    exclude.add_argument("clip", help="clip name, such as the one a failed run printed")
    exclude.set_defaults(handler=exclude_command)
    run = commands.add_parser("run", help="score installed models on one split")
    run.add_argument("--split", choices=SPLITS, default="dev")
    run.add_argument("--models", help="comma-separated model IDs (default on dev: all installed)")
    run.add_argument("--min-cell", type=int, default=MIN_CELL, help="fewest distinct texts a reported cell may hold")
    run.add_argument("--thorough", action="store_true", help="three timed passes instead of one")
    run.set_defaults(handler=run_command)
    fixtures = commands.add_parser("fixtures", help="build a synthetic store")
    fixtures.add_argument("--voice", default="Samantha")
    fixtures.set_defaults(handler=fixtures_command)
    return root


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    args.store, args.state = args.store.expanduser().resolve(), args.state.expanduser().resolve()
    try:
        return args.handler(args)
    except subprocess.CalledProcessError as error:
        print(f"retained-benchmark: {Path(error.cmd[0]).name} failed; no report was written", file=sys.stderr)
    except (BenchmarkError, OSError) as error:
        print(f"retained-benchmark: {error}", file=sys.stderr)
    except KeyboardInterrupt:
        print("\nretained-benchmark: stopped", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
