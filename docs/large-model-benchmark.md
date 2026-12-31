# Large speech model benchmark

`scripts/murmur_large_model_compare.py` runs large open speech models on an NVIDIA GPU, on the same
clips and with the same scoring as the [pipeline comparison](../bench/README.md#compare-models-and-text-paths).
It answers one question: how much accuracy is left for a bigger model to find? Nothing here ships in the app.

## Results

RESULTS_PLACEHOLDER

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
- **Either style** also accepts the clip's `.intended.txt`, so writing `8080` for "eight zero eight zero" is not an error.
- **Exact terms** follow the [developer vocabulary benchmark](../bench/README.md#developer-vocabulary-benchmark),
  but its committed numbers come from other voices. Compare only runs made from the same audio.
- **Speed** is left out when another program used the GPU just before or after the run.
- Run files contain what each model wrote, so point the tool only at synthetic or public audio.
