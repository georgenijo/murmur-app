"""Group recurring transcription errors from local JSON and print counts only."""

from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass
from itertools import groupby
import json
from pathlib import Path
import sys
from typing import Iterator
import unicodedata

from scripts.murmur_accuracy import align_words


OPERATIONS = ("substitution", "insertion", "deletion")
MIN_PAIRS = 2
MAX_ALIGNMENT_CELLS = 1_000_000


class AnalysisError(ValueError):
    """An input error safe to print without interpolating private data."""


@dataclass(frozen=True)
class Pattern:
    kind: str
    reference: tuple[str, ...]
    hypothesis: tuple[str, ...]


@dataclass
class Counts:
    occurrences: int = 0
    pairs: int = 0
    edits: int = 0


def words(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFC", text.casefold()).replace("’", "'")
    result: list[str] = []
    current: list[str] = []
    for index, char in enumerate(normalized):
        if char.isalnum() or (current and unicodedata.category(char).startswith("M")):
            current.append(char)
        elif char == "'" and current and normalized[index + 1 : index + 2].isalnum():
            current.append(char)
        elif current:
            result.append("".join(current))
            current.clear()
    if current:
        result.append("".join(current))
    return result


def changes(reference: list[str], hypothesis: list[str]) -> Iterator[tuple[Pattern, int]]:
    if (len(reference) + 1) * (len(hypothesis) + 1) > MAX_ALIGNMENT_CELLS:
        raise AnalysisError("a pair exceeds the alignment limit; split it into shorter aligned segments")
    columns = (
        (reference[i] if i is not None else None, hypothesis[j] if j is not None else None)
        for i, j in align_words(reference, hypothesis)
    )
    for equal, span in groupby(columns, key=lambda column: column[0] == column[1]):
        if equal:
            continue
        expected_words: list[str] = []
        actual_words: list[str] = []
        edits = 0
        for expected, actual in span:
            edits += 1
            before = () if expected is None else (expected,)
            after = () if actual is None else (actual,)
            expected_words.extend(before)
            actual_words.extend(after)
            kind = "substitution"
            if not before:
                kind = "insertion"
            elif not after:
                kind = "deletion"
            yield Pattern(kind, before, after), 1
        if edits > 1:
            yield Pattern("phrase", tuple(expected_words), tuple(actual_words)), edits


def ratio(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def summarize_group(groups: dict[Pattern, Counts], total_edits: int, top: int) -> dict:
    recurring = sorted(
        (counts for counts in groups.values() if counts.pairs >= MIN_PAIRS),
        key=lambda counts: (counts.edits, counts.pairs, counts.occurrences),
        reverse=True,
    )
    recurring_edits = sum(counts.edits for counts in recurring)
    return {
        "occurrences": sum(counts.occurrences for counts in groups.values()),
        "wordEdits": sum(counts.edits for counts in groups.values()),
        "recurringPatterns": len(recurring),
        "recurringWordEdits": recurring_edits,
        "recurringShareOfAllWordEdits": ratio(recurring_edits, total_edits),
        "topShareOfAllWordEdits": ratio(sum(counts.edits for counts in recurring[:top]), total_edits),
        "topPatterns": [
            {"occurrences": counts.occurrences, "supportingPairs": counts.pairs, "wordEdits": counts.edits}
            for counts in recurring[:top]
        ],
    }


def summarize_pairs(pairs: object, hypothesis_field: str, top: int) -> dict:
    if not isinstance(pairs, list) or not pairs:
        raise AnalysisError("expected a nonempty list of labeled pairs")
    groups: dict[str, dict[Pattern, Counts]] = {kind: defaultdict(Counts) for kind in (*OPERATIONS, "phrase")}
    reference_words = total_edits = 0
    for pair in pairs:
        if not isinstance(pair, dict):
            raise AnalysisError("each pair must be a JSON object")
        reference, hypothesis = pair.get("reference"), pair.get(hypothesis_field)
        if not isinstance(reference, str) or not isinstance(hypothesis, str):
            raise AnalysisError("each pair needs a text reference and hypothesis for the selected stage")
        expected, actual = words(reference), words(hypothesis)
        reference_words += len(expected)
        seen: set[Pattern] = set()
        for pattern, edits in changes(expected, actual):
            counts = groups[pattern.kind][pattern]
            counts.edits += edits
            counts.occurrences += 1
            if pattern not in seen:
                counts.pairs += 1
                seen.add(pattern)
            if pattern.kind != "phrase":
                total_edits += edits
    summaries = {kind: summarize_group(group, total_edits, top) for kind, group in groups.items()}
    recurring_edits = sum(summaries[kind]["recurringWordEdits"] for kind in OPERATIONS)
    return {
        "pairs": len(pairs),
        "referenceWords": reference_words,
        "wordEdits": total_edits,
        "wordErrorRate": ratio(total_edits, reference_words),
        "recurringWordEdits": recurring_edits,
        "recurringWordEditShare": ratio(recurring_edits, total_edits),
        "groups": summaries,
    }


def analyze(data: object, stage: str, top: int) -> dict:
    if not isinstance(data, dict):
        raise AnalysisError("expected a labeled-pair or benchmark report object")
    summary = {"schemaVersion": 1, "minimumSupportingPairs": MIN_PAIRS, "topPatternLimit": top}
    if "pairs" in data:
        if stage != "raw":
            raise AnalysisError("stage selection applies to benchmark reports")
        return {**summary, **summarize_pairs(data["pairs"], "hypothesis", top)}

    results = data.get("results")
    if not isinstance(results, list) or not results:
        raise AnalysisError("expected labeled pairs or a benchmark report with results")
    field = "transcript" if stage == "raw" else "deliveredTranscript"
    models, skipped = [], 0
    for index, result in enumerate(results, start=1):
        if not isinstance(result, dict):
            raise AnalysisError("each benchmark result must be a JSON object")
        if result.get("error"):
            skipped += 1
            continue
        models.append({"modelIndex": index, **summarize_pairs(result.get("fixtures"), field, top)})
    return {**summary, "stage": stage, "skippedModels": skipped, "models": models}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="local benchmark report or JSON object with labeled pairs")
    parser.add_argument("--stage", choices=("raw", "delivered"), default="raw", help="benchmark stage to analyze")
    parser.add_argument("--top", type=int, default=5, help="maximum recurring patterns per group")
    args = parser.parse_args()
    if args.top < 1:
        parser.error("--top must be positive")
    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
        summary = analyze(data, args.stage, args.top)
    except AnalysisError as error:
        print(f"murmur-error-analysis: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, RecursionError):
        print("murmur-error-analysis: could not read valid UTF-8 JSON input", file=sys.stderr)
        return 1
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
