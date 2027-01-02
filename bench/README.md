# Transcription benchmark

The same corpus is available to users through **Settings > Performance**. This
CLI remains useful for developer automation and raw backend investigations.

This corpus compares Murmur backends with identical 16 kHz mono WAV input.
The runner reports model loading separately from first and warm inference and
uses ordered word-error rate (WER) against the adjacent reference transcript.
Console and `BENCH_JSON` output contain measurements and numbered fixture
identifiers, not transcript text or filenames, including with `--audio-dir`.

```bash
# First install the selected Core ML or Parakeet model through Murmur's
# model setup screen (the runner loads an existing cache; it does not download).
bench/make_audio.sh
cd app/src-tauri
cargo run --release --example transcription_bench -- --engine coreml --iterations 5
cargo run --release --example transcription_bench -- --engine parakeet --iterations 5
```

## Compare models and text paths

`scripts/murmur_pipeline_compare.py` measures every installed model on this
corpus: cold and warm latency, word errors, how steady live words are, memory,
and energy proxies. It also scores the same recognized text under several app
settings. Each measurement gets a fresh process, and nothing is downloaded.

```bash
python3 scripts/murmur_pipeline_compare.py
python3 scripts/murmur_pipeline_compare.py --models tiny.en --cold-trials 3
```

Reports (`report.html`, `report.md`, `report.json`, `raw.json`) go to
`~/Library/Application Support/Murmur Bench/comparisons`, or `--output-dir`.
They hold no transcript text. Run it on an otherwise idle Mac: the GPU and
Neural Engine counters cover the whole machine.

### Before adding a model or changing the default one

```bash
python3 scripts/murmur_pipeline_compare.py --check-stop --models cohere-transcribe-2
```

It dictates the corpus as one long recording through the app's own code, stops
every 5 seconds from 10 to 120, and prints the wait by length of dictation. It
exits with 1 when the median of any length is over 250 ms, measured on an M5 Pro;
set `--stop-budget-ms` on a slower Mac. A model that fails needs another
`StopStrategy` in `model_runtime.rs`. CI checks the same without a model, as
speech left to decode (`recording_stop_speed_tests.rs`).

`<clip>.intended.txt` holds what the speaker wants written, where that differs
from what is said (`8080` for "eight zero eight zero").

[Large speech model benchmark](../docs/large-model-benchmark.md) runs bigger open models on this
corpus, on an NVIDIA GPU.

## Apple M4 results

Measured on the same M4 MacBook and release binary on 2026-07-16. Each warm
number is the median of five sequential inferences. Model-load time is excluded
from inference and normally overlaps recording in Murmur.

| Fixture | Audio | Core ML warm | sherpa CPU warm | Speedup | Core ML WER | CPU WER |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| short | 2.38 s | 54.8 ms | 139.1 ms | 2.5x | 0.0% | 0.0% |
| medium | 7.27 s | 73.3 ms | 492.3 ms | 6.7x | 0.0% | 0.0% |
| long | 15.21 s | 109.5 ms | 832.7 ms | 7.6x | 9.5% | 4.8% |
| xlong | 28.50 s | 159.0 ms | 1576.2 ms | 9.9x | 12.0% | 4.8% |

Cached Core ML model loads after the first pass were 99-103 ms. One first load
immediately after a full release compilation took 14.6 seconds under heavy
machine load; a repeat after the build completed took 246 ms, followed by the
cached range above. First setup downloads and compiles approximately 470 MB and
is handled by Murmur's setup screen before recording becomes available.

The WER comparison is intentionally raw backend output. Core ML's errors in the
longest technical fixture include `Tauri` to `Tori`, `Parakeet` to `Para Key`,
and `sherpa-onnx` to `Sherpa Onx`; Murmur's post-model vocabulary correction may
repair some domain terms in normal app use, but the benchmark does not apply it.

## Retained dictation benchmark

Scores installed models on your own speech: clips the app stored because **Keep
recordings to improve accuracy** was on. Everything runs on this Mac.

```bash
python3 scripts/retained_benchmark.py opt-in    # separate from the app setting
python3 scripts/retained_benchmark.py review    # listen, then type the right text
python3 scripts/retained_benchmark.py run       # compare models on the dev split
python3 scripts/retained_benchmark.py run --split holdout --models MODEL_ID
python3 scripts/retained_benchmark.py opt-out   # erase references, splits, reports
```

- **Reference text** is what Murmur should have written, typed by a person. Murmur's own text is shown only on
  request (`/d`), and those clips are reported as their own stratum because
  accepting a model's draft favors that model.
- **Splits** are about 70% dev and 30% holdout within each duration and language.
  A clip keeps its split, except that an edited reference matching a dev clip moves
  to dev. Clips with the same words share a split. Pick a model on dev, then
  confirm it once on holdout; every holdout run is counted in the report.
- **Reports** hold word error rates with 95% intervals by duration, pace, content,
  reference method and language. Groups under five distinct texts are pooled.
