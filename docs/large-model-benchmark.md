# Large speech model benchmark

`scripts/murmur_large_model_compare.py` runs large open speech models on an NVIDIA GPU, on the same
clips and with the same scoring as the [pipeline comparison](../bench/README.md#compare-models-and-text-paths).
It answers one question: how much accuracy is left for a bigger model to find? Nothing here ships in the app.

## Results

Measured on 2026-12-31. **A bigger model is not where the accuracy is, on this test material.** Vocabulary is.

- On the clips, the four large models make 20 to 27 errors in 512 words, and Parakeet v3 makes 26 on the same
  machine. Gaps of a few words do not rank models.
- 70 of the 192 readings (25 of the 64 terms) are wrong in every model, large or small, and all of those
  terms are already in one of Murmur's word lists. Some cannot be heard at all: the voice says "standard error" and the text should be `stderr`.
- Murmur's correction adds 29 to 35 exact terms to every model, but it also breaks 21 to 27 words that were right,
  all in ordinary sentences.
- A word list given to the model while it listens did better in the large models that take one: Qwen3-ASR fixed 33
  words and broke 6, Whisper large-v3 41 and 16, Granite 48 and 25. It is not free: Whisper Tiny
  broke 86, mostly capitals, and Whisper large-v3 got stuck repeating "VMware" at the end of the longest clip, which is 50 of its 69 errors there.

The decoder's word list holds 21 of the 64 tested terms, and correction's lists hold 46, so those columns show the best case.

<!-- tables -->

**Word errors on the nine clips (512 words), scored as in the pipeline comparison:**

| Model | Plain | Plain + correction | Word list | Word list + correction |
| --- | --- | --- | --- | --- |
| Whisper Tiny | 38 (7.4%) | 33 (6.4%) | 31 (6.1%) | 30 (5.9%) |
| Parakeet v3 | 26 (5.1%) | 21 (4.1%) | n/a | n/a |
| Cohere Transcribe 2 | 21 (4.1%) | 16 (3.1%) | n/a | n/a |
| Qwen3-ASR 1.7B | 23 (4.5%) | 19 (3.7%) | 22 (4.3%) | 17 (3.3%) |
| Whisper large-v3 | 20 (3.9%) | 19 (3.7%) | 69 (13.5%) | 68 (13.3%) |
| Granite Speech 4.1 2B | 27 (5.3%) | 22 (4.3%) | 29 (5.7%) | 24 (4.7%) |
| Mac mini: Parakeet v3 | 28 (5.5%) | 23 (4.5%) | not reported | not reported |
| Mac mini: Parakeet Ultra | 29 (5.7%) | 24 (4.7%) | not reported | not reported |
| Mac mini: Whisper Tiny | 37 (7.2%) | 32 (6.2%) | not reported | not reported |

**The same runs, lenient score** (the Mac rows cannot be rescored: their reports hold no transcripts):

| Model | Plain | Plain + correction | Word list | Word list + correction |
| --- | --- | --- | --- | --- |
| Whisper Tiny | 25 | 20 | 19 | 18 |
| Parakeet v3 | 13 | 8 | n/a | n/a |
| Cohere Transcribe 2 | 8 | 3 | n/a | n/a |
| Qwen3-ASR 1.7B | 8 | 4 | 9 | 4 |
| Whisper large-v3 | 7 | 6 | 56 | 55 |
| Granite Speech 4.1 2B | 14 | 9 | 16 | 11 |

**Developer terms written exactly (64 terms, three voices, 192 in total):**

| Model | Plain | Plain + correction | Word list | Word list + correction |
| --- | --- | --- | --- | --- |
| Whisper Tiny | 73 | 105 | 107 | 132 |
| Parakeet v3 | 94 | 127 | n/a | n/a |
| Cohere Transcribe 2 | 101 | 135 | n/a | n/a |
| Qwen3-ASR 1.7B | 89 | 124 | 119 | 158 |
| Whisper large-v3 | 101 | 130 | 134 | 154 |
| Granite Speech 4.1 2B | 89 | 119 | 125 | 145 |

**Words fixed / broken against plain, same sentences (1,617 words, 528 in ordinary sentences):**

| Model | Plain + correction | Word list | Word list + correction |
| --- | --- | --- | --- |
| Whisper Tiny | 32 / 26 | 54 / 86 | 78 / 106 |
| Parakeet v3 | 33 / 25 | n/a | n/a |
| Cohere Transcribe 2 | 34 / 27 | n/a | n/a |
| Qwen3-ASR 1.7B | 35 / 25 | 33 / 6 | 71 / 30 |
| Whisper large-v3 | 29 / 26 | 41 / 16 | 58 / 40 |
| Granite Speech 4.1 2B | 30 / 21 | 48 / 25 | 64 / 42 |

**Speed and memory on an RTX 5080, one clip at a time, five passes:**

| Model | Speed vs real time | Peak GPU memory |
| --- | --- | --- |
| Whisper Tiny | 85x | 0.1 GB |
| Parakeet v3 | 112x | 3.0 GB |
| Cohere Transcribe 2 | 31x | 4.6 GB |
| Qwen3-ASR 1.7B | 15x | 4.6 GB |
| Whisper large-v3 | 22x | 3.4 GB |
| Granite Speech 4.1 2B | 15x | 4.8 GB |

<!-- /tables -->

**Limits:** the clips are few, clean and synthetic. A small gap here says nothing about quiet, noisy or accented speech,
where a larger model may help more. The vocabulary audio uses different voices from the committed captures. Parakeet's own
word list needs Core ML, so it was not measured here. Speeds come from a desktop GPU and do not predict a Mac.

## Run it

Python 3.12 and a 16 GB NVIDIA GPU are enough. Use a virtual environment outside the repository:

```bash
pip install torch==2.14.1 torchaudio --index-url https://download.pytorch.org/whl/cu130
pip install transformers==5.27.1 accelerate soundfile librosa sentencepiece "kokoro>=0.9"
```

Download weights yourself, into one folder per model. The tool runs offline and never fetches them.

| Engine | Weights | Revision | Licence |
| --- | --- | --- | --- |
| `whisper` | `openai/whisper-tiny.en` | `87c7102498dc` | Apache 2.0 |
| `whisper` | `openai/whisper-large-v3` | `06f233fe06e7` | Apache 2.0 |
| `parakeet` | `nvidia/parakeet-tdt-0.6b-v3` | `541d1f99c6b0` | CC BY 4.0 |
| `cohere` | `CohereLabs/cohere-transcribe-2.0` | `e7a14c47621a` | Apache 2.0 |
| `qwen` | `Qwen/Qwen3-ASR-1.7B-hf` | `bcd2b5b7f32b` | Apache 2.0 |
| `granite` | `ibm-granite/granite-speech-4.1-2b` | `823ca793aa` | Apache 2.0 |
| `speak` | `hexgrad/Kokoro-82M` | `f3ff3571791e` | Apache 2.0 |

```bash
tool=scripts/murmur_large_model_compare.py
# The bundled clips: without a word list first, then with the list Murmur gives its decoders.
python $tool transcribe --engine cohere --model weights/cohere --label "Cohere Transcribe 2" --output runs/cohere.json
python $tool transcribe --engine qwen --model weights/qwen --label "Qwen3-ASR 1.7B" --hints builtin --output runs/qwen-words.json
# The developer vocabulary sentences, read by synthetic voices.
python $tool speak --model weights/kokoro --output-dir audio/vocabulary
python $tool transcribe --engine cohere --model weights/cohere --label "Cohere Transcribe 2" \
  --corpus vocabulary --audio-dir audio/vocabulary --iterations 1 --output runs/cohere-vocabulary.json
python $tool report runs/*.json --small "Parakeet v3"
```

- **Word errors** use the app's normalization, so they compare directly with the pipeline comparison.
- **Either style** is the lenient score. It also accepts the clip's `.intended.txt`, so writing `8080` for "eight zero
  eight zero" is not an error, and neither is `p.m.` for `PM`. The `p.m.` rule was added after seeing Qwen's output; it
  applies to every model and changes only Qwen's runs without a word list.
- **Exact terms** follow the [developer vocabulary benchmark](../bench/README.md#developer-vocabulary-benchmark),
  but its committed numbers come from other voices. Compare only runs made from the same audio.
- **Speed** is left out when another program used the GPU just before or after the run.
- Run files contain what each model wrote, so point the tool only at synthetic or public audio.
