# Recurring transcription errors

Run the analyzer from the repository root with Python 3. It reads a local JSON
file and prints a versioned, counts-only summary. It needs no model, audio,
network access, or extra packages.

```sh
python3 -m scripts.murmur_error_analysis tests/fixtures/recurring_transcription_errors.json
python3 -m scripts.murmur_error_analysis /path/to/local-benchmark.json --stage delivered --top 3
```

For your own labeled data, use a JSON object with a `pairs` array. Each pair
contains a `reference` (the expected text) and a `hypothesis` (the observed text).
Use an empty string for a known empty result. For a local Murmur benchmark report
with text, use `--stage raw` (the default) or `--stage delivered`. Models are
reported by their one-based position in the input results array. Failed models
are counted as skipped. Keep inputs containing private text on your machine.

The tool uses minimum-edit word alignment with diagonal, deletion, then insertion
tie-breaking. It folds case and ignores punctuation outside internal
apostrophes. Words contain Unicode letters or numbers and their combining marks.
Languages that rely on dictionary-based word segmentation need separate
segmentation. For very long pairs, split both texts at corresponding boundaries
to fit the one-million-cell alignment limit.

- **Substitutions, insertions, and deletions** account for every word edit.
- **Phrases** group runs of two or more adjacent edits between matching words,
  including multiword omissions and additions. Their edits also appear in the
  word-operation totals.
- A **recurring pattern** appears in at least two input pairs for the same
  model and stage. A repeated error within one pair increases occurrences once
  per instance and supporting pairs only once.
- **Concentration** is the share of all word edits covered by recurring
  patterns, and by the top patterns within each group. Ranked rows contain
  counts only. The overall recurring share uses the three word-operation groups.
  A rate with a zero denominator is `null`.

The summary includes no transcript text, vocabulary, pattern hashes, fixture
IDs, model names, or model error strings. Keep even counts-only summaries local
when the size or error profile of the dataset is sensitive.