- **Privacy:** inference runs with the network denied, and its transcripts are
  deleted before the report is written. A reference is stored beside its recording,
  so the app's 30-day expiry and **Delete recordings** erase it too. Because of that
  expiry, results from different months cover different clips.

A run stops if a clip has no detectable speech and prints that clip's name;
`exclude NAME` drops it. To try the whole flow without recordings, build a
synthetic store (macOS `say` plus the clips in `bench/audio`):

```bash
python3 scripts/retained_benchmark.py --store /tmp/rb/store --state /tmp/rb/state fixtures
python3 scripts/retained_benchmark.py --store /tmp/rb/store --state /tmp/rb/state run
```

## Vocabulary alias text evaluation

`vocabulary-aliases.json` is a backend-neutral deterministic transform corpus. It exercises the production Smart Correction and CLI composition path without loading an audio model:

```bash
cd app/src-tauri
cargo test transcript_transform::tests::vocabulary_alias_eval -- --exact
```

The corpus includes `Tori`/`Tory` -> `Tauri`, command casing, punctuation, ordinary-prose false positives, and idempotence. Backend independence is guaranteed by running after recognition; raw audio WER remains separately reported above.

## Developer vocabulary benchmark

`developer-vocabulary.json` holds 88 synthetic sentences: project names, coding
terms, near-homophones, and ordinary English that only resembles them. Scoring
replays committed recognizer output through the production settings resolver and
Smart Correction, so it needs no model or audio and gives the same result on
every machine:

```bash
cd app/src-tauri
cargo run --example vocab-bench -- score
```

It prints a report and writes `report.md` and `report.json` to
`target/vocab-bench`. For each setting the report shows:

- **Exact terms**: written as intended, including case and punctuation.
- **Format only, substituted, missing**: how the other terms went wrong, with
  what each one became.
- **Regression risk**: words that were right without the setting and wrong with
  it, and whether the decoder or Smart Correction caused it. The
  `perfect-recognition` lane feeds in correct text, so any change is a mistake.

`score` fails, and so does the Rust test
`committed_captures_do_not_regress_from_the_baseline`, when a setting loses an
exact term or breaks a word that `developer-vocabulary-baseline.json` does not
list. Improvements pass. To accept a reviewed change, run
`score --write-baseline` and commit the file.

After changing a sentence, its `spoken` text, or `userVocabulary`, record new
captures on an Apple Silicon Mac with Parakeet Ultra and Parakeet v3 Core ML installed, then review and
write the baseline:

```bash
cargo run --release --example vocab-bench -- capture
```

The captures come from macOS voices, not people. Use them to compare settings
and catch regressions, not to predict accuracy on real speech.

### Held-out sentences

`developer-vocabulary-heldout.json` has the same format plus `everyday`
sentences: plain dictation with no developer term. It was written before any
tuning, by an author who was not told how the correction would change. Tune
only on `developer-vocabulary.json`, and score a finished candidate once:

```bash
cargo run --release --example vocab-bench -- score --set heldout
```

The pass mark was fixed before the first run. Compared with **Technical app +
user vocabulary**, a candidate must:

- keep at least 70% of the words it fixes;
- break at most a quarter as many words, whatever the cause;
- break at most 1% of the words in ordinary sentences (`guard` and `everyday`);
- fix clearly more words than it breaks on every engine.

If a candidate changes after its held-out result is known, write a new held-out
set for the final numbers.

**Result so far.** One candidate has been scored, once, over two engines and
three voices. It rewrote a phrase of ordinary words only when the sentence also
held a software word (one in a technical app, two elsewhere), a code-shaped
name, or grammar that only fits a name. The rule is in commit `cbad2312`. It
missed the mark and is not in the app:

| Setting | Words fixed | Words broken | Broken in ordinary prose | Broken in perfect text |
| --- | ---: | ---: | ---: | ---: |
| Defaults | 0 | 0 of 9,311 | 0 of 5,063 | 0 |
| User vocabulary | 158 | 149 | 145 (2.86%) | 24 |
| Technical app + user vocabulary | 182 | 161 | 157 (3.10%) | 26 |
| Candidate, in a technical app | 135 | 74 | 70 (1.38%) | 11 |

On the tuning sentences the same rule kept all 81 fixes and left 5 breaks of
59, so that set alone is too easy to judge a rule by. Ordinary office sentences
about a due date or a user ID share their words with software, and real developer sentences
often hold no software word at all. Of the 161 breaks, 14 come from the decoder,
which no correction rule can undo.

These sentences have now been seen. Score the next candidate on a new set.

## Full pipeline observation

A separate native dev-app smoke recorded 4.47 seconds and pasted the exact
56-character result into TextEdit 176 ms after key release: 20 ms VAD, 108 ms
Core ML inference, and 37 ms clipboard plus native paste. This is one observed
smoke, not a production median.
