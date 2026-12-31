#!/usr/bin/env python3
"""Measure how far large open speech models get on Murmur's own test clips.

See docs/large-model-benchmark.md. `transcribe` needs an NVIDIA GPU, the packages
listed there and weights already on disk; it never downloads. `report` needs only
Python. Scoring follows `normalized_word_errors` in app/src-tauri/src/benchmark.rs
and the term alignment in developer_vocabulary_eval.rs.
"""

from __future__ import annotations

import argparse
from collections import Counter
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
import time
from typing import Any
import wave

REPO_ROOT = Path(__file__).resolve().parents[1]
BENCH = REPO_ROOT / "bench"
RUST = REPO_ROOT / "app" / "src-tauri" / "src"
SAMPLE_RATE = 16_000
MAX_NEW_TOKENS = 600
# A timing is discarded when other programs use more of the GPU than this.
BUSY_PERCENT = 15

# --- Word errors: a port of `normalized_words` in benchmark.rs ----------------

COMPOUNDS = {
    ("front", "end"), ("back", "end"), ("mac", "os"), ("web", "site"), ("data", "base"),
    ("run", "time"), ("code", "base"), ("name", "space"), ("white", "space"),
    ("life", "cycle"), ("key", "board"), ("check", "box"), ("drop", "down"), ("time", "stamp"),
}
UNITS = {
    "hertz": "hz", "kilohertz": "khz", "megahertz": "mhz", "gigahertz": "ghz",
    **{f"{name}byte{s}": short for name, short in
       (("kilo", "kb"), ("mega", "mb"), ("giga", "gb"), ("tera", "tb")) for s in ("", "s")},
    "millisecond": "ms", "milliseconds": "ms",
}
SMALL = {word: value for value, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
    "fifteen sixteen seventeen eighteen nineteen".split())}
