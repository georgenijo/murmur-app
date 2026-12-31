from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import wave

from scripts import retained_benchmark as bench

SECRET = "zanzibar"


def add_clip(store: Path, name: str, seconds: float = 3.0, language: str = "en", reference: str | None = None) -> None:
    store.mkdir(parents=True, exist_ok=True)
    with wave.open(str(store / f"{name}.wav"), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16_000)
        handle.writeframes(b"\x01\x00" * int(seconds * 16_000))
    (store / f"{name}.json").write_text(json.dumps({"text": f"{SECRET} draft", "language": language}))
    if reference is not None:
        clip = next(c for c in bench.load_clips(store) if c.name == name)
        bench.save_reference(clip, reference, saw_draft=False)


def fake_raw(corpus: Path, errors: dict[str, int]) -> dict:
    """What the headless harness reports for the corpus it was handed."""
    recordings = json.loads((corpus / "manifest.json").read_text())["recordings"]
    return {"results": [
        {
            "modelName": model,
            "realtimeFactor": 0.05,
            "fixtures": [
                {
                    "fixtureId": r["promptId"],
                    "reference": r["reference"],
                    "transcript": r["reference"],
                    "deliveredTranscript": r["reference"],
                    "normalizedWordErrors": wrong,
                    "deliveredNormalizedWordErrors": wrong,
                    "normalizedReferenceWords": len(r["reference"].split()),
                }
                for r in recordings
            ],
        }
        for model, wrong in errors.items()
    ]}


