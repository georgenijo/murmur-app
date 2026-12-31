from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import murmur_error_analysis as analysis


FIXTURE = Path(__file__).with_name("fixtures") / "recurring_transcription_errors.json"


class ErrorAnalysisTests(unittest.TestCase):
    def test_labeled_edits_and_concentration(self) -> None:
        data = json.loads(FIXTURE.read_text(encoding="utf-8"))
        for index, pair in enumerate(data["pairs"]):
            with self.subTest(pair=index):
                changes = analysis.changes(analysis.words(pair["reference"]), analysis.words(pair["hypothesis"]))
                actual = [
                    [pattern.kind, list(pattern.reference), list(pattern.hypothesis), edits]
                    for pattern, edits in changes
                ]
                self.assertEqual(actual, pair["edits"])

        summary = analysis.analyze(data, "raw", top=1)
        self.assertEqual(summary["pairs"], 11)
        self.assertEqual(summary["referenceWords"], 42)
        self.assertEqual(summary["wordErrorRate"], 13 / 42)
        self.assertEqual(summary["recurringWordEdits"], 12)
        self.assertEqual(summary["recurringWordEditShare"], 12 / 13)
        groups = summary["groups"]
        self.assertEqual([groups[kind]["wordEdits"] for kind in analysis.OPERATIONS], [8, 3, 2])
        self.assertEqual(groups["substitution"]["recurringPatterns"], 3)
        self.assertEqual(groups["substitution"]["topShareOfAllWordEdits"], 4 / 13)
        self.assertEqual(groups["substitution"]["topPatterns"], [
            {"occurrences": 4, "supportingPairs": 3, "wordEdits": 4},
        ])
        self.assertEqual(groups["phrase"]["topShareOfAllWordEdits"], 4 / 13)
        self.assertEqual(groups["phrase"]["topPatterns"], [
            {"occurrences": 2, "supportingPairs": 2, "wordEdits": 4},
        ])
        self.assertEqual(groups["insertion"]["recurringWordEdits"], 2)

    def test_one_pair_cannot_make_an_error_recur(self) -> None:
        pairs = [{"reference": "queue then queue", "hypothesis": "cue then cue"}]
        summary = analysis.summarize_pairs(pairs, "hypothesis", top=5)
        self.assertEqual(summary["wordEdits"], 2)
        self.assertEqual(summary["recurringWordEditShare"], 0)
        self.assertEqual(summary["groups"]["substitution"]["topPatterns"], [])

    def test_phrase_spans_preserve_insertions_and_deletions(self) -> None:
        changes = dict(analysis.changes(
            "new moon in the sky rises".split(), "moon in the sky climbs very high".split(),
        ))
        self.assertEqual(changes[analysis.Pattern("deletion", ("new",), ())], 1)
        self.assertEqual(changes[analysis.Pattern("phrase", ("rises",), ("climbs", "very", "high"))], 3)
        changes = dict(analysis.changes(["quiet", "room"], []))
        self.assertEqual(changes[analysis.Pattern("phrase", ("quiet", "room"), ())], 2)
        changes = dict(analysis.changes([], ["quiet", "room"]))
        self.assertEqual(changes[analysis.Pattern("phrase", (), ("quiet", "room"))], 2)

    def test_unicode_and_zero_denominators(self) -> None:
        pairs = [{"reference": "Cafe\u0301’s रोशनी.", "hypothesis": "CAFÉ'S रोशनी"}]
        self.assertEqual(analysis.words(pairs[0]["reference"]), ["café's", "रोशनी"])
        summary = analysis.summarize_pairs(pairs, "hypothesis", top=5)
        self.assertEqual(summary["wordErrorRate"], 0)
        self.assertIsNone(summary["recurringWordEditShare"])
        summary = analysis.summarize_pairs([{"reference": "", "hypothesis": "extra"}], "hypothesis", top=5)
        self.assertIsNone(summary["wordErrorRate"])
        self.assertEqual(summary["groups"]["insertion"]["wordEdits"], 1)

    def test_allocation_limit(self) -> None:
        with patch.object(analysis, "MAX_ALIGNMENT_CELLS", 3):
            with self.assertRaisesRegex(analysis.AnalysisError, "alignment limit"):
                list(analysis.changes(["one"], ["two"]))

    def test_benchmark_models_do_not_share_support(self) -> None:
        fixture = {"reference": "lunar", "transcript": "liner"}
        report = {"results": [{"fixtures": [fixture]}, {"fixtures": [fixture]}]}
        summary = analysis.analyze(report, "raw", top=5)
        self.assertEqual([model["recurringWordEdits"] for model in summary["models"]], [0, 0])

    def test_benchmark_cli_uses_selected_stage_without_echoing_input(self) -> None:
        fixture = {
            "fixtureId": "privatefixture",
            "reference": "privatereference",
            "transcript": "privateraw",
            "deliveredTranscript": "privatereference",
        }
        report = {
            "corpus": {"provenance": "privateprovenance"},
            "results": [
                {"error": "privatefailure"},
                {"modelName": "privatemodel", "fixtures": [fixture, fixture]},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "privatefilename.json"
            path.write_text(json.dumps(report), encoding="utf-8")
            raw = self.run_cli(path, "--stage", "raw")
            delivered = self.run_cli(path, "--stage", "delivered")
            path.write_bytes(b"privateinvalid\xff")
            invalid = self.run_cli(path)
            path.write_text('{"pairs": [{"reference": "privateref"}]}', encoding="utf-8")
            missing = self.run_cli(path)
        for result in (raw, delivered, invalid, missing):
            self.assertNotIn("private", result.stdout + result.stderr)
        raw_summary = json.loads(raw.stdout)
        self.assertEqual(raw_summary["skippedModels"], 1)
        self.assertEqual(raw_summary["models"][0]["modelIndex"], 2)
        self.assertEqual(raw_summary["models"][0]["recurringWordEdits"], 2)
        self.assertEqual(json.loads(delivered.stdout)["models"][0]["wordEdits"], 0)
        for result in (invalid, missing):
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")

    @staticmethod
    def run_cli(path: Path, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-m", "scripts.murmur_error_analysis", str(path), *args],
            capture_output=True,
            text=True,
            check=False,
        )