TENS = {word: 10 * value for value, word in enumerate(
    "twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
ORDINALS = {word: value for value, word in enumerate(
    "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth "
    "thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth".split(), 1)}
ORDINALS |= {word: 10 * value for value, word in enumerate(
    "twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth".split(), 2)}


def normalized_words(text: str) -> list[str]:
    split = "".join(c if c.isalnum() or c == "'" else " " for c in text.lower()).split()
    folded: list[str] = []
    index = 0
    while index < len(split):
        word = split[index]
        following = split[index + 1] if index + 1 < len(split) else ""
        index += 1
        if match := re.fullmatch(r"([0-9]+)(?:st|nd|rd|th)", word):
            folded.append(f"{int(match[1])}ord")
        elif word in ORDINALS:
            folded.append(f"{ORDINALS[word]}ord")
        elif word in TENS:
            ones = SMALL.get(following, 0)
            if 1 <= ones <= 9:
                index += 1
                folded.append(str(TENS[word] + ones))
            else:
                folded.append(str(TENS[word]))
        elif word == "hundred":
            if folded and re.fullmatch(r"0*[1-9]", folded[-1]):
                folded[-1] = str(int(folded[-1]) * 100)
            else:
                folded.append("100")
        else:
            folded.append(str(SMALL.get(word, word)))
    joined: list[str] = []
    index = 0
    while index < len(folded):
        pair = tuple(folded[index:index + 2])
        joined.append("".join(pair) if pair in COMPOUNDS else folded[index])
        index += 2 if pair in COMPOUNDS else 1
    return [UNITS.get(word, word) for word in joined]


def word_edits(reference: str, hypothesis: str) -> tuple[int, dict[int, str]]:
    """Reference word count, and what was heard at each wrong position.

    An inserted word belongs to the reference word before it. The number of
    edits is the minimum, so it equals the app's word error count.
    """
    expected, heard = normalized_words(reference), normalized_words(hypothesis)
    rows, cols = len(expected), len(heard)
    cost = [[row + col if not row or not col else 0 for col in range(cols + 1)]
            for row in range(rows + 1)]
    for row in range(1, rows + 1):
        for col in range(1, cols + 1):
            cost[row][col] = min(
                cost[row - 1][col - 1] + (expected[row - 1] != heard[col - 1]),
                cost[row - 1][col] + 1, cost[row][col - 1] + 1)
    edits: dict[int, list[str]] = {}
    row, col = rows, cols
    while row or col:
        if row and col and cost[row][col] == cost[row - 1][col - 1] + (
                expected[row - 1] != heard[col - 1]):
            row, col = row - 1, col - 1
            if expected[row] != heard[col]:
                edits.setdefault(row, []).insert(0, heard[col])
        elif col and cost[row][col] == cost[row][col - 1] + 1:
            col -= 1
            edits.setdefault(max(row - 1, 0), []).insert(0, f"+{heard[col]}")
        else:
            row -= 1
            edits.setdefault(row, []).insert(0, "-")
    return rows, {position: " ".join(words) for position, words in sorted(edits.items())}


def named_places(reference: str, edits: dict[int, str]) -> dict[str, str]:
    """Edits keyed by reference word and occurrence, which both texts of a clip share."""
    words = normalized_words(reference)
    return {f"{words[at]}#{words[:at + 1].count(words[at])}": heard for at, heard in edits.items()}


def edit_count(edits: dict[int, str]) -> int:
    return sum(len(heard.split()) for heard in edits.values())


# --- Exact terms: a port of the alignment in developer_vocabulary_eval.rs ------


def split_words(text: str) -> list[str]:
    return [word for raw in text.split() if (word := raw.strip('.,?!;:"'))]


def squash(text: str) -> str:
    return "".join(c for c in text if c.isalnum()).lower()


@lru_cache(maxsize=None)
def letter_distance(left: str, right: str) -> int:
    previous = list(range(len(right) + 1))
    for row, a in enumerate(left, 1):
        current = [row]
        for col, b in enumerate(right, 1):
            current.append(min(previous[col] + 1, current[-1] + 1, previous[col - 1] + (a != b)))
        previous = current
    return previous[-1]


def reference_units(reference: str, terms: list[str]) -> list[tuple[str, bool]]:
    words = split_words(reference)
    phrases = sorted((split_words(term) for term in terms), key=len, reverse=True)
    units, index = [], 0
    while index < len(words):
        phrase = next((p for p in phrases if p and words[index:index + len(p)] == p), None)
        length = len(phrase) if phrase else 1
        units.append((" ".join(words[index:index + length]), phrase is not None))
        index += length
    return units


def align_units(units: list[tuple[str, bool]], hypothesis: str) -> list[str]:
    words = split_words(hypothesis)
    letters = [squash(word) for word in words]
    rows, cols = len(units), len(words)
    infinity = float("inf")
    cost: list[list[float]] = [[infinity] * (cols + 1) for _ in range(rows + 1)]
    step: list[list[int | None]] = [[None] * (cols + 1) for _ in range(rows + 1)]
    cost[0][0] = 0
    for row in range(rows + 1):
        for col in range(cols + 1):
            if col and (inserted := cost[row][col - 1] + len(letters[col - 1]) * 16 + 3) \
                    < cost[row][col]:
                cost[row][col], step[row][col] = inserted, None
            if not row:
                continue
            text, is_term = units[row - 1]
            for span in range(min(5 if is_term else 2, col) + 1):
                before = cost[row - 1][col - span]
                if before == infinity:
                    continue
                heard = "".join(letters[col - span:col])
                total = before + letter_distance(squash(text), heard) * 16 + max(span - 1, 0) * 4
                if total < cost[row][col]:
                    cost[row][col], step[row][col] = total, span
    spans = [""] * rows
    row, col = rows, cols
    while row or col:
        span = step[row][col]
        if span is None:
            col -= 1
        else:
            row -= 1
            spans[row] = " ".join(words[col - span:col])
            col -= span
    return spans


def term_outcome(expected: str, actual: str) -> str:
    if actual == expected:
        return "exact"
    if not actual:
        return "missing"
    return "format" if squash(actual) == squash(expected) else "wrong"


# --- Test material -------------------------------------------------------------


def load_cases(corpus: str, audio_dir: Path | None) -> list[dict[str, Any]]:
    if corpus == "clips":
        folder = audio_dir or BENCH / "audio"
        return [
            {"id": wav.stem, "wav": wav,
             "reference": wav.with_suffix(".txt").read_text(encoding="utf-8").strip()}
            for wav in sorted(folder.glob("*.wav"))
        ]
    if audio_dir is None:
        raise SystemExit("--audio-dir is required for the vocabulary corpus; see `speak`")
    data = json.loads((BENCH / "developer-vocabulary.json").read_text(encoding="utf-8"))
    return [
        {**case, "id": f"{voice.name}/{case['id']}", "wav": voice / f"{case['id']}.wav"}
        for voice in sorted(p for p in audio_dir.iterdir() if p.is_dir())
        for case in data["cases"]
    ]


def hint_words(source: str) -> list[str]:
    if source == "none":
        return []
    if source == "user":
        data = json.loads((BENCH / "developer-vocabulary.json").read_text(encoding="utf-8"))
        return data["userVocabulary"]
    # The list Murmur itself gives its decoders when code vocabulary is on.
    text = (RUST / "vocab.rs").read_text(encoding="utf-8")
    block = text[text.index("BUILTIN_DEV_TERMS: &[&str] = &["):]
    lines = [line.split("//")[0] for line in block[:block.index("\n];")].splitlines()[1:]]
    seen: dict[str, str] = {}
    for term in re.findall(r'"([^"]+)"', "\n".join(lines)):
        seen.setdefault(term.lower(), term)
    return list(seen.values())


def read_wav(path: Path) -> Any:
    import numpy

    with wave.open(str(path)) as clip:
        if (clip.getframerate(), clip.getnchannels(), clip.getsampwidth()) != (SAMPLE_RATE, 1, 2):
            raise SystemExit(f"{path.name}: expected 16 kHz mono 16-bit audio")
        frames = clip.readframes(clip.getnframes())
    return numpy.frombuffer(frames, dtype="<i2").astype("float32") / 32768


# --- Engines -------------------------------------------------------------------


class Engine:
    """One model through Transformers, greedy, one clip at a time."""

    takes_hints = True
    model_class = "AutoModelForSpeechSeq2Seq"
    dtype = "bfloat16"

    def __init__(self, folder: Path) -> None:
        import torch
        import transformers

        self.torch = torch
        self.processor = transformers.AutoProcessor.from_pretrained(folder)
        self.model = getattr(transformers, self.model_class).from_pretrained(
            folder, dtype=getattr(torch, self.dtype)).to("cuda").eval()

    def place(self, inputs: Any) -> Any:
        return inputs.to("cuda", dtype=self.model.dtype)

    def new_text(self, inputs: Any, **options: Any) -> str:
        output = self.model.generate(
            **inputs, max_new_tokens=MAX_NEW_TOKENS, do_sample=False, **options)
        new = output[:, inputs["input_ids"].shape[1]:]
        return self.processor.tokenizer.batch_decode(new, skip_special_tokens=True)[0]


class Cohere(Engine):
    takes_hints = False

    def transcribe(self, samples: Any, hints: list[str]) -> str:
        inputs = self.processor.apply_transcription_request(samples, language="en")
        chunks = inputs.get("audio_chunk_index")
        output = self.model.generate(**self.place(inputs))
        return self.processor.decode(
            output, skip_special_tokens=True, audio_chunk_index=chunks)[0]


class Qwen(Engine):
    model_class = "AutoModelForMultimodalLM"

    def transcribe(self, samples: Any, hints: list[str]) -> str:
        options = {"prompt": f"Vocabulary: {', '.join(hints)}."} if hints else {}
        inputs = self.place(self.processor.apply_transcription_request(
            audio=samples, language="English", **options))
        output = self.model.generate(**inputs, max_new_tokens=MAX_NEW_TOKENS, do_sample=False)
        return self.processor.decode(
            output[:, inputs["input_ids"].shape[1]:], return_format="transcription_only")[0]


class Granite(Engine):
    def transcribe(self, samples: Any, hints: list[str]) -> str:
        request = "<|audio|>transcribe the speech with proper punctuation and capitalization."
        if hints:
            request += f" Keywords: {', '.join(hints)}"
        prompt = self.processor.tokenizer.apply_chat_template(
            [{"role": "user", "content": request}], tokenize=False, add_generation_prompt=True)
        audio = self.torch.from_numpy(samples.copy()).unsqueeze(0)
        return self.new_text(self.place(self.processor(prompt, audio, return_tensors="pt")))


class Whisper(Engine):
    dtype = "float16"

    def transcribe(self, samples: Any, hints: list[str]) -> str:
        inputs = self.place(self.processor(
            samples, sampling_rate=SAMPLE_RATE, return_tensors="pt", truncation=False,
            padding="longest" if len(samples) > 30 * SAMPLE_RATE else "max_length",
            return_attention_mask=True))
        options: dict[str, Any] = {}
        if self.model.generation_config.is_multilingual:
            options = {"language": "en", "task": "transcribe"}
        if hints:
            options["prompt_ids"] = self.processor.get_prompt_ids(
                " ".join(hints), return_tensors="pt").to("cuda")
        output = self.model.generate(
            **inputs, do_sample=False, return_timestamps=len(samples) > 30 * SAMPLE_RATE, **options)
        text = self.processor.batch_decode(output, skip_special_tokens=True)[0]
        return text.removeprefix(" " + " ".join(hints)) if hints else text


class Parakeet(Engine):
    takes_hints = False
    model_class = "AutoModelForTDT"
    dtype = "float32"

    def transcribe(self, samples: Any, hints: list[str]) -> str:
        inputs = self.place(self.processor(
            samples, sampling_rate=SAMPLE_RATE, return_tensors="pt"))
        output = self.model.generate(**inputs, return_dict_in_generate=True)
        return self.processor.decode(output.sequences, skip_special_tokens=True)[0]


ENGINES = {"cohere": Cohere, "qwen": Qwen, "granite": Granite, "whisper": Whisper,
           "parakeet": Parakeet}


def gpu_busy_percent(samples: int = 5) -> int | None:
    """Highest GPU use seen while this process is idle, so it is someone else's."""
    seen = []
    time.sleep(3)  # The driver averages, so let this process's own work fade first.
    for _ in range(samples):
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits", "-i", "0"],
            capture_output=True, text=True)
        if result.returncode:
            return None
        seen.append(int(result.stdout.split()[0]))
        time.sleep(0.4)
    return max(seen)


def transcribe(options: argparse.Namespace) -> None:
    os.environ["HF_HUB_OFFLINE"] = "1"
    cases = load_cases(options.corpus, options.audio_dir)
    engine_class = ENGINES[options.engine]
    hints = hint_words(options.hints)
    if hints and not engine_class.takes_hints:
        raise SystemExit(f"{options.engine} takes no word list")
    busy = [gpu_busy_percent()]
    import torch

    started = time.perf_counter()
    engine = engine_class(options.model)
    load_seconds = time.perf_counter() - started
    audio = [read_wav(case["wav"]) for case in cases]
    results = []
    with torch.inference_mode():
        engine.transcribe(audio[0], hints)  # The first call also sets up the GPU.
        for case, samples in zip(cases, audio):
            texts, times = [], []
            for _ in range(options.iterations):
                started = time.perf_counter()
                texts.append(engine.transcribe(samples, hints).strip())
                times.append(time.perf_counter() - started)
            results.append({
                "id": case["id"], "text": Counter(texts).most_common(1)[0][0],
                "distinctTexts": len(set(texts)),
                "audioSeconds": len(samples) / SAMPLE_RATE, "decodeSeconds": times})
    busy.append(gpu_busy_percent())
    source = options.model / "SOURCE.json"
    report = {
        "label": options.label, "engine": options.engine, "corpus": options.corpus,
        "hints": options.hints, "iterations": options.iterations,
        "source": json.loads(source.read_text(encoding="utf-8")) if source.exists() else None,
        "gpu": torch.cuda.get_device_name(0), "dtype": engine.dtype,
        "loadSeconds": load_seconds,
        "weightsMb": sum(p.numel() * p.element_size() for p in engine.model.parameters()) / 1e6,
        "peakMemoryMb": torch.cuda.max_memory_allocated() / 1e6,
        "otherGpuUsePercent": busy, "results": results,
    }
    options.output.parent.mkdir(parents=True, exist_ok=True)
    options.output.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    print(f"{options.label}: {len(results)} clips, other GPU use {busy}% -> {options.output}")


def speak(options: argparse.Namespace) -> None:
    """Read the vocabulary corpus with Kokoro voices from a local folder."""
    os.environ["HF_HUB_OFFLINE"] = "1"
    import kokoro
    import numpy
    import soxr
    import torch

    data = json.loads((BENCH / "developer-vocabulary.json").read_text(encoding="utf-8"))
    model = kokoro.KModel(
        repo_id="hexgrad/Kokoro-82M", config=str(options.model / "config.json"),
        model=str(options.model / "kokoro-v1_0.pth")).to(options.device).eval()
    for voice in options.voices.split(","):
        pipeline = kokoro.KPipeline(lang_code=voice[0], model=model, repo_id="hexgrad/Kokoro-82M")
        pack = str(options.model / "voices" / f"{voice}.pt")
        folder = options.output_dir / voice
        folder.mkdir(parents=True, exist_ok=True)
        for case in data["cases"]:
            torch.manual_seed(0)
            parts = [part.audio.cpu().numpy()
                     for part in pipeline(case.get("spoken", case["reference"]), voice=pack)]
            samples = soxr.resample(numpy.concatenate(parts), 24_000, SAMPLE_RATE)
            with wave.open(str(folder / f"{case['id']}.wav"), "wb") as clip:
                clip.setnchannels(1)
                clip.setsampwidth(2)
                clip.setframerate(SAMPLE_RATE)
                clip.writeframes((samples.clip(-1, 1) * 32767).astype("<i2").tobytes())
        print(f"{voice}: {len(data['cases'])} clips")


# --- Report --------------------------------------------------------------------


def score_run(run: dict[str, Any]) -> dict[str, Any]:
    """Everything the report needs from one run. Holds words only from public fixtures."""
    folder = BENCH / "audio"
    data = json.loads((BENCH / "developer-vocabulary.json").read_text(encoding="utf-8"))
    corpus = {case["id"]: case for case in data["cases"]}
    errors = words = lenient = 0
    wrong: dict[str, str] = {}
    terms: Counter[str] = Counter()
    for result in run["results"]:
        if run["corpus"] == "clips":
            reference = (folder / f"{result['id']}.txt").read_text(encoding="utf-8")
        else:
            case = corpus[result["id"].split("/")[-1]]
            reference = case["reference"]
            units = reference_units(reference, case["terms"])
            for (text, is_term), heard in zip(units, align_units(units, result["text"])):
                if is_term and case["category"] != "guard":
                    outcome = term_outcome(text, heard)
                    terms[outcome] += 1
                    if outcome != "exact":
                        wrong[f"{result['id']}#{text}"] = heard
        count, edits = word_edits(reference, result["text"])
        words += count
        errors += edit_count(edits)
        if run["corpus"] == "clips":
            # "8080" and "eight zero eight zero" are both right, and so are "p.m." and no "um".
            intended = folder / f"{result['id']}.intended.txt"
            if intended.exists():
                other = intended.read_text(encoding="utf-8")
                written = re.sub(r"\b([ap])\.m\b\.?", r"\1m", result["text"], flags=re.IGNORECASE)
                other_edits = word_edits(other, written)[1]
                if edit_count(other_edits) < edit_count(edits):
                    reference, edits = other, other_edits
            lenient += edit_count(edits)
            wrong |= {f"{result['id']}#{place}": heard
                      for place, heard in named_places(reference, edits).items()}
    medians = [statistics.median(r["decodeSeconds"]) for r in run["results"]]
    busy = [value for value in run["otherGpuUsePercent"] if value is not None]
    return {
        "label": run["label"], "corpus": run["corpus"], "hints": run["hints"],
        "errors": errors, "words": words,
        "lenientErrors": lenient if run["corpus"] == "clips" else None, "terms": dict(terms), "wrong": wrong,
        "speed": sum(r["audioSeconds"] for r in run["results"]) / sum(medians),
        "slowestClipSeconds": max(medians), "peakMemoryMb": run["peakMemoryMb"],
        "timingValid": len(busy) == 2 and max(busy) <= BUSY_PERCENT,
        "repeatable": all(r["distinctTexts"] == 1 for r in run["results"]),
    }


def sort_errors(scores: list[dict[str, Any]], small: str) -> dict[str, dict[str, Any]]:
    """Each place `small` or every large model got wrong, and who else did."""
    plain = [score for score in scores if score["hints"] == "none"]
    baseline = next(score for score in plain if score["label"] == small)
    others = [score for score in plain if score is not baseline]
    places = sorted({place for score in plain for place in score["wrong"]})
    groups: dict[str, dict[str, Any]] = {"fixedByAll": {}, "fixedBySome": {}, "wrongForAll": {},
                                         "newInLarge": {}}
    for place in places:
        heard = {s["label"]: s["wrong"][place] for s in plain if place in s["wrong"]}
        missed = sum(place in score["wrong"] for score in others)
        if small not in heard:
            group = "newInLarge"
        elif not missed:
            group = "fixedByAll"
        else:
            group = "wrongForAll" if missed == len(others) else "fixedBySome"
        groups[group][place] = heard
    return groups


def report(options: argparse.Namespace) -> None:
    scores = [score_run(json.loads(path.read_text(encoding="utf-8"))) for path in options.runs]
    lines = ["# Large speech models on Murmur's test clips"]
    for corpus in dict.fromkeys(score["corpus"] for score in scores):
        chosen = [score for score in scores if score["corpus"] == corpus]
        lines += ["", f"## {corpus}", "", "| Model | Word list | Word errors | Rate | Either style | Exact terms "
                  "| Speed vs real time | Peak GPU memory |", "| --- " * 8 + "|"]
        for score in chosen:
            total = sum(score["terms"].values())
            speed = f"{score['speed']:.0f}x" if score["timingValid"] else "GPU was shared"
            lines.append(
                f"| {score['label']} | {score['hints']} | {score['errors']} of {score['words']} "
                f"| {100 * score['errors'] / score['words']:.1f}% "
                f"| {'n/a' if score['lenientErrors'] is None else score['lenientErrors']} "
                f"| {score['terms'].get('exact', 0)} of {total} ".replace("0 of 0", "n/a")
                + f"| {speed} | {score['peakMemoryMb'] / 1000:.1f} GB |")
        if any(s["label"] == options.small and s["hints"] == "none" for s in chosen):
            groups = sort_errors(
                [s for s in chosen if s["label"] not in options.exclude.split(",")], options.small)
            lines += ["", f"Places where a model went wrong, against {options.small}:", ""]
            lines += [f"- {name}: {len(group)}" for name, group in groups.items()]
    text = "\n".join(lines) + "\n"
    if options.json:
        options.json.write_text(json.dumps(scores, indent=1) + "\n", encoding="utf-8")
    print(text)


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(required=True)
    run = commands.add_parser("transcribe", help="run one model and save what it wrote")
    run.add_argument("--engine", choices=ENGINES, required=True)
    run.add_argument("--model", type=Path, required=True, help="folder holding the weights")
    run.add_argument("--label", required=True)
    run.add_argument("--corpus", choices=("clips", "vocabulary"), default="clips")
    run.add_argument("--audio-dir", type=Path)
    run.add_argument("--hints", choices=("none", "builtin", "user"), default="none")
    run.add_argument("--iterations", type=int, default=5)
    run.add_argument("--output", type=Path, required=True)
    run.set_defaults(action=transcribe)
    voice = commands.add_parser("speak", help="read the vocabulary corpus with Kokoro voices")
    voice.add_argument("--model", type=Path, required=True)
    voice.add_argument("--voices", default="af_heart,am_michael,bf_emma")
    voice.add_argument("--device", default="cpu")
    voice.add_argument("--output-dir", type=Path, required=True)
    voice.set_defaults(action=speak)
    summary = commands.add_parser("report", help="score saved runs")
    summary.add_argument("runs", type=Path, nargs="+")
    summary.add_argument("--small", default="Parakeet v3", help="label to compare against")
    summary.add_argument("--exclude", default="", help="labels to leave out of the error sorting")
    summary.add_argument("--json", type=Path)
    summary.set_defaults(action=report)
    options = parser.parse_args(arguments)
    options.action(options)


if __name__ == "__main__":
    main()