class Base(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.store, self.state = self.root / "store", self.root / "state"

    def cli(self, *args: str, answers: list[str] | None = None) -> tuple[int, str]:
        printed: list[str] = []
        with (
            mock.patch("builtins.print", lambda *a, **k: printed.append(" ".join(map(str, a)))),
            mock.patch("builtins.input", side_effect=answers or []),
            mock.patch.object(bench, "play"),
            mock.patch.object(sys, "stdin", mock.Mock(isatty=lambda: answers is not None)),
        ):
            code = bench.main(["--store", str(self.store), "--state", str(self.state), *args])
        return code, "\n".join(printed)

    def opt_in(self) -> None:
        self.assertEqual(self.cli("opt-in", answers=["yes"])[0], 0)

    def saved(self) -> dict:
        return json.loads((self.state / "state.json").read_text())


class ConsentTests(Base):
    def test_nothing_is_read_or_written_before_a_person_opts_in(self) -> None:
        add_clip(self.store, "1-1")
        for command in ("status", "run", "opt-out"):
            self.assertEqual(self.cli(command)[0], 1)
        self.assertEqual(self.cli("opt-in")[0], 1)  # no terminal
        self.assertEqual(self.cli("opt-in", answers=["no"])[0], 1)
        self.assertFalse(self.state.exists())

    def test_kept_clips_do_not_count_until_someone_writes_a_reference(self) -> None:
        for number in range(3):
            add_clip(self.store, f"{number}-1")
        self.opt_in()
        status = json.loads(self.cli("status")[1])
        self.assertEqual((status["keptClips"], status["withReference"]), (3, 0))
        self.assertEqual(self.cli("review")[0], 1)  # no terminal

    def test_review_records_whether_the_draft_was_seen(self) -> None:
        for number in range(4):
            add_clip(self.store, f"{number}-1")
        self.opt_in()
        self.cli("review", answers=["what I said", "/d", "", "/x", "/s"])
        clips = bench.load_clips(self.store)
        self.assertEqual(
            sorted((c.reference, c.saw_draft) for c in clips if c.reference),
            [("what I said", False), (f"{SECRET} draft", True)],
        )
        self.assertEqual(len(self.saved()["excluded"]), 1)
        self.assertNotIn(SECRET, (self.state / "state.json").read_text())

    def test_opt_out_erases_references_and_reports_but_not_recordings(self) -> None:
        add_clip(self.store, "1-1", reference="hello there")
        self.opt_in()
        (self.state / "reports").mkdir()
        (self.state / "reports" / "old.json").write_text("{}")
        self.assertEqual(self.cli("opt-out")[0], 0)
        self.assertEqual(sorted(p.name for p in self.store.iterdir()), ["1-1.json", "1-1.wav"])
        self.assertEqual([p.name for p in self.state.iterdir()], ["lock"])


class ReferenceTests(Base):
    def test_references_are_private_and_tied_to_their_audio(self) -> None:
        add_clip(self.store, "1-1", reference="hello there")
        path = self.store / "1-1.reference"
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(bench.load_clips(self.store)[0].reference, "hello there")
        add_clip(self.store, "1-1", seconds=4)  # different audio, same name
        self.assertIsNone(bench.load_clips(self.store)[0].reference)

    def test_a_deleted_recording_takes_its_reference_and_split_with_it(self) -> None:
        add_clip(self.store, "1-1", reference="hello there")
        self.opt_in()
        self.cli("status")
        self.assertIn("1-1", self.saved()["assignments"])
        for suffix in ("wav", "json"):
            (self.store / f"1-1.{suffix}").unlink()
        (self.store / ".2-2.reference.tmp").write_text(SECRET)
        self.cli("status")
        self.assertEqual(list(self.store.iterdir()), [])
        self.assertEqual(self.saved()["assignments"], {})


class SplitTests(Base):
    def splits(self, state: dict) -> dict[str, str]:
        return {name: entry["split"] for name, entry in state["assignments"].items()}

    def test_splits_are_stratified_and_never_change_as_clips_arrive(self) -> None:
        for number in range(20):
            add_clip(self.store, f"{number}-1", seconds=3 if number % 2 else 8, reference=f"sentence number {number}")
        state = bench.new_state("personal")
        clips = bench.load_clips(self.store)
        bench.assign_splits(state, clips[:9])
        before = self.splits(state)
        bench.assign_splits(state, clips)
        after = self.splits(state)
        self.assertEqual(before, {name: after[name] for name in before})
        for parity in (0, 1):
            held = [after[f"{n}-1"] for n in range(20) if n % 2 == parity].count("holdout")
            self.assertEqual(held, 3)

    def test_the_same_words_never_land_in_both_splits(self) -> None:
        for number in range(30):
            add_clip(self.store, f"{number}-1", seconds=2 + number, reference=f"Phrase, {number % 10}!" if number % 2 else f"phrase {number % 10}")
        state = bench.new_state("personal")
        bench.assign_splits(state, bench.load_clips(self.store))
        by_group: dict[str, set[str]] = {}
        for entry in state["assignments"].values():
            by_group.setdefault(entry["group"], set()).add(entry["split"])
        self.assertEqual(len(by_group), 10)
        self.assertTrue(all(len(splits) == 1 for splits in by_group.values()))

    def test_an_edit_that_joins_dev_and_holdout_text_moves_it_to_dev(self) -> None:
        for number in range(10):
            add_clip(self.store, f"{number}-1", reference=f"sentence {number}")
        state = bench.new_state("personal")
        clips = bench.load_clips(self.store)
        bench.assign_splits(state, clips)
        splits = self.splits(state)
        dev = next(c for c in clips if splits[c.name] == "dev")
        held = next(c for c in clips if splits[c.name] == "holdout")
        held.reference = dev.reference
        bench.assign_splits(state, clips)
        self.assertEqual({self.splits(state)[c.name] for c in (dev, held)}, {"dev"})


class RunTests(Base):
    def setUp(self) -> None:
        super().setUp()
        for number in range(40):
            seconds = 3 if number < 38 else 30  # two long clips: too few to show
            add_clip(self.store, f"{number}-1", seconds=seconds, reference=f"{SECRET} says word{number} now")
        self.opt_in()
        self.handed: list[dict] = []

    def fake(self, errors: dict[str, int]):
        def run_models(corpus: Path, raw_path: Path, models: list[str], thorough: bool) -> dict:
            self.handed.append(json.loads((corpus / "manifest.json").read_text()))
            raw = fake_raw(corpus, errors)
            raw_path.write_text(json.dumps(raw))
            return raw
        return mock.patch.object(bench, "run_models", run_models)

    def test_a_run_leaves_only_pooled_numbers(self) -> None:
        with self.fake({"model-a": 0, "model-b": 1}):
            code, printed = self.cli("run")
        self.assertEqual(code, 0)
        files = [p for p in self.state.rglob("*") if p.is_file()]
        self.assertEqual({p.suffix for p in files}, {"", ".json", ".md"})
        report = json.loads(next((self.state / "reports").glob("*.json")).read_text())
        for text in [printed, *(p.read_text() for p in (self.state / "reports").iterdir())]:
            self.assertNotIn(SECRET, text)
            self.assertNotRegex(text, r"\b\d+-1\b")
        model = report["models"][1]
        self.assertEqual(model["overall"]["deliveredWer"], 0.25)
        for cells in model["strata"].values():
            for cell in cells.values():
                self.assertGreaterEqual(cell["distinctTexts"], bench.MIN_CELL)
        self.assertEqual(report["comparisons"][0]["verdict"], "first is better")
        self.assertTrue(self.handed[0]["containsRealUserData"])

    def test_holdout_needs_named_models_and_counts_every_look(self) -> None:
        with self.fake({"model-a": 0}):
            self.assertEqual(self.cli("run", "--split", "holdout")[0], 1)
            for look in (1, 2):
                self.assertIn(f"Holdout look {look}.", self.cli("run", "--split", "holdout", "--models", "model-a")[1])
            self.assertEqual(self.cli("run")[0], 0)
        ids = [{r["promptId"] for r in manifest["recordings"]} for manifest in self.handed]
        self.assertEqual(ids[0], ids[1])
        self.assertFalse(ids[0] & ids[2])

    def test_a_failed_run_leaves_no_audio_or_transcripts(self) -> None:
        with mock.patch.object(bench, "run_models", side_effect=subprocess.CalledProcessError(1, ["cargo"])):
            self.assertEqual(self.cli("run")[0], 1)
        (self.state / "run-killed").mkdir()
        self.cli("status")
        self.assertEqual(sorted(p.name for p in self.state.iterdir()), ["lock", "state.json"])

    def test_too_few_texts_are_refused_before_any_inference(self) -> None:
        with self.fake({"model-a": 0}):
            self.assertEqual(self.cli("run", "--min-cell", "2")[0], 1)
            self.assertEqual(self.cli("run", "--min-cell", "30")[0], 1)
        self.assertEqual(self.handed, [])

    def test_a_model_that_missed_a_clip_gets_no_numbers(self) -> None:
        def partial(corpus: Path, *_: object) -> dict:
            raw = fake_raw(corpus, {"model-a": 0, "model-b": 0})
            raw["results"][0]["fixtures"].pop()
            raw["results"][1]["error"] = f"could not read {SECRET}"
            return raw
        with mock.patch.object(bench, "run_models", partial):
            _, printed = self.cli("run")
        self.assertEqual(printed.count("| did not finish |"), 2)
        self.assertNotIn(SECRET, printed)


class AggregateTests(unittest.TestCase):
    def scores(self, sizes: dict[str, int]) -> list[bench.Score]:
        return [
            bench.Score(f"{label}{n}", f"{label}{n}", {"language": label}, 0, 0, 4, bench.accuracy.PunctuationCounts(), (0, 0))
            for label, size in sizes.items() for n in range(size)
        ]

    def cells(self, **sizes: int) -> dict[str, int]:
        return {k: len(v) for k, v in bench.pooled_cells(self.scores(sizes), "language", 5).items()}

    def test_small_cells_cannot_be_recovered_by_subtraction(self) -> None:
        self.assertEqual(self.cells(en=9, de=6), {"de": 6, "en": 9})
        self.assertEqual(self.cells(en=9, de=3, fr=2), {"en": 9, "other": 5})
        self.assertEqual(self.cells(en=9, de=6, fr=1), {"en": 9, "other": 7})
        self.assertEqual(self.cells(en=9, fr=1), {})
        self.assertEqual(self.cells(en=9, other=6, fr=1), {"en": 9, "other": 7})

    def test_the_report_guard_rejects_unknown_text(self) -> None:
        bench.assert_aggregate_only({"split": "dev", "models": [{"model": "base.en"}]})
        for bad in ({"split": SECRET}, {SECRET: 1}, {"models": [SECRET]}, {"model": "two words"}):
            with self.assertRaises(bench.BenchmarkError):
                bench.assert_aggregate_only(bad)


class NetworkTests(Base):
    def test_inference_is_started_with_the_network_denied(self) -> None:
        raw = self.root / "raw.json"
        raw.write_text('{"results": []}')
        finished = subprocess.CompletedProcess([], 0, stdout="", stderr="")
        with mock.patch.object(subprocess, "run", return_value=finished) as run, mock.patch("builtins.print"):
            bench.run_models(self.root, raw, ["base.en"], False)
        build, inference = (call.args[0] for call in run.call_args_list)
        self.assertNotIn(str(self.root), " ".join(build))
        self.assertEqual(inference[:3], ["/usr/bin/sandbox-exec", "-p", bench.DENY_NETWORK])

    def test_the_speech_helper_lands_executable_beside_the_harness(self) -> None:
        raw = self.root / "raw.json"
        raw.write_text('{"results": []}')
        helper = self.root / "app/src-tauri/binaries" / bench.SPEECH_HELPER
        helper.parent.mkdir(parents=True)
        helper.write_text("helper")
        helper.chmod(0o644)  # as Git checks it out
        built = json.dumps({"executable": str(self.root / "headless_benchmark-1")})
        finished = subprocess.CompletedProcess([], 0, stdout=built, stderr="")
        with (
            mock.patch.object(bench, "REPO_ROOT", self.root),
            mock.patch.object(subprocess, "run", return_value=finished),
            mock.patch("builtins.print"),
        ):
            bench.run_models(self.root, raw, [], False)
        self.assertTrue(os.access(self.root / bench.SPEECH_HELPER, os.X_OK))

    @unittest.skipUnless(Path("/usr/bin/sandbox-exec").exists(), "macOS only")
    def test_the_sandbox_profile_blocks_connections(self) -> None:
        code = "import socket; s = socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(); socket.create_connection(s.getsockname())"
        allowed = subprocess.run([sys.executable, "-c", code], capture_output=True)
        denied = subprocess.run(["/usr/bin/sandbox-exec", "-p", bench.DENY_NETWORK, sys.executable, "-c", code], capture_output=True)
        self.assertEqual(allowed.returncode, 0)
        self.assertIn(b"PermissionError", denied.stderr)


if __name__ == "__main__":
    unittest.main()
