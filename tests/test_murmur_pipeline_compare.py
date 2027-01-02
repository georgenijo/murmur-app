from __future__ import annotations

import json
import subprocess

import pytest

from scripts import murmur_pipeline_compare as compare

PROCESS = {"cpuMs": 600.0, "cpuEnergyMj": 1200.0, "peakFootprintMb": 80.0,
           "peakNeuralFootprintMb": 600.0}


def work(wall_ms: float, audio_seconds: float, gpu_mj: float | None) -> dict:
    return {
        "wallMs": wall_ms, "audioSeconds": audio_seconds, "process": PROCESS,
        "hardware": {"gpuEnergyMj": gpu_mj, "gpuMemoryTrafficMb": 0.0,
                     "neuralEngineMemoryTrafficMb": None},
    }


def errors(spoken: int, words: int) -> dict:
    return {"spoken": spoken, "spokenWords": words, "intended": spoken, "intendedWords": words,
            "written": spoken + 1, "writtenWords": words}


def clip(name: str, seconds: float, decode_ms: list[float], wrong: int, words: int) -> dict:
    return {
        "fixture": name, "audioSeconds": seconds, "decodeMs": decode_ms,
        "distinctTranscripts": 1, "decoderVocabulary": None,
        "paths": [{"path": "recognized", "failed": False, "transformUs": 4.0,
                   "errors": errors(wrong, words)}],
    }


def stability(**changes: float) -> dict:
    return {"partials": 4, "skippedTicks": 0, "failedDecodes": 0, "firstWordsMs": 1450.0,
            "rewrittenWords": 1, "rewrittenShownWords": 2, "finalWords": 10,
            "partialsWithRewrites": 1, "provisionalErrors": 2, "provisionalWords": 20,
            "decodeMaxMs": 60.0, "decodeDuty": 0.1, **changes}


def fake_run(arguments: list[str]) -> dict:
    mode = arguments[0]
    report = {"loadAverage": 1.5, "idle": work(2000.0, 0.0, 10.0)}
    if mode == "cold":
        report["cold"] = {"fixture": "medium", "audioSeconds": 7.0, "loadMs": 100.0,
                          "firstDecodeMs": 60.0, "secondDecodeMs": 50.0}
    elif mode == "warm":
        report["warm"] = {
            "decodes": work(1000.0, 60.0, 105.0), "process": PROCESS,
            "fixtures": [clip("short", 2.0, [30.0, 40.0, 90.0], 1, 10),
                         clip("long", 18.0, [160.0], 0, 90)],
        }
    else:
        report["streaming"] = [
            {"fixture": "short", "audioSeconds": 10.0, "stability": stability(),
             "work": work(1.0, 10.0, 0.0)},
            {"fixture": "long", "audioSeconds": 30.0, "work": work(1.0, 30.0, 0.0),
             "stability": stability(firstWordsMs=None, finalWords=30, decodeDuty=0.3)},
        ]
    return report


def summary(run=fake_run) -> dict:
    raw = compare.collect(run, ["a", "b"], audio_dir=None, cold_trials=2, iterations=3)
    return {
        "createdAt": "2026-12-31T00:00:00+00:00", "corpus": "bundled", "coldTrials": 2,
        "iterations": 3, "notInstalled": ["Big <Model>"],
        "environment": {"chip": "Apple M4", "cores": 10, "macos": "27.0", "commit": "abc"},
        "models": compare.summarize(raw, {"a": "Model A", "b": "Model B"}),
    }


def test_cold_starts_alternate_between_models_and_run_first() -> None:
    calls = []

    def run(arguments: list[str]) -> dict:
        calls.append((arguments[0], arguments[2]))
        return fake_run(arguments)

    summary(run)
    assert calls == [("cold", "a"), ("cold", "b")] * 2 + [
        ("warm", "a"), ("warm", "b"), ("streaming", "a"), ("streaming", "b")]


def test_rates_are_weighted_by_words_and_audio() -> None:
    model = summary()["models"][0]
    assert model["warm"]["realTimeFactor"] == pytest.approx((40 + 160) / 1000 / 20)
    assert model["warm"]["paths"][0]["spoken"] == {"errors": 1, "words": 100, "rate": 0.01}
    assert model["streaming"]["rewrittenPer100Words"] == pytest.approx(5.0)
    assert model["streaming"]["decodeDuty"] == pytest.approx(0.25)
    assert model["streaming"]["clipsWithoutWords"] == 1
    assert model["cold"]["toFirstTextMs"]["median"] == 160.0


def test_idle_use_is_taken_off_and_an_unreadable_counter_is_not_zero() -> None:
    cost = summary()["models"][0]["warm"]["perMinute"]
    # 105 mJ in one second, less the 5 mJ an idle second costs.
    assert cost["gpuJoules"] == pytest.approx(0.1)
    assert cost["gpuTrafficGb"] == 0.0
    assert cost["neuralEngineTrafficGb"] is None
    assert summary()["models"][0]["idleGpuWatts"]["max"] == pytest.approx(0.005)
    assert cost["cpuJoules"] == pytest.approx(1.2)


def test_one_failed_mode_keeps_the_other_results() -> None:
    def run(arguments: list[str]) -> dict:
        if arguments[:3] == ["streaming", "--model", "b"]:
            raise RuntimeError("no live words")
        return fake_run(arguments)

    report = summary(run)
    assert report["models"][0]["errors"] == []
    assert report["models"][1]["errors"] == ["streaming: no live words"]
    assert report["models"][1]["warm"] and report["models"][1]["streaming"] is None
    assert "Model B failed: streaming: no live words" in compare.render_markdown(report)


def test_reports_are_written_and_escape_labels(tmp_path) -> None:
    report = summary()
    compare.write_report(report, {}, tmp_path / "new")
    assert json.loads((tmp_path / "new" / "report.json").read_text())["coldTrials"] == 2
    page = (tmp_path / "new" / "report.html").read_text()
    assert "Big &lt;Model&gt;" in page and "<Model>" not in page
    for table in compare.tables(report):
        assert all(len(row) == len(table["head"]) for row in table["rows"]), table["title"]


def test_the_built_worker_gets_the_speech_helper_beside_it(tmp_path, monkeypatch) -> None:
    worker = tmp_path / "pipeline_compare"
    built = json.dumps({"target": {"name": "pipeline_compare"}, "executable": str(worker)})
    monkeypatch.setattr(compare.subprocess, "run",
                        lambda *_, **__: subprocess.CompletedProcess([], 0, stdout=built))
    assert compare.build_worker() == worker
    helper = tmp_path / "murmur-speech-helper-aarch64-apple-darwin"
    assert helper.stat().st_mode & 0o111


def stops(wait_ms: float, until: int = 120) -> dict:
    return {"stops": [
        {"dictationSeconds": float(end), "stopMs": wait_ms if end > 60 else 90.0,
         "decodedSeconds": 9.5, "speechSeconds": end * 0.9, "wholeClipMs": end * 8.0}
        for end in range(10, until + 1, 5)
    ]}


@pytest.mark.parametrize(("answer", "code"), [
    (stops(240.0), 0),
    (stops(260.0), 1),
    # Without long dictations the check proves nothing.
    (stops(90.0, until=40), 1),
])
def test_the_stop_check_fails_when_any_length_is_over_the_budget(answer, code, capsys) -> None:
    asked = []

    def run(arguments: list[str]) -> dict:
        asked.append(arguments)
        return answer

    assert compare.check_stop(run, ["cohere"], None, 250) == code
    assert asked == [["stop", "--model", "cohere"]]
    assert ("Over the budget" in capsys.readouterr().out) == bool(code)
