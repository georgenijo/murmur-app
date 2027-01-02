#!/usr/bin/env python3
"""Compare the installed transcription models and text paths on one corpus.

Every measurement runs in its own process (`examples/pipeline_compare`), so a
cold load is cold and one model's memory never counts against the next. Nothing
is downloaded or uploaded, and the reports hold no transcript text.

``--check-stop`` instead measures the wait after Stop by length of dictation, and
fails when it is over the budget. Run it before adding a model or changing the
default one.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.retained_benchmark import place_speech_helper  # noqa: E402

TAURI_ROOT = REPO_ROOT / "app" / "src-tauri"
DEFAULT_OUTPUT = (
    Path.home() / "Library" / "Application Support" / "Murmur Bench" / "comparisons"
)
SCHEMA_VERSION = 1
# The median wait after Stop that a dictation of any length may have, on the M5 Pro
# this was measured on. Parakeet and Cohere Transcribe 2 stay under it.
STOP_BUDGET_MS = 250
STOP_LENGTHS = ((10, 30), (30, 60), (60, 121))
Run = Callable[[list[str]], dict[str, Any]]


def build_worker() -> Path:
    command = ["cargo", "build", "--release", "--locked", "--example", "pipeline_compare"]
    result = subprocess.run(
        [*command, "--message-format=json-render-diagnostics"],
        cwd=TAURI_ROOT, check=True, stdout=subprocess.PIPE, text=True,
    )
    for line in reversed(result.stdout.splitlines()):
        message = json.loads(line)
        if message.get("target", {}).get("name") == "pipeline_compare":
            if message.get("executable"):
                worker = Path(message["executable"])
                place_speech_helper(worker)
                return worker
    raise RuntimeError("cargo did not report the worker it built")


def worker_runner(worker: Path) -> Run:
    def run(arguments: list[str]) -> dict[str, Any]:
        # stderr is whisper.cpp's own log; only its last line can explain a failure.
        result = subprocess.run([str(worker), *arguments], capture_output=True, text=True)
        if result.returncode != 0:
            lines = result.stderr.strip().splitlines()
            raise RuntimeError(lines[-1] if lines else f"exit code {result.returncode}")
        return json.loads(result.stdout)

    return run


def collect(
    run: Run, models: list[str], *, audio_dir: Path | None, cold_trials: int, iterations: int
) -> dict[str, dict[str, Any]]:
    corpus = ["--audio-dir", str(audio_dir)] if audio_dir else []
    raw: dict[str, dict[str, Any]] = {
        model: {"cold": [], "warm": None, "streaming": None, "errors": []} for model in models
    }

    def attempt(model: str, mode: str, *extra: str) -> dict[str, Any] | None:
        print(f"{model}: {mode}", file=sys.stderr, flush=True)
        try:
            return run([mode, "--model", model, *corpus, *extra])
        except (RuntimeError, json.JSONDecodeError) as error:
            raw[model]["errors"].append(f"{mode}: {error}")
            return None

    # Interleaved, so a slow minute on the Mac does not land on one model.
    for _ in range(cold_trials):
        for model in models:
            if report := attempt(model, "cold"):
                raw[model]["cold"].append(report)
    for model in models:
        raw[model]["warm"] = attempt(model, "warm", "--iterations", str(iterations))
    for model in models:
        raw[model]["streaming"] = attempt(model, "streaming")
    return raw


def rate(errors: float, words: float) -> float | None:
    return errors / words if words else None


def above_idle(report: dict[str, Any], work: dict[str, Any], key: str) -> float | None:
    """Hardware counters cover the whole Mac: take off what it used while idle."""
    used = (work.get("hardware") or {}).get(key)
    if used is None:
        return None
    idle = report.get("idle") or {}
    idle_used = (idle.get("hardware") or {}).get(key) or 0.0
    return max(0.0, used - idle_used * work["wallMs"] / idle["wallMs"]) if idle else used


def cost_per_minute(report: dict[str, Any], works: list[dict[str, Any]]) -> dict[str, Any]:
    """CPU and GPU joules, and gigabytes moved, per minute of speech."""
    minutes = sum(work["audioSeconds"] for work in works) / 60

    def total(values: list[float | None]) -> float | None:
        known = [value for value in values if value is not None]
        if not minutes or len(known) != len(works):
            return None
        return sum(known) / minutes / 1000

    def process(key: str) -> float | None:
        return total([(work.get("process") or {}).get(key) for work in works])

    def hardware(key: str) -> float | None:
        return total([above_idle(report, work, key) for work in works])

    return {
        "cpuSeconds": process("cpuMs"),
        "cpuJoules": process("cpuEnergyMj"),
        "gpuJoules": hardware("gpuEnergyMj"),
        "gpuTrafficGb": hardware("gpuMemoryTrafficMb"),
        "neuralEngineTrafficGb": hardware("neuralEngineMemoryTrafficMb"),
    }


def spread(values: list[float]) -> dict[str, float]:
    return {"median": statistics.median(values), "min": min(values), "max": max(values)}


def sum_errors(entries: list[dict[str, int]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for kind in ("spoken", "intended", "written"):
        errors = sum(entry[kind] for entry in entries)
        words = sum(entry[f"{kind}Words"] for entry in entries)
        result[kind] = {"errors": errors, "words": words, "rate": rate(errors, words)}
    return result


def summarize_cold(reports: list[dict[str, Any]]) -> dict[str, Any]:
    runs = [report["cold"] for report in reports]
    return {
        "trials": len(runs),
        "fixture": runs[0]["fixture"],
        "audioSeconds": runs[0]["audioSeconds"],
        "loadMs": spread([run["loadMs"] for run in runs]),
        "firstDecodeMs": spread([run["firstDecodeMs"] for run in runs]),
        "secondDecodeMs": spread([run["secondDecodeMs"] for run in runs]),
        "toFirstTextMs": spread([run["loadMs"] + run["firstDecodeMs"] for run in runs]),
        # Kept in order: the first is the one that may still compile the model.
        "toFirstTextRunsMs": [run["loadMs"] + run["firstDecodeMs"] for run in runs],
    }


def summarize_warm(report: dict[str, Any]) -> dict[str, Any]:
    warm = report["warm"]
    fixtures = warm["fixtures"]
    medians = [statistics.median(clip["decodeMs"]) for clip in fixtures]
    paths = []
    for index, path in enumerate(fixtures[0]["paths"]):
        scores = [clip["paths"][index] for clip in fixtures]
        paths.append(
            {
                "path": path["path"],
                "failures": sum(score["failed"] for score in scores),
                "transformUs": spread([score["transformUs"] for score in scores]),
                **sum_errors([score["errors"] for score in scores]),
            }
        )
    hinted = [clip["decoderVocabulary"] for clip in fixtures if clip["decoderVocabulary"]]
    return {
        "realTimeFactor": sum(medians) / 1000 / sum(clip["audioSeconds"] for clip in fixtures),
        "fixtures": [
            {
                "fixture": clip["fixture"],
                "audioSeconds": clip["audioSeconds"],
                "decodeMs": spread(clip["decodeMs"]),
                "distinctTranscripts": clip["distinctTranscripts"],
                "spokenErrors": clip["paths"][0]["errors"]["spoken"],
                "spokenWords": clip["paths"][0]["errors"]["spokenWords"],
            }
            for clip in fixtures
        ],
        "repeatable": all(clip["distinctTranscripts"] == 1 for clip in fixtures),
        "paths": paths,
        "decoderVocabulary": (
            {
                **sum_errors([entry["errors"] for entry in hinted]),
                "decodeMs": sum(entry["decodeMs"] for entry in hinted),
                "decodeMsWithout": sum(medians),
            }
            if len(hinted) == len(fixtures)
            else None
        ),
        "process": warm["process"],
        "perMinute": cost_per_minute(report, [warm["decodes"]]),
    }


def summarize_streaming(report: dict[str, Any]) -> dict[str, Any]:
    clips = report["streaming"]
    stability = [clip["stability"] for clip in clips]

    def total(key: str) -> int:
        return sum(entry[key] for entry in stability)

    first_words = [entry["firstWordsMs"] for entry in stability if entry["firstWordsMs"]]
    return {
        "partials": total("partials"),
        "skippedTicks": total("skippedTicks"),
        "failedDecodes": total("failedDecodes"),
        "clipsWithoutWords": len(clips) - len(first_words),
        "firstWordsMs": spread(first_words) if first_words else None,
        "rewrittenPer100Words": rate(100 * total("rewrittenWords"), total("finalWords")),
        "rewrittenShownPer100Words": rate(100 * total("rewrittenShownWords"), total("finalWords")),
        "partialsWithRewrites": rate(total("partialsWithRewrites"), total("partials")),
        "provisionalErrorRate": rate(total("provisionalErrors"), total("provisionalWords")),
        "decodeMaxMs": max(entry["decodeMaxMs"] or 0 for entry in stability),
        "decodeDuty": sum(clip["stability"]["decodeDuty"] * clip["audioSeconds"] for clip in clips)
        / sum(clip["audioSeconds"] for clip in clips),
        # Peaks only grow, so the last clip has the peak of the whole run.
        "process": clips[-1]["work"]["process"],
        "perMinute": cost_per_minute(report, [clip["work"] for clip in clips]),
    }


def idle_gpu_watts(reports: list[dict[str, Any]]) -> dict[str, float] | None:
    idles = [report["idle"] for report in reports if report.get("idle")]
    watts = [
        idle["hardware"]["gpuEnergyMj"] / idle["wallMs"]
        for idle in idles
        if (idle.get("hardware") or {}).get("gpuEnergyMj") is not None
    ]
    return spread(watts) if watts else None


def summarize(raw: dict[str, dict[str, Any]], labels: dict[str, str]) -> list[dict[str, Any]]:
    models = []
    for name, runs in raw.items():
        reports = [*runs["cold"], *filter(None, (runs["warm"], runs["streaming"]))]
        models.append(
            {
                "modelName": name,
                "label": labels[name],
                "errors": runs["errors"],
                "loadAverage": spread([r["loadAverage"] for r in reports]) if reports else None,
                "idleGpuWatts": idle_gpu_watts(reports),
                "cold": summarize_cold(runs["cold"]) if runs["cold"] else None,
                "warm": summarize_warm(runs["warm"]) if runs["warm"] else None,
                "streaming": summarize_streaming(runs["streaming"]) if runs["streaming"] else None,
            }
        )
    return models


def number(value: float | None, digits: int = 0, unit: str = "") -> str:
    return "n/a" if value is None else f"{value:,.{digits}f}{unit}"


def percent(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.1f}%"


def tables(report: dict[str, Any]) -> list[dict[str, Any]]:
    """The report as titled tables, shared by the Markdown and HTML renderers."""
    cold_rows, warm_rows, clip_rows, path_rows, word_rows, live_rows, cost_rows = (
        [] for _ in range(7)
    )
    cold_clip = "one clip"
    for model in report["models"]:
        label = model["label"]
        if cold := model["cold"]:
            cold_clip = f"the {cold['audioSeconds']:.1f} s {cold['fixture']} clip"
            text = cold["toFirstTextMs"]
            cold_rows.append([
                label, number(cold["loadMs"]["median"], unit=" ms"),
                number(cold["firstDecodeMs"]["median"], unit=" ms"),
                number(cold["secondDecodeMs"]["median"], unit=" ms"),
                number(text["median"], unit=" ms"),
                f"{number(text['min'])}–{number(text['max'], unit=' ms')}",
                number(cold["toFirstTextRunsMs"][0], unit=" ms"),
            ])
        if warm := model["warm"]:
            recognized = warm["paths"][0]
            slowest = max(warm["fixtures"], key=lambda clip: clip["decodeMs"]["median"])
            warm_rows.append([
                label, number(1 / warm["realTimeFactor"], unit="x"),
                f"{number(slowest['decodeMs']['median'], unit=' ms')} for "
                f"{slowest['audioSeconds']:.0f} s",
                f"{recognized['spoken']['errors']} of {recognized['spoken']['words']}",
                percent(recognized["spoken"]["rate"]),
                "yes" if warm["repeatable"] else "no",
            ])
            clip_rows += [
                [
                    label, clip["fixture"], number(clip["audioSeconds"], 1, " s"),
                    number(clip["decodeMs"]["median"], unit=" ms"),
                    f"{number(clip['decodeMs']['min'])}–{number(clip['decodeMs']['max'])} ms",
                    f"{clip['spokenErrors']} of {clip['spokenWords']}",
                ]
                for clip in warm["fixtures"]
            ]
            path_rows += [
                [
                    label, path["path"], percent(path["spoken"]["rate"]),
                    percent(path["intended"]["rate"]), percent(path["written"]["rate"]),
                    number(path["transformUs"]["median"], unit=" µs"),
                    number(path["transformUs"]["max"], unit=" µs"),
                ]
                for path in warm["paths"]
            ]
            if hinted := warm["decoderVocabulary"]:
                word_rows.append([
                    label, percent(recognized["spoken"]["rate"]),
                    percent(hinted["spoken"]["rate"]),
                    number(hinted["decodeMsWithout"], unit=" ms"),
                    number(hinted["decodeMs"], unit=" ms"),
                ])
            cost_rows.append(cost_row(label, "final text", warm["perMinute"], warm["process"]))
        if live := model["streaming"]:
            first = live["firstWordsMs"] or {}
            live_rows.append([
                label, number(first.get("median"), unit=" ms"),
                number(live["rewrittenPer100Words"], 1),
                number(live["rewrittenShownPer100Words"], 1),
                percent(live["partialsWithRewrites"]), percent(live["provisionalErrorRate"]),
                number(live["decodeMaxMs"], unit=" ms"), percent(live["decodeDuty"]),
                str(live["skippedTicks"]),
            ])
            cost_rows.append(cost_row(label, "live words", live["perMinute"], live["process"]))
    return [
        {
            "title": "Cold start",
            "note": f"A fresh process loads the model and decodes {cold_clip}. Medians, except "
            "the range and the first run. The first run may still compile the model for this "
            "Mac; files may already be in memory, so a restart or first install is slower.",
            "head": ["Model", "Load", "First decode", "Second decode", "Load to first text",
                     "Range", "First run"],
            "rows": cold_rows,
        },
        {
            "title": "Warm decoding",
            "note": "The loaded model decodes the whole corpus repeatedly. Word errors ignore "
            "case, punctuation and number style.",
            "head": ["Model", "Speed vs real time", "Slowest clip", "Word errors", "Error rate",
                     "Same text every time"],
            "rows": warm_rows,
        },
        {
            "title": "Text paths",
            "note": "The same recognized text through each set of app settings. Spoken compares "
            "with what was said, intended with what the speaker wanted written, and as written "
            "also counts case, punctuation and digits.",
            "head": ["Model", "Path", "Spoken errors", "Intended errors", "As-written errors",
                     "Median time", "Longest clip"],
            "rows": path_rows,
        },
        {
            "title": "Developer words given to the decoder",
            "note": "Core ML takes a word list and Whisper a prompt. One pass over the corpus.",
            "head": ["Model", "Errors without", "Errors with", "Corpus decode without",
                     "Corpus decode with"],
            "rows": word_rows,
        },
        {
            "title": "Live words",
            "note": "Each clip is replayed on the app's own schedule and window. A rewrite is a "
            "word already on screen that a later update changed or removed; a word cut by the "
            "edge of the window is not counted. Whisper updates every 1.5 s from the last 6 s, "
            "Core ML every 0.7 s from the last 20 s, so more updates give it more chances to "
            "rewrite.",
            "head": ["Model", "First words", "Rewrites per 100 words",
                     "With case and punctuation", "Updates that rewrite", "Error rate on screen",
                     "Slowest decode", "Time spent decoding", "Skipped updates"],
            "rows": live_rows,
        },
        {
            "title": "Memory and energy proxies",
            "note": "Per minute of speech, after taking off the idle Mac. CPU figures belong to "
            "the process; GPU and Neural Engine figures cover the whole Mac. macOS does not "
            "tell an ordinary process the Neural Engine's energy, so its memory traffic stands "
            "in and there is no total to compare between engines.",
            "head": ["Model", "Work", "Peak memory", "Peak Neural Engine memory", "CPU time",
                     "CPU energy", "GPU energy", "GPU traffic", "Neural Engine traffic"],
            "rows": cost_rows,
        },
        {
            "title": "Warm decoding by clip",
            "note": "Median and range of the warm decodes.",
            "head": ["Model", "Clip", "Speech", "Decode", "Range", "Word errors"],
            "rows": clip_rows,
        },
    ]


def cost_row(
    label: str, work: str, cost: dict[str, Any], process: dict[str, Any] | None
) -> list[str]:
    memory = process or {}
    return [
        label, work, number(memory.get("peakFootprintMb"), unit=" MB"),
        number(memory.get("peakNeuralFootprintMb"), unit=" MB"),
        number(cost["cpuSeconds"], 2, " s"), number(cost["cpuJoules"], 1, " J"),
        number(cost["gpuJoules"], 1, " J"), number(cost["gpuTrafficGb"], 1, " GB"),
        number(cost["neuralEngineTrafficGb"], 1, " GB"),
    ]


def facts(report: dict[str, Any]) -> list[str]:
    environment = report["environment"]
    loads = [m["loadAverage"]["max"] for m in report["models"] if m["loadAverage"]]
    lines = [
        f"{environment['chip']}, macOS {environment['macos']}, commit {environment['commit']}, "
        f"{report['createdAt']}.",
        f"{report['coldTrials']} cold starts and {report['iterations']} warm passes per model. "
        f"Highest load average at the start of a run: {number(max(loads, default=None), 1)} "
        f"on {environment['cores']} cores.",
    ]
    if idles := [m["idleGpuWatts"] for m in report["models"] if m["idleGpuWatts"]]:
        lines.append(
            "The idle GPU drew "
            f"{min(idle['min'] for idle in idles):.2f}–{max(idle['max'] for idle in idles):.2f} W "
            "between runs. Other apps cause that, and GPU figures cannot be more exact than it."
        )
    if report["corpus"] == "bundled":
        lines.append("The clips are synthetic macOS speech: clean and fluent, so real dictation "
                     "will have more errors.")
    if report["notInstalled"]:
        lines.append("Not installed, so not measured: " + ", ".join(report["notInstalled"]) + ".")
    lines += [f"{m['label']} failed: {error}" for m in report["models"] for error in m["errors"]]
    return lines


def render_markdown(report: dict[str, Any]) -> str:
    lines = ["# Transcription pipeline comparison", ""]
    lines += [f"- {fact}" for fact in facts(report)]
    for table in tables(report):
        if table["rows"]:
            lines += ["", f"## {table['title']}", "", table["note"], ""]
            lines.append("| " + " | ".join(table["head"]) + " |")
            lines.append("| --- " * len(table["head"]) + "|")
            lines += ["| " + " | ".join(row) + " |" for row in table["rows"]]
    return "\n".join(lines) + "\n"


STYLE = """
:root{color-scheme:light dark;--line:color-mix(in srgb,currentColor 18%,transparent)}
body{font:15px/1.5 system-ui,sans-serif;max-width:1080px;margin:0 auto;padding:32px 16px}
h1{font-size:26px}h2{font-size:18px;margin:36px 0 4px}p,li{max-width:75ch}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:6px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
th{font-weight:600;white-space:normal;vertical-align:bottom}
th:first-child,td:first-child{text-align:left}
"""


def render_html(report: dict[str, Any]) -> str:
    escape = html.escape
    parts = [
        "<!doctype html><html lang='en'><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        f"<title>Transcription comparison</title><style>{STYLE}</style>",
        "<h1>Transcription pipeline comparison</h1><ul>",
        *(f"<li>{escape(fact)}</li>" for fact in facts(report)),
        "</ul>",
    ]
    for table in tables(report):
        if table["rows"]:
            head = "".join(f"<th scope='col'>{escape(cell)}</th>" for cell in table["head"])
            rows = "".join(
                "<tr>" + "".join(f"<td>{escape(cell)}</td>" for cell in row) + "</tr>"
                for row in table["rows"]
            )
            parts.append(
                f"<h2>{escape(table['title'])}</h2><p>{escape(table['note'])}</p>"
                f"<div class='wrap'><table><thead><tr>{head}</tr></thead>"
                f"<tbody>{rows}</tbody></table></div>"
            )
    return "\n".join(parts) + "</html>\n"


def command_output(*command: str) -> str:
    result = subprocess.run(command, cwd=REPO_ROOT, capture_output=True, text=True)
    return result.stdout.strip() or "unknown"


def write_report(report: dict[str, Any], raw: dict[str, Any], folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "raw.json").write_text(json.dumps(raw, indent=1) + "\n", encoding="utf-8")
    (folder / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    (folder / "report.md").write_text(render_markdown(report), encoding="utf-8")
    (folder / "report.html").write_text(render_html(report), encoding="utf-8")


def stop_times(stops: list[dict[str, Any]], budget_ms: float) -> tuple[list[list[str]], bool]:
    """Table rows by length of dictation, and whether every median is within budget."""
    rows, within = [], bool(stops)
    for low, high in STOP_LENGTHS:
        chosen = [stop for stop in stops if low <= stop["dictationSeconds"] < high]
        if not chosen:
            within = False  # Too little speech to judge this length.
            continue
        waits = spread([stop["stopMs"] for stop in chosen])
        over = waits["median"] > budget_ms
        within &= not over
        rows.append([
            f"{low}–{high - high % 10} s", str(len(chosen)), number(waits["median"], unit=" ms"),
            number(waits["max"], unit=" ms"),
            number(max(stop["decodedSeconds"] for stop in chosen), 1, " s"),
            number(statistics.median(stop["wholeClipMs"] for stop in chosen), unit=" ms"),
            "OVER" if over else "ok",
        ])
    return rows, within


def check_stop(run: Run, models: list[str], audio_dir: Path | None, budget_ms: float) -> int:
    corpus = ["--audio-dir", str(audio_dir)] if audio_dir else []
    failed = []
    print(f"The wait after Stop; the median may be {budget_ms:.0f} ms.")
    for model in models:
        rows, within = stop_times(run(["stop", "--model", model, *corpus])["stops"], budget_ms)
        print(f"\n{model}\n| Dictation | Stops | Median | Longest | Most left to decode "
              "| Whole clip | Budget |\n" + "| --- " * 7 + "|")
        print("\n".join("| " + " | ".join(row) + " |" for row in rows))
        if not within:
            failed.append(model)
    if failed:
        print(f"\nOver the budget, or too little speech to tell: {', '.join(failed)}")
    return 1 if failed else 0


def positive(value: str) -> int:
    count = int(value)
    if count < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return count


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--models", help="comma-separated names; default: every installed model")
    parser.add_argument("--audio-dir", type=Path, help="WAV files with matching .txt references")
    parser.add_argument("--cold-trials", type=positive, default=5)
    parser.add_argument("--iterations", type=positive, default=5)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--check-stop", action="store_true",
                        help="only check the wait after Stop, and fail when over the budget")
    parser.add_argument("--stop-budget-ms", type=positive, default=STOP_BUDGET_MS,
                        help="for a slower Mac; default: %(default)s")
    parser.add_argument("--worker", type=Path, help="an already built pipeline_compare")
    options = parser.parse_args(arguments)

    run = worker_runner(options.worker.resolve() if options.worker else build_worker())
    catalog = [model for model in run(["models"]) if model["supported"]]
    installed = [model["modelName"] for model in catalog if model["installed"]]
    models = [name.strip() for name in options.models.split(",")] if options.models else installed
    if missing := [name for name in models if name not in installed]:
        parser.error(f"not installed: {', '.join(missing)}")
    if not models:
        parser.error("no transcription model is installed")

    if options.check_stop:
        folder = options.audio_dir.resolve() if options.audio_dir else None
        return check_stop(run, models, folder, options.stop_budget_ms)

    started = dt.datetime.now(dt.timezone.utc)
    raw = collect(
        run, models,
        audio_dir=options.audio_dir.resolve() if options.audio_dir else None,
        cold_trials=options.cold_trials, iterations=options.iterations,
    )
    report = {
        "schemaVersion": SCHEMA_VERSION,
        "createdAt": started.isoformat(timespec="seconds"),
        "environment": {
            "chip": command_output("sysctl", "-n", "machdep.cpu.brand_string"),
            "cores": os.cpu_count(),
            "macos": platform.mac_ver()[0] or "unknown",
            "commit": command_output("git", "rev-parse", "--short=12", "HEAD"),
        },
        "corpus": "custom" if options.audio_dir else "bundled",
        "coldTrials": options.cold_trials,
        "iterations": options.iterations,
        "notInstalled": [m["label"] for m in catalog if not m["installed"]],
        "models": summarize(raw, {m["modelName"]: m["label"] for m in catalog}),
    }
    folder = options.output_dir or DEFAULT_OUTPUT / started.strftime("%Y%m%dT%H%M%SZ")
    write_report(report, raw, folder)
    print(render_markdown(report))
    print(f"Saved to {folder}", file=sys.stderr)
    return 1 if any(model["errors"] for model in report["models"]) else 0


if __name__ == "__main__":
    raise SystemExit(main())
