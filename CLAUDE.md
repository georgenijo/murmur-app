# Murmur

Privacy-first macOS voice-to-text app (Tauri 2, Rust, React). Dictation and
meeting transcription run locally. `AGENTS.md` is a symlink to this file.

Rules a check can enforce live in `scripts/` and `tests/`, not here.
`tests/test_agent_text.py` holds this file to a byte budget: turn a new rule
into a check before adding prose.

## Commands (from the repository root)

```bash
python3 scripts/build_capture_helpers.py   # once, before the first Rust build
(cd app && npx tsc --noEmit && npm test && npm run test:visual)
(cd app/src-tauri && cargo nextest run --workspace --lib)   # what CI runs
# only after changing tests/ targets or doc tests; the line above already ran the unit tests
(cd app/src-tauri && cargo nextest run --workspace --test '*' && cargo test --workspace --doc)
(cd app/src-tauri && cargo test -p murmur-dictation-core)
```

## Judgment calls no check enforces

- A behaviour bug (fails, flickers, timing, state, permissions, audio): reproduce it in the running native app before changing code and repeat the steps on the fixed build. A screenshot already reproduces an appearance bug.
- Test Murmur changes on the Mac mini, not the MacBook.
- Verify UI changes in the built native app, not a browser preview. Without native verification, open the PR as a draft.
- A layout fix gets a geometry or DOM assertion.
- Keep transcript, audio, clipboard, selection, and private-corpus content out of logs and reports.
- An async continuation rechecks that its recording generation still owns shared state before mutating it.
- Run benchmarks only when George asks.
