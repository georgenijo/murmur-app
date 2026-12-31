from __future__ import annotations

import json
import re

import pytest

from scripts import murmur_large_model_compare as compare


def errors(reference: str, hypothesis: str) -> tuple[int, int]:
    words, edits = compare.word_edits(reference, hypothesis)
    return compare.edit_count(edits), words


def test_word_errors_match_the_cases_the_rust_scorer_is_tested_with():
    rust = (compare.RUST / "benchmark.rs").read_text(encoding="utf-8")
    cases = re.findall(
        r'normalized_word_errors\("([^"]*)", "([^"]*)"\),\s*\((\d+), (\d+)\)', rust)
    assert len(cases) >= 5
    for reference, hypothesis, wrong, words in cases:
        assert errors(reference, hypothesis) == (int(wrong), int(words)), (reference, hypothesis)


def test_the_word_tables_match_the_rust_scorer():
    rust = (compare.RUST / "benchmark.rs").read_text(encoding="utf-8")
    joins = rust[rust.index("const COMPOUND_JOINS"):]
    pairs = re.findall(r'\("(\w+)", "(\w+)"\)', joins[:joins.index("];")])
    assert set(pairs) == compare.COMPOUNDS
    units = rust[rust.index("fn normalize_unit"):rust.index("fn cardinal_small")]
    for names, short in re.findall(r'((?:"\w+"(?: \| )?)+) => "(\w+)"', units):
        for name in re.findall(r'"(\w+)"', names):
            assert compare.normalized_words(name) == [short]


def test_edits_say_where_and_what():
    assert compare.word_edits("open the Tauri window", "open the tori window now") == (
        4, {2: "tori", 3: "+now"})
    assert compare.word_edits("one two", "") == (2, {0: "-", 1: "-"})


@pytest.mark.parametrize(
    "terms, heard, outcome",
    [
        (["useEffect"], "Move that call into useEffect.", "exact"),
        (["useEffect"], "Move that call into use effect.", "format"),
        (["useEffect"], "Move that call into use a fact.", "wrong"),
        (["useEffect"], "Move that call into", "missing"),
    ],
)
def test_term_outcomes(terms, heard, outcome):
    units = compare.reference_units("Move that call into useEffect.", terms)
    assert compare.term_outcome(units[-1][0], compare.align_units(units, heard)[-1]) == outcome


def test_exact_terms_reproduce_the_committed_vocabulary_baseline():
    read = lambda name: json.loads((compare.BENCH / name).read_text(encoding="utf-8"))
    corpus = read("developer-vocabulary.json")["cases"]
    baseline = next(arm for arm in read("developer-vocabulary-baseline.json")["arms"]
                    if arm["arm"] == "uncorrected")["exact"]
    for lane in read("developer-vocabulary-captures.json")["lanes"]:
        exact = dict.fromkeys(baseline["perfect-recognition"], 0)
        for case in corpus:
            units = compare.reference_units(case["reference"], case["terms"])
            for (text, term), heard in zip(
                    units, compare.align_units(units, lane["plain"][case["id"]])):
                exact[case["category"]] += term and heard == text
        assert exact == baseline[f"{lane['model']}/{lane['voice']}"]


def test_the_hint_list_is_the_one_the_app_uses():
    words = compare.hint_words("builtin")
    assert {"useEffect", "PostgreSQL", "macOS"} <= set(words)
    assert len({word.lower() for word in words}) == len(words)
    assert "Tauri" in compare.hint_words("user")


def run(label: str, hints: str = "none", busy: int = 3, **heard: str) -> dict:
    texts = {path.stem: path.read_text(encoding="utf-8")
             for path in (compare.BENCH / "audio").glob("*.txt") if "intended" not in path.name}
    return {
        "label": label, "corpus": "clips", "hints": hints, "otherGpuUsePercent": [0, busy],
        "peakMemoryMb": 2000.0,
        "results": [{"id": name, "text": heard.get(name, text), "distinctTexts": 1,
                     "audioSeconds": 10.0, "decodeSeconds": [0.1, 0.1, 9.0]}
                    for name, text in texts.items()],
    }


def test_either_number_style_is_right_but_the_app_score_is_kept():
    written = (compare.BENCH / "audio" / "numbers.intended.txt").read_text(encoding="utf-8")
    score = compare.score_run(run("Digits", numbers=written.replace("cap", "gap").replace("PM", "p.m.")))
    assert score["errors"] > 5
    assert (score["lenientErrors"], score["wrong"]) == (1, {"numbers#cap#1": "gap"})


def test_report_sorts_errors_and_hides_a_timing_taken_on_a_shared_gpu(tmp_path, capsys):
    short = "Please commit these changes to the main branch."
    runs = [
        run("Small", short=short.replace("commit", "comet").replace("main", "mane")
            .replace("branch", "brunch")),
        run("Big A", short=short.replace("main", "mane").replace("branch", "ranch")),
        run("Big B", busy=80, short=short.replace("main", "Maine").replace("these", "this")),
    ]
    groups = compare.sort_errors([compare.score_run(item) for item in runs], "Small")
    assert {name: list(places) for name, places in groups.items()} == {
        "fixedByAll": ["short#commit#1"], "fixedBySome": ["short#branch#1"],
        "wrongForAll": ["short#main#1"], "newInLarge": ["short#these#1"]}
    paths = []
    for index, item in enumerate(runs):
        paths.append(tmp_path / f"{index}.json")
        paths[-1].write_text(json.dumps(item), encoding="utf-8")
    compare.main(["report", *map(str, paths), "--small", "Small"])
    table = capsys.readouterr().out
    assert "| Small | none | 3 of 512 | 0.6% | 3 | n/a | 100x | 2.0 GB |" in table
    assert "GPU was shared" in table and "- wrongForAll: 1" in table
