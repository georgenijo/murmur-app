# Changelog

All notable changes to Murmur will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.81.6] - 2027-01-02

<!-- Release notes generated using configuration in .github/release.yml at 47a1324e4694d38a8bd9686c43e164c65fd4deb1 -->

## What's Changed
### Other Changes
* Analyze recurring transcription errors offline by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1422
* Add an opt-in benchmark over kept dictations by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1423
* Add an opt-in personal alias experiment with a held-out comparison by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1424
* Compare installed transcription models and text paths by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1425
* Add a developer vocabulary benchmark by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1426
* Fix cold starts and Cohere in the pipeline comparison by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1427
* Add a held-out vocabulary benchmark; the first safer-correction rule missed its mark by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1428
* Tell agents to test on the Mac mini, not the MacBook by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1429
* Benchmark large open speech models on Murmur's clips by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1430
* Keep Stop fast for every speech model by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1431
* Pin the Pace Trend test clock across New Year by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1432


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.81.4...v0.81.6

## [0.81.5] - 2027-01-02

Skipped after release validation failed. Its changes are included in 0.81.6.

## [0.81.4] - 2026-12-28

<!-- Release notes generated using configuration in .github/release.yml at e466daaf80b8378d435c385fb65a02a0e6105fd3 -->

## What's Changed
### Other Changes
* fix: stop sound cues from growing Murmur's memory by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1407


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.81.3...v0.81.4

## [0.81.3] - 2026-12-28

<!-- Release notes generated using configuration in .github/release.yml at 0a356aa859a28bf34892e476671555a50bea6507 -->

## What's Changed
### Other Changes
* Decode short and medium dictations with everything said before by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1420
* Show live words with Cohere Transcribe 2 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1421


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.81.2...v0.81.3

## [0.81.2] - 2026-12-27

<!-- Release notes generated using configuration in .github/release.yml at 483075d342a07725c673f515ec1edfe2b3eae337 -->

## What's Changed
### Other Changes
* Decode short gaps between words with Cohere Transcribe 2 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1419


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.81.1...v0.81.2

## [0.81.1] - 2026-12-27

<!-- Release notes generated using configuration in .github/release.yml at 2b2a4122b23290b4a0895553a731ca431d52196b -->

## What's Changed
### Other Changes
* Let the last word finish when a dictation is stopped by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1417
* Finish sentences while the user speaks with Cohere Transcribe 2 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1418


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.81.0...v0.81.1

## [0.81.0] - 2026-12-27

<!-- Release notes generated using configuration in .github/release.yml at c40f2e91b506d024bdb88b3f1f76445754398f51 -->

## What's Changed
### Other Changes
* Learn spellings from words corrected after a paste by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1413


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.80.1...v0.81.0

## [0.80.1] - 2026-12-27

### Added

* Cohere Transcribe 2, a more accurate speech model for Apple Silicon. Choose it in Settings, under AI & models. It is a 1.7 GB download and does not show words while you speak. ([#1412](https://github.com/georgenijo/murmur-app/pull/1412))

### Fixed

* The release check for the new speech helper. ([#1414](https://github.com/georgenijo/murmur-app/pull/1414))

**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.79.0...v0.80.1

## [0.80.0] - 2026-12-27

Not published. A faulty release check stopped the build. The changes are in 0.80.1.

## [0.79.0] - 2026-12-27

<!-- Release notes generated using configuration in .github/release.yml at 23870b4084c6791641c4697a453f3dbb64776fdc -->

## What's Changed
### Other Changes
* feat: default to Parakeet Ultra and give the decoder saved spellings by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1410
* feat: keep recordings privately for 30 days when asked by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1411


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.78.1...v0.79.0

## [0.78.1] - 2026-12-26

<!-- Release notes generated using configuration in .github/release.yml at f66943082046d4019311623c7a5959cc0923327b -->

## What's Changed
### Other Changes
* fix: stop Murmur crashing when the Live Words window idles out by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1408
* Release the main window's web process while it is closed by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1409


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.78.0...v0.78.1

## [0.78.0] - 2026-12-25

<!-- Release notes generated using configuration in .github/release.yml at b928f67fd4aa25fba25a3235d39dcaee7f5ce531 -->

## What's Changed
### Other Changes
* Score voice activity while recording with the batch VAD's own model by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1398
* Decode finished Core ML windows while recording (off by default) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1403
* Merge train: #1392 #1393 #1394 #1395 #1396 #1397 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1405
* perf(test): run local Playwright specs against a prebuilt bundle by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1393
* fix(scripts): build capture helpers in the target directory cargo uses by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1397
* ci: skip the macOS job on main when its inputs already passed by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1392
* perf(test): cap Vitest at four workers by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1394
* docs: stop repeating the Rust unit suite to reach integration tests by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1395
* perf(test): optimize the capture crate in dev builds by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1396
* Integrate the performance and test-speed batch (#1390-#1402) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1406
* Resume the default Core ML model install instead of starting over (off by default) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1390
* perf: count each meeting's segments from its own index range by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1391
* perf: open, rename and trash meetings without rechecking the whole database by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1399
* Skip the launch meeting backup when nothing changed (off by default) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1400
* perf: optionally mount only the meeting transcript lines near the viewport by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1401
* perf: keep long imported audio on disk instead of in memory (off by default) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1402


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.77.1...v0.78.0

## [0.77.1] - 2026-12-24

<!-- Release notes generated using configuration in .github/release.yml at 4873ebb43ff919ca419389b3ce1eb7284a71751f -->

## What's Changed
### Other Changes
* perf: cut Murmur's idle and dictation memory by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1389


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.77.0...v0.77.1

## [0.77.0] - 2026-12-19

<!-- Release notes generated using configuration in .github/release.yml at a83cf60162a4a9e4674ba26ba10d0b853f7d3fb0 -->

## What's Changed
### Other Changes
* Give Meetings a weekly Almanac and copy transcripts from the list by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1388


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.76.0...v0.77.0

## [0.76.0] - 2026-12-17

<!-- Release notes generated using configuration in .github/release.yml at 3a6000ecffd5949eb42ddc01aba5f94a6258b259 -->

## What's Changed
### Other Changes
* Float the Dictations dock and add transcript editing with optional spelling corrections by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1386
* perf: hibernate main WebView on macOS occlusion and eliminate 47Hz audio-level App re-renders by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1387


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.75.1...v0.76.0

## [0.75.1] - 2026-12-15

<!-- Release notes generated using configuration in .github/release.yml at 6fd2260dc582526987b7240ebf9dbeffedb88c31 -->

## What's Changed
### Other Changes
* perf: hill-climb core dictation path, storage, text pipeline, audio IPC, and React rendering by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1383
* perf: cut idle and active memory footprint across Rust and WebKit by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1384
* fix: isolate local build bundle id and guard Core ML E5RT cache against stalls by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1385


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.75.0...v0.75.1

## [0.75.0] - 2026-12-15

<!-- Release notes generated using configuration in .github/release.yml at 3436f6cf573998331fb5bbf4e59d1abd4e82e881 -->

## What's Changed
### Other Changes
* Bring Daybook to Murmur with a dated timeline and a quieter recording dock by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1382
* Warm Murmur’s default themes and simplify Home and history search by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1381


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.74.1...v0.75.0

## [0.74.1] - 2026-12-10

<!-- Release notes generated using configuration in .github/release.yml at aac05134f7519a3ef155eaf8e072b03d220007ea -->

## What's Changed
### Other Changes
* fix(ui): cap update sheets and tidy generated release notes by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1380


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.74.0...v0.74.1

## [0.74.0] - 2026-12-10

<!-- Release notes generated using configuration in .github/release.yml at c10860b8c3d6f55c828f881698969734281b0f08 -->

## What's Changed
### Other Changes
* ci: stabilize release Rust cache key, add cache hygiene, and trim release overhead by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1353
* ci: align release partial-cache restore paths with swatinem/rust-cache by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1354
* perf: cut cold release build time and cache size by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1355
* feat: lid-closed keyboard mode and press-to-set keys by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1356
* Settings: label-first rows, explanations move to hover hints by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1358
* feat(ui): make Insights glanceable and cut usage over-labeling by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1357
* fix(settings): retire the Customize hub and quiet the Shortcuts page by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1359
* fix(settings): put the back chevron beside the detail-page title by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1360
* fix(palette): single-line rows with icons and a clear selection by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1361
* fix(settings): single-line search results that match the sidebar and palette by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1362
* fix(overlay): give the notch one quiet glyph per state by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1363
* fix(ui): one compact notice shape for main-window banners and toasts by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1364
* feat(dialogs): one macOS sheet shell for About, Update and What's New by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1365
* fix(ui): one idea per onboarding step, quiet dot progress by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1366
* fix(ui): history rows lead with the text, metadata trails quietly by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1367
* fix(ui): one date voice, one "more" action, quiet row state, steady palette scan by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1368
* fix(notetaker): quiet idle status, consistent rows and transcript rhythm by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1369
* fix(ui): one toolbar shape, flat notices, and fewer words that say nothing by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1370
* fix(notetaker): transcript reads in paragraphs; a calm empty state that says how to start by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1371
* feat(ui): Insights opens with one sentence about your week; palette names read like a Mac menu by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1372
* feat(ui): one physical voice meter and a check that lands by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1373
* fix(ui): a ready app keeps the title bar quiet by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1374
* fix(notetaker): untitled meetings lead with their opening line by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1375
* fix(notetaker): say a meeting is transcript-only once by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1376
* fix(insights): move the goal and section switches into a view menu by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1379


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.73.1...v0.74.0

## [0.73.1] - 2026-12-08

<!-- Release notes generated using configuration in .github/release.yml at 11d79225736d294ac012b450c3910c6b1d30ee56 -->

## What's Changed
### Other Changes
* Defer Smart Destination post-paste settlement by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1352


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.73.0...v0.73.1

## [0.73.0] - 2026-12-07

<!-- Release notes generated using configuration in .github/release.yml at 9745cf1e7f50c1d62a80a653e29874b4f589857d -->

## What's Changed
### Other Changes
* Add a landing page in Murmur's own design language (extract-taste) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1348
* ci: gate the landing page and deploy it to GitHub Pages by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1349
* test: fix three flakes (first-run viewport resize, macOS ref case, ready-file race) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1350
* refactor: remove dictation shadow mode and the legacy admission oracle by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1351
* test(dictation): PD-20 follow-ups: pin the paired-claim lock, model parity, docs (#1192) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1229
* feat(telemetry): press-to-paste cohort on the Fleet watch (Refs #487) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1234


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.72.0...v0.73.0

## [0.72.0] - 2026-12-06

<!-- Release notes generated using configuration in .github/release.yml at 296810df526b9ac49a1eacfe77d86b82319366a8 -->

## What's Changed
### Other Changes
* test(visual): delete render-only Playwright tests and collapse redundant matrices by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1267
* ci: merge train workflow by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1266
* test(visual): demote DOM-only Playwright tests to Vitest and replace sleeps with virtual clocks by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1271
* Merge train: #1265 #1269 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1273
* test: fix CI flakes at the root by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1265
* ci: faster frontend lane by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1269
* Overnight features: Trash and Undo, polish pack, echo filter v2, private content out of logs by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1279
* Polish Settings search and Notetaker review and capture by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1272
* Improve read-time meeting echo detection by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1275
* Keep private content out of routine diagnostics by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1276
* Add Undo and a shared Trash for dictations and meetings by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1277
* Improve Murmur keyboard and screen-reader access by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1278
* Align Murmur feature docs and Settings help with current behavior by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1280
* ci: run Rust tests on Linux; one macOS job, only for native changes by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1270
* Merge train: #1281 #1282 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1288
* Reduce idle diagnostics work and long-import memory by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1281
* perf(ci): speed up accessibility axe-core shard by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1282
* fix(import): decode picked files in a sandboxed worker, fuzz the importer, and pin updater signature checks by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1286
* ci: scope the policy job to what changed by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1274
* perf(ci): run pure-Node Vitest suites in node env and jsdom suites in threads by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1303
* perf: replace capture worker parent polling with kqueue by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1291
* Merge train: #1298 #1301 #1304 by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1306
* Parse Rust source once across ratchet and mirror fixtures by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1298
* Speed up the compiled fake-permissions guard by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1301
* Remove eight mutation-verified duplicate dictation tests by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1304
* perf(ci): fast stylesheet-free getComputedStyle path in jsdom test setup by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1305
* perf(ci): speed up slow Vitest hot spots with zero mutation-score loss by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1307
* Warm the macOS CI cache and build native tests offline by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1297
* Merge train: #1283 #1284 #1285 #1287 (Program Round 2 native bug-hunt fixes) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1289
* fix(text,audio): clean scratch-that punctuation, dot clock times, and decode errors by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1283
* fix(ui): clear stale capture conflicts, gate discovery hint, and polish meetings/update copy by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1284
* fix(calendar,diagnostics): surface failed calendar prompt and wrap event summaries at word boundaries by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1285
* fix(overlay): convert overlay and preview to non-activating NSPanel for full-screen Spaces by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1287
* Move Linux Clippy and formatting to a dedicated matrix job by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1302
* Fix the shadow ready-handoff probe’s cross-thread lock race by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1318
* test(ci): prune 143 Stryker-redundant Vitest tests with zero mutation loss by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1345
* perf(ci): consolidate cold reloads across ui-compat Playwright specs by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1346


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.71.0...v0.72.0

## [0.71.0] - 2026-12-06

<!-- Release notes generated using configuration in .github/release.yml at b73b184528bf79b1580ed643037fde7a9d774f04 -->

## What's Changed
### Other Changes
* feat(insights): opt-in weekly pace trend card by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1247
* chore(agents): replace agent-facing prose with checks; prune text an ablation showed adds nothing by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1248
* fix(overlay): keep Live Words through pauses in long dictations by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1249
* fix(overlay): give every dictation ending its own cue; stop offering a retry that cannot paste by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1250
* fix(text): honour "no wait, make that", join dashed CLI flags, render "4 30 p.m." by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1251
* fix: UI polish from the native bug hunt (8 low-severity items) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1252
* fix: land native bug-hunt fixes #1253–#1259 together by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1260
* fix(delivery): join back-to-back dictations with a space and a lowercase continuation by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1253
* fix(meetings): start system audio without playback and wait for the macOS prompt by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1254
* fix(meetings): hide speaker echoes when a meeting plays on laptop speakers by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1255
* fix(settings): find every setting by its on-screen label; no spurious Customize back button by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1256
* fix(settings): Session limit commits on blur; key-only keycaps; anchored Aliases sheet by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1257
* fix(history): visible delete confirm; apply cleanup, aliases and numbers to imported files by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1258
* fix(meetings): round 3 UI fixes (N4–N7) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1259


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.70.0...v0.71.0

## [0.70.0] - 2026-11-28

<!-- Release notes generated using configuration in .github/release.yml at 638a26f9e24de55db23b07f49e1881abb6142c14 -->

## What's Changed
### Other Changes
* perf(dictation): gate toggle-stop previews and eliminate zero-offset duplicate decode by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1246


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.69.0...v0.70.0

## [0.69.0] - 2026-11-28

<!-- Release notes generated using configuration in .github/release.yml at d3d97bb4b983c628b2f9a53da22fd24e207736bf -->

## What's Changed
### Other Changes
* fix: purge refused auto-stop capture; overlay feedback on refused start (#1183, #1184) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1223
* docs: state the meeting audio-bundle size and completeness contracts (Refs #735) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1225
* feat(dev): fake permission provider for native onboarding tests (Refs #972) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1226
* fix(dictation): an unwinding stop or pipeline guard claims its terminal (PD-13, Refs #1191) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1227
* test: pre-scan visual-fixtures deps so a cold Vite server never reloads mid-test (Refs #1224) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1228
* test(dictation): cover the PD-25 earlier-take tombstone writes and its bound (Refs #1186) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1230
* fix(dictation): a double-tap during microphone cleanup shows the cleanup notice (Refs #486) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1233
* test(capture): offline AEC3 feasibility evaluation for meeting echo — no-go for shipped config (Refs #594) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1235
* feat(history): opt-in "Show what Murmur changed" comparison per transcript by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1236
* feat(insights): opt-in daily word goal with progress and streak by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1237
* fix(dictation): an unwinding stop or pipeline guard emits idle (Refs #1231) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1232
* feat(history): opt-in automatic deletion of old transcripts by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1238
* feat(history): select several transcripts and copy them as one block by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1239
* feat(vocabulary): opt-in saved-spelling suggestions from local history by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1240
* feat(history): opt-in app-profile tag and App filter in History by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1241
* feat(insights): opt-in personal bests card by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1242
* feat(palette): opt-in transcript search in the command palette by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1243
* feat(insights): opt-in "When you dictate" hour-of-day card by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1244


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.68.4...v0.69.0

## [0.68.4] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at 62d9270dfc745d9bfd03c7333070c3d582509296 -->

## What's Changed
### Other Changes
* perf(ci): run rust-macos as one job per feature set, build each once by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1217
* perf(build): overlap an incremental type check with tauri:build:local by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1219
* feat(overlay): hover the pill to unroll the wheel by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1222
* perf(ci): run the Python tests in parallel (pytest-xdist) and cut shadow-diff git spawns by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1220


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.68.3...v0.68.4

## [0.68.3] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at 89bbbe5a0c0210756b95828c2691b57ff3f755d2 -->

## What's Changed
### Other Changes
* fix(overlay): tighten the fitted pill's edges by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1216


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.68.2...v0.68.3

## [0.68.2] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at 1a9437749a040d5eaee9acc59d1a74792cb629ff -->

## What's Changed
### Other Changes
* perf(build): add tauri:build:local for ~3.5x faster local release builds by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1214
* perf(appearance): faster colour math (2,000-theme test 9.0 s to 4.9 s, suite -8%) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1210
* test(app): fix App.renderCounts flake ("expected 101 to be 100") by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1211
* build: sync vite output into dist so an unchanged frontend skips the ui recompile by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1212
* perf(build): build capture worker and helper in one target dir (-52% cold) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1208
* perf(test): cut Rust test time 3x (optimize syn in dev, parse sources once) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1209
* feat(overlay): fit the word wheel pill to its words and stop the back-and-forth roll by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1215


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.68.1...v0.68.2

## [0.68.1] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at 8ca60ab270ef1601b34fc4213a3b5047d946e53f -->

## What's Changed
### Other Changes
* fix(overlay): shrink the word wheel pill back to 224x34 and drop the band by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1213


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.68.0...v0.68.1

## [0.68.0] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at ca56e8f3e940672222824f13d53429ee647d0b16 -->

## What's Changed
### Other Changes
* feat(overlay): roll the pill's Live Words on a two-line word wheel by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1207


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.67.3...v0.68.0

## [0.67.3] - 2026-11-24

<!-- Release notes generated using configuration in .github/release.yml at 536494666a2a41b88e80c9e6735b45459c151775 -->

## What's Changed
### Other Changes
* chore(cleanup): remove dead Python helpers, unused imports and an orphan probe script by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1202
* perf(frontend): keep jszip out of the eager bundle by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1204
* perf(main): memoize PermissionsBanner against audio-level re-renders by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1205
* perf(startup): lazy-load main-window Settings and Meetings panels by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1206
* chore(cleanup): remove unused frontend files and dead exports by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1203


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.67.2...v0.67.3

## [0.67.2] - 2026-11-23

<!-- Release notes generated using configuration in .github/release.yml at bc07c11e5715403c7659a39862a756d80c52ba27 -->

## What's Changed
### Other Changes
* feat(overlay): show a missing or broken speech model on the pill and notch by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1200
* feat(overlay): slim floating pill with one line of live words by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1201


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.67.1...v0.67.2

## [0.67.1] - 2026-11-22

<!-- Release notes generated using configuration in .github/release.yml at 2dfa74e934d1b0e813621d2e2ebce99a1b02371b -->

## What's Changed
### Other Changes
* chore(dictation): clear refactor leftovers (stale comments, blanket dead-code allows) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1193
* fix(overlay): Live Words material stranded above its words after a hover by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1194
* fix(settings): clean up Speech-to-text model card and add repair action by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1199


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.67.0...v0.67.1

## [0.67.0] - 2026-11-20

<!-- Release notes generated using configuration in .github/release.yml at 5e65770fee80912456ee07cb50aa79a7df404592 -->

## What's Changed
### Other Changes
* Remove dead diagnostics: uncoded frontend logs, warning storm, #1082 shadow measurement by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1132
* perf: a real debug log level, less default volume, cheaper writes by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1131
* perf: run the main-thread watch only when armed by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1133
* perf(build): cut wasted local build work by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1134
* docs(dictation): lock-order note (refactor Stage 0a) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1135
* refactor(recording): DictationHost seam for start, stop and cancel (Stage 0a) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1136
* test(recording): seam-contract scenarios for the DictationHost ports (Stage 0a) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1137
* test(dictation): Stage 0b golden characterization scenarios by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1138
* refactor(dictation): Stage 1a dictation-core crate, types and admit() by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1139
* refactor(dictation): Stage 1b route admission through admit() by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1141
* test(dictation): Stage 1 PD witnesses and C4.9 contract tests by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1140
* refactor(dictation): Stage 2a-0a core_history and the C4.9 owner marker gate by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1142
* refactor(dictation): Stage 2a-0b field adapter, PersistedCore commit and SP5 ratchet by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1143
* refactor(dictation): Stage 2a-0c executor skeleton and its C4.9 contract tests by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1144
* refactor(dictation): Stage 2a-1 lifecycle events through decide_* by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1145
* refactor(dictation): Stage 2a-2 stop family through decide_* (1/2: crate decide functions) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1146
* refactor(dictation): Stage 2a-2 stop family through decide_* (2/2: shell wiring) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1147
* refactor(dictation): Stage 2a-3 cancel family through decide_* by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1148
* refactor(dictation): Stage 2a-4 start family through decide_* (4a: start request + capture result) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1149
* refactor(dictation): Stage 2a-4 start family through decide_* (4b: start context + ready publish) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1150
* refactor(dictation): Stage 2a-5 legacy process_audio through decide_* by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1151
* refactor(dictation-core): DictationCore::handle routes an Input to its decide function (Stage 2c-1a) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1155
* test(dictation): Stage 2b/4 historical bug replays (C13.3) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1152
* ci(rust-macos): run the dictation-core C13.3 bug replays by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1161
* Stage 2b-1: property harness (C7.5) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1153
* test(ratchet): scan the real tree once, plant probes in an in-memory overlay by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1164
* feat(dictation): shadow-mode infrastructure behind the dictation-shadow feature (Stage 2c-1b) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1156
* test(property): let a due command compete with a ready delivery (#1159) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1165
* test(property): model the main window's stop guard; match caller and boundary in ordering tests (#1167) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1168
* test(property): route the harness through DictationCore::handle, model the main-window start reply (#1160, #1162) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1169
* test: pre-cutover shell coverage (#1160 shell items, #1162 fake fidelity, #1166 flake) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1170
* Stage 2c-2: live shadow capture sites, E7/E8 proofs, soak runbook by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1163
* test(dictation): E8 covers PD-1 to PD-25; PD-25 fixtures; positive ready side-task handoff by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1172
* refactor(shadow): stage 2c soak evidence and fuller reply comparison (S1-S4, S7) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1173
* test(shadow): fix a start-up ordering race in the unavailable-recorders test by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1175
* ci: cover the dictation-shadow feature, scope the diff check, add soak verdict tooling (D-S2c-15 B) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1174
* test(vad_stream): make the stop handoff test deterministic by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1176
* refactor(dictation): Stage 2c lifecycle cutover - persisted core as authority (C9.7) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1177
* refactor(dictation): stop cutover - persisted core as authority for the stop entries (Stage 2c) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1178
* refactor(dictation): cancel cutover - persisted core as authority for the cancel entry (Stage 2c) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1179
* refactor(dictation): Stage 2c start-family cutover by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1180
* fix(dictation): a stale scoped stop no longer takes the terminal another stop owns (PD-25, #1157) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1181
* fix(dictation): a failed capture cancel no longer claims a terminal for a recording that goes on (PD-21) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1185
* fix(recording): a timed-out start no longer leaves a Cancelled performance claim for a run that never began (PD-24) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1187
* fix(dictation): a repeat Ready for a live recording no longer claims a Superseded terminal (PD-23) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1188
* fix(recording): a start during a retiring capture's cleanup no longer strands the app in Recovering (PD-18, PD-19) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1182
* fix(dictation-core): a supervisor Idle for a finished recording claims no terminal (PD-22, retires PD-2) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1190
* fix(dictation-core): a processing cancel owns both ledgers or neither (PD-20) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1189


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.66.2...v0.67.0

## [0.66.2] - 2026-11-15

<!-- Release notes generated using configuration in .github/release.yml at 4fbc1877d973d09d53fd224bbd5f3bdc10ac24f9 -->

## What's Changed
### Other Changes
* fix(overlay): keep the pill's blur fitted to the capsule by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1129
* perf: build the Diagnostics and Live Words webviews on demand by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1130


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.66.1...v0.66.2

## [0.66.1] - 2026-11-14

### Fixed

- Typing while holding the dictation trigger no longer ends the dictation
  (#1109). Space is ignored as soon as the recording starts, and any other key
  once the hold has lasted one second; only releasing the trigger stops the
  recording. Another key in the first second still ends the hold, so a slow
  chord such as Shift+arrow selection or Fn+arrow navigation ends the short
  recording it started instead of running on. Double-tap recordings already
  ignored typed keys. Known limit: if the trigger's release is missed, typing
  no longer ends the hold; tap the trigger, or press Escape to discard the
  recording.

## [0.66.0] - 2026-11-12

<!-- Release notes generated using configuration in .github/release.yml at 0ffda8cb1c1b8af33195289ae821c8327d4d585b -->

## What's Changed
### Other Changes
* perf(launch): move launch-time I/O off the main thread (workstream C) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1115
* perf(diagnostics): name main-thread freezes (workstream A) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1116
* perf(overlay): remove popover and overlay main-thread stalls (workstream B) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1117
* perf(dictation): shorten stop-to-pasted safely (workstream D) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1118
* perf(vad): incremental Silero VAD during capture, default off (workstream E1) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1119
* perf(asr): decode while speaking via preview reuse, default off (workstream E2) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1120
* fix(onboarding): concentric segmented-control corners; remove Try it out from final step by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1122
* perf: Murmur speed run integration (workstreams A–E) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1121
* fix(permissions): recover from stale microphone and Accessibility grants without a manual quit by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1123


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.65.0...v0.66.0

## [0.65.0] - 2026-11-11

### Removed

- **Modes are retired.** The Settings → Modes page, custom Modes and their
  import/export, browser site rules, the ⌘K and menu-bar "Next recording" rows,
  the overlay Mode chip and cycling, the browser-sites discovery hint, and the
  Mode breakdowns in Insights and history are gone, along with six native
  commands (`get_mode_runtime_status`, `set_next_recording_mode`, `cycle_mode`,
  `clear_temporary_mode_override`, `probe_browser_site`, `read_modes_file`).
  Recording modes (Hold Down, Double-Tap) and Writing Styles are unchanged.
- **Personal Knowledge, custom Voice Commands and Correct and Teach are
  retired.** The Settings → Knowledge and Voice commands pages, the Teach action
  on the newest History entry, and the first-use "teach a correction" hint are
  gone, along with seventeen native commands (thirteen Knowledge commands,
  including `preview_voice_command`, and four Correct and Teach commands). The
  built-in spoken commands (`period`, `comma`, `question mark`, `open paren`,
  `close paren`, `new line`, `new paragraph`, `scratch that`) and their on/off
  switch stay; the switch is now labelled **Spoken formatting**. Vocabulary and
  aliases are unchanged, and aliases still cannot reuse a built-in spoken
  phrase.

### Migration

The first launch after upgrading folds each Mode into your settings once:

- A profile bound to a Mode keeps that Mode's writing style, auto-paste,
  cleanup, smart formatting and command formatting as its own overrides, except
  where the profile already sets that value itself.
- If your global Mode was not Everyday, its auto-paste, cleanup, smart
  formatting and language become your global settings, and its model does too
  when that model is installed. Profiles that were bound to a different Mode
  and left a value to the global setting keep their old behavior through a
  pinned override.
- A profile bound to a project-context Mode that already lists project roots
  keeps project context enabled.

What no longer applies:

- The global Mode's writing style, command formatting, vocabulary policy and
  project context no longer reach apps that have no profile. The writing style
  controls more than tone: it also decides whether correction, cleanup steps,
  spoken commands and prose or number formatting run. For example, an app with
  no profile that used a global Verbatim Mode now gets your global correction,
  spoken-command and formatting settings, including spoken-number formatting.
  Give the app a profile with a writing style to keep the old behavior.
- A profile that followed a global project-context Mode without being bound to
  one loses that context.
- A model or language set on a Mode that was bound to a profile is dropped; the
  global model and language apply.
- A profile bound to a disabled or missing Mode used to record as verbatim, with
  no auto-paste and no command formatting. It now follows its own overrides.
- The Technical vocabulary policy has no replacement. A Code / technical
  writing style or project context still enables developer vocabulary.
- Old Mode data in history and statistics is ignored, never shown or exported.

### Your knowledge folder

Murmur no longer opens, reads, migrates, or deletes your old knowledge data. It
stays on disk in `<appdata>/knowledge/` (`knowledge.sqlite3`, with its
`backups/` and `quarantine/` folders). If you used Voice Commands or Correct and
Teach, export from Settings → Knowledge before updating; afterwards you can
delete this folder.

Old statistics, history entries and discovery hints that mention these features
are ignored, never shown or exported. Any leftover legacy `voiceCommands` list in
your settings file is dropped on the next save; earlier releases had already
moved those entries into the knowledge store.

## [0.64.3] - 2026-11-11

<!-- Release notes generated using configuration in .github/release.yml at 1bd443f63cc2f1dcb963f4556b976e49bf35a524 -->

## What's Changed
### Other Changes
* chore: remove dead docs, evidence, spikes, AEC spike tool and unused icons by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1111
* Paste before the live-preview hide, plus main-thread diagnostics by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1112


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.64.2...v0.64.3

## [0.64.2] - 2026-11-11

<!-- Release notes generated using configuration in .github/release.yml at 136506797035b5852aa8a089301d250c3097c589 -->

## What's Changed
### Other Changes
* docs: rewrite the README with a simpler layout and new graphics by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1108
* fix(settings): smooth Advanced collapse, tighten speaker labels, match chevrons by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1110


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.64.1...v0.64.2

## [0.64.1] - 2026-11-11

<!-- Release notes generated using configuration in .github/release.yml at d4130dfe28fb499a11a137b09eb51445892c0e23 -->

## What's Changed
### Other Changes
* ci: fix rust-macos sherpa-onnx link failure by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1107
* test: remove screenshot baselines by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1106
* fix(ui): compact update notes, tidy Home header, fix Insights hovers by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1105


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.64.0...v0.64.1

## [0.64.0] - 2026-11-11

<!-- Release notes generated using configuration in .github/release.yml at f35db07201e9b8e1b652a00e2f25ed058f9e3ab8 -->

## What's Changed
### Other Changes
* feat: Fn/Globe dictation trigger with key-down capture by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1102


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.63.4...v0.64.0

## [0.63.4] - 2026-11-11

### Fixed

- Remove obsolete Settings status banners, unify Customize and AI navigation rows, use parent-labelled back controls with closeable editor sheets, keep Recording's live-level track visible and space it below microphone help, flatten Diagnostics controls, simplify Performance Lab comparison controls, give onboarding permissions one action and one skip label, standardize meeting naming controls, simplify the Notetaker status strip, and shorten Settings copy.

## [0.63.3] - 2026-11-11

### Fixed

- Consolidate Settings cards and Advanced disclosures, compact Meetings and single-variant theme cards, and standardize editor controls, labels, and actions.
- Soften auxiliary dialog outlines and actions, prevent meeting-speaker truncation, and hide the collapsed-sidebar privacy dot.

## [0.63.2] - 2026-11-11

### Fixed

- Soften shared secondary-control borders, replace nested Text & vocabulary tiles with standard navigation rows, clarify clipboard-first Auto-paste behavior, and remove the redundant Settings title divider.
- Make Settings callouts visibly distinct across built-in themes.
- Make active theme variants unmistakable in Appearance, and compact theme cards by removing redundant preview captions and status rows.

## [0.63.1] - 2026-11-10

### Fixed

- Allow meeting deletion when the app data root has a symlinked ancestor, while preserving no-follow rejection for the meeting-store root and audio directories.
- Show Settings editors such as Project scan as a clearly raised sheet over a dimmed Settings window instead of a panel that blended into the page behind it.

### Changed

- Project scan no longer appears in the Settings sidebar when Developer terms is on; open it from Text & vocabulary → Advanced → Manage project scan.

## [0.63.0] - 2026-11-10

<!-- Release notes generated using configuration in .github/release.yml at 50d3323d7f10e42021fd8e6d966823c9c1ee2c1e -->

## What's Changed
### Other Changes
* UI redesign: Home, Notetaker, Insights, Settings, first run (integration) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1094
* Implement approved Home, sidebar, and shared secondary controls by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1087
* feat(ui): redesign first-run setup and auxiliary dialogs by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1088
* Implement the approved Insights redesign by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1089
* Redesign Settings with grouped rows and real theme previews by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1090
* feat(ui): implement approved Notetaker redesign by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1091


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.62.2...v0.63.0

## [0.62.2] - 2026-11-10

<!-- Release notes generated using configuration in .github/release.yml at d6f360c6db61fa5ee2ae2e51f6e86cfdfe8ddae5 -->

## What's Changed
### Other Changes
* feat: schedule automatic patch releases by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1013
* revert: remove scheduled automatic patch releases by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1016
* chore: remove stale agent skills and swarm prompt by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1024
* docs: archive and discontinue the GPUI rewrite by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1077
* fix(onboarding): keep model download status visible by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1078
* docs: reproduce visible bugs first; native UI work runs on a Mac by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1080
* perf: stop waiting on the homophone engine during dictation (#1081 phase 1) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1083
* perf: attribute paste-stage latency and move the diagnostic window lookup off the delivery path (#1081 phase 2) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1084
* perf: shadow measurement for early final decode (#1081 phase 3) by @georgenijo in https://github.com/georgenijo/murmur-app/pull/1082


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.62.1...v0.62.2

## [0.62.1] - 2026-11-05

<!-- Release notes generated using configuration in .github/release.yml at fdf8f46fa1d6e08c279e009916ddea8c84f59a9a -->

## What's Changed
### Other Changes
* fix: resume microphone preview after dictation by @georgenijo in https://github.com/georgenijo/murmur-app/pull/974
* Remove trigger key menu headings by @georgenijo in https://github.com/georgenijo/murmur-app/pull/973
* fix(settings): smooth Recording folds and stabilize scrolling by @georgenijo in https://github.com/georgenijo/murmur-app/pull/975
* Add a release button with automatic OTA verification by @georgenijo in https://github.com/georgenijo/murmur-app/pull/976
* docs: add the GPUI rewrite plan draft by @georgenijo in https://github.com/georgenijo/murmur-app/pull/977


**Full Changelog**: https://github.com/georgenijo/murmur-app/compare/v0.62.0...v0.62.1

## [0.62.0] - 2026-11-05

### Changed

- Redesign first-launch setup with a centered, Apple-style layout, permission status pills, and direction-aware step transitions. The microphone prompt now appears on its own when you reach that step, granted permissions advance the wizard automatically, and Murmur returns to the front after you allow Accessibility in System Settings. Return on Welcome starts setup, and the step content scrolls without a visible scrollbar (#969).

## [0.61.0] - 2026-11-05

### Removed

- Remove the local LLM helper and the features built on it: selected-text rewrite, correct last dictation, and meeting summaries. Meetings still record and transcribe with speaker labels. Leftover rewrite diagnostic captures are deleted on first launch (#967).
- Remove Voice Query and Assistant conversations. Saved query and conversation history is deleted on first launch because it can no longer be viewed or removed in the app (#968).

## [0.60.3] - 2026-11-04

### Added

- Cancel or go Back during a model download, and resume an interrupted download where the server supports it (#947).
- Check free disk space before downloading and extracting a model (#957).

### Fixed

- Refresh stale update discoveries before downloading so a newer release can install in one update cycle (#836).
- Keep stop shortcuts and stop controls working when setup is rerun during dictation or a meeting (#943).
- Disarm recording hotkeys behind the missing-model download screen (#954).
- Stop ⌘, ⌘K and open-settings during setup from opening Settings or the palette after setup completes (#956).
- Fail slow model downloads only when they stall, not after a fixed 15-minute total (#947).
- Stop marking every model Installed when the model catalog check fails (#945).
- Show installed Whisper Tiny, Small and Medium in the setup model picker (#946).
- Finish setup only after the model configuration is confirmed (#951).
- Keep the user's model choice when going Back to the Model step (#955).
- Show the System Audio denial banner reliably, and subscribe meetings to permission changes (#953).
- Allow re-checking System Audio permission after it shows Granted (#948).
- Hold background update notifications until setup is finished (#949).
- Move focus to each setup step's heading and announce permission errors (#950).
- Correct model, ggml and event payload docs, and hide the dev-build permission Reset that targeted the wrong app identity (#952).
- Build the local-LLM helper without OpenSSL so signed release builds work on the current macOS runner image (#966).

## [0.60.1] - 2026-11-04

### Changed

- Reduce double-tap dictation startup delay by preparing an idle capture helper after the first clean tap, without opening the microphone or capturing audio before confirmation (#938).
- Show helper preparation outcomes and more detailed microphone startup timings in performance diagnostics (#938).
- Skip unused Rust packaging outputs during CI tests and refresh dependency caches when the build recipe changes (#942).

### Fixed

- Cancel double-tap preparation when other keys, mouse buttons, scrolling, or settings changes invalidate the gesture (#938).

## [0.60.0] - 2026-11-04

### Added

- Show changes from every release since the installed version in the update dialog and post-update What’s New (#939).

### Fixed

- Preserve the current scroll position when opening or closing Advanced settings (#941).

## [0.59.5] - 2026-11-04

### Changed

- Use shared settings cards and controls in Modes, and place theme variant labels below their color orbs with badges separated from option counts (#937).
- Reuse prebuilt Rust test binaries in CI, include capture-helper tests in the workspace selection, and use two workers per macOS visual-test job (#936).

### Fixed

- Keep expanded Advanced settings rows aligned with their card edges, and fold Smart Auto-Stop and remote-speaker model details with their parent toggles (#937).

## [0.59.4] - 2026-11-04

### Fixed

- Preserve microphone helper shutdown timing in the correct recording’s diagnostics, even when shutdown finishes after the result is delivered (#928).

## [0.59.3] - 2026-11-04

### Changed

- Prepare dictation resources during native launch, choose the stop tail by trigger while overlapping the capture helper exit, and back off homophone timeouts while exposing stage cost.
- Measure gesture-to-mic-ready latency in the performance harness.

### Fixed

- Complete every sealed teardown and clarify the standby fallback.
- Preserve speech and cleanup guidance across the stop handoff.
- Remove the native controls inset in fullscreen (#910).
- Reserve native chrome independently of sidebar rails.

## [0.59.2] - 2026-11-03

### Changed

- Shorten Settings descriptions to one-line blurbs while keeping standby, history, and routing details accurate (#907).

### Fixed

- Fix squashed Settings search result rows (#905).
- Fix four Settings layout bugs: the Advanced inset, microphone list, disclosure row, and model card (#906).

## [0.59.1] - 2026-11-03

### Changed

- Make Customize destinations independent and consistently named, simplify Voice Query and Knowledge help, and distinguish local dictation and rewriting from optional provider connections (#877, #889, #893, #895, #896, #900).
- Add month and weekday labels, a visible date range, and an accessible Daily values table to the Insights activity calendar (#877, #898).

### Fixed

- Name settings controls for accessibility, keep menus usable near window edges and during disclosure animations, and preserve settings search targets and keyboard focus (#877, #878, #879, #885, #890, #891, #892).
- Keep command drafts until explicitly discarded, restore dialog focus to the correct control, and keep editor actions visible in short windows, including after resetting a custom theme (#877, #880, #881, #901).
- Require an explicit confirmation before deleting all Voice Query history, with safe cancellation and accurate busy and failure states (#877, #884).
- Improve selected-text review contrast with an opaque surface and clearer labels, shortcuts, and diff colors (#877, #882).
- Give meeting action items room to edit their task, owner, and due date in narrow panes (#877, #888).
- Keep default command-palette groups together while preserving search ranking (#877, #899).
- Apply microphone standby and pre-roll settings immediately without restarting Murmur (#904).
- Bring Murmur's main window forward after an update restart (#902).

## [0.59.0] - 2026-11-03

### Changed

- Redesign the floating recording pill with a native macOS HUD material, clearer state labels and waveform, and a segmented control strip that expands upward. The pill and Live Words follow the system’s Light or Dark appearance (#876).

### Fixed

- Keep the Live Words background aligned while text wraps during hover animations, and restore native material correctly when an overlay window is recreated (#876).
- Open Settings on General by default (#875).

## [0.58.2] - 2026-11-02

### Fixed

- Follow the Dock live with the floating pill: it rises clear of the revealed Dock, including magnified icons and their labels, and settles back once the Dock hides (#874).
- Keep Live Words attached to the overlay while its hover controls open and close, without the large gap and snap on hover-off (#874).
- Remove the duplicate recording dot from Live Words and centre the pill's waveform row (#874).

## [0.58.1] - 2026-11-01

### Fixed

- Lift the floating pill clear of an auto-hidden bottom Dock, sized from your Dock icon size, so the revealed Dock no longer covers it (#873).
- Close the floating pill's hover controls smoothly: width and height now shrink together without the snap to a wide bar or the bounce (#873).
- Keep the recording timer and controls running when the overlay switches between the notch and the floating pill (#873).

## [0.58.0] - 2026-11-01

### Added

- Add a Floating pill recording overlay: hidden until you dictate, then a dark capsule with a live waveform at the bottom centre of the screen. Choose it in Settings → General → Recording overlay (#871).

### Changed

- Restore the dark notch island with smooth, frame-stable motion. The island widens inside the menu bar while recording and replaces the dot field with a lightweight waveform (#871).
- Turn Live Words on by default and show it again while the notch is active, below the notch or above the pill (#871).
- Skip native window updates when the overlay frame does not change, which removes dropped frames between recording states (#871).

### Fixed

- Keep the notch island centred on the display after switching from the pill with a side Dock (#871).
- Keep a Live Words opt-out when a companion window holds an older settings cache, and keep the preview hidden when the settings file is missing or unreadable (#871).

## [0.57.0] - 2026-10-31

### Added

- Add a voice-responsive dot-matrix recording island with opt-in attached Live Words, notch and below-menu-bar placement, and Sweep, Flow and Pulse processing styles (#852).

### Changed

- Draw the macOS dot field with Metal while retaining a Canvas fallback, spring motion, Reduce Motion support, and existing recording and delivery priorities (#852).

### Fixed

- Apply Live Words and animation changes immediately across windows. Preserve opt-out when quick controls update settings, and reconcile their backend state if persistence fails (#852).

## [0.56.0] - 2026-10-30

### Added

- Add the built-in OpenCode theme while preserving active imported themes during ID migration (#847).

### Changed

- Apply T3-inspired typography, menus, tooltips, control corners, focus treatment and motion rules (#853).
- Unify settings row spacing, dividers, control sizes, reset actions and responsive layouts (#848).
- Fold advanced settings and open detailed editors in sheets with reliable caller focus restoration (#849).
- Refine copy, default and destructive keyboard actions, dialog validation, and modal focus handling (#850).
- Restore native window bounds across displays, reveal windows after first paint, preserve traffic-light clearance when zooming, and add a collapsible, resizable Home sidebar (#854).

## [0.55.0] - 2026-10-30

### Added

- Optional warm microphone standby and bounded pre-roll to protect the first word of the next dictation; off by default (#828).
- Experimental local Smart Turn auto-stop for hands-free dictation, with an explicit model download and the existing silence timer as fallback; off by default (#834).
- Experimental on-device homophone correction with a bounded fallback; off by default, with real-speech benefit still unproven (#833).
- A “Never on power adapter” model-idle option and a cold-model-load summary; the default remains five minutes (#831).
- Content-free full release-to-paste timing, including the hotkey-to-command hop (#826).
- Local accuracy-corpus export and model comparison tooling with punctuation, capitalization, and term-hit metrics (#827).

### Fixed

- Drain queued microphone samples when recording stops and retain a 50 ms dictation release tail to reduce clipped final words (#829).

### Developer

- Add a Core ML preview-decode reuse experiment behind the disabled-by-default `preview-decode-reuse` Cargo feature. Ordinary release builds keep whole-clip final decoding (#830).
- Record a no-go for decode-time vocabulary biasing: the tested CTC rescoring approach did not justify a second recognition runtime (#832).

## [0.54.0] - 2026-10-29

### Changed

- Redesign Home as a single prompt-style recording bar with this month's usage in its footer, a flatter setup checklist with a progress meter, and a consistent corner radius, colour, and monospace metadata (#824).

## [0.53.0] - 2026-10-28

### Added

- Format spoken numbers according to the current Mode: keep small prose counts as words and handle technical identifiers, times, dates, versions, ports, and ordinals more accurately.
- Correct common developer vocabulary using Mode and nearby-word context, while preserving names and unrelated words.

### Fixed

- Apply taught corrections containing digits after number formatting, without repeating corrections or overriding explicit vocabulary.
- Prevent ordinary typing with Shift, Option, or Control from starting dictation by briefly arming modifier-only hold shortcuts before capture begins.
- Stop idle memory growth from background macOS application checks.
- Rotate logs during long-running sessions and preserve log history and upload positions across rotation.
- Remove typed-key identities from diagnostic logs and queued uploads.
- Restore fleet log uploads when retained logs reach their size limit, and keep dashboard and history searches responsive as history grows.

## [0.52.2] - 2026-10-23

### Fixed

- Keep the collapsed overlay from intercepting clicks after brief pointer re-entry.

## [0.52.1] - 2026-10-20

### Fixed

- The menu bar icon is no longer always white. Like other menu bar icons, it
  now switches between dark and light so it stays visible on light and dark
  menu bars.

## [0.52.0] - 2026-10-18

### Added

- Keep a Check for Updates button beside Settings so you can check from the main window and open available updates directly.

## [0.51.17] - 2026-10-18

### Fixed

- Restore automatic paste when an app cannot answer the live Accessibility focus query, while still refusing delivery when another app is focused.
- Keep the floating overlay centered in the menu bar on displays without a notch instead of moving it when switching apps.

### Improved

- Add content-free paste focus diagnostics to help explain missed deliveries.

## [0.51.16] - 2026-10-17

### Fixed

- Keep the main window header and sidebar fixed while scrolling Home and Assistant.
- Use matching sidebar widths in Home and Settings, including compact windows.
- Align Search and Filter controls and prevent Search focus from shifting the toolbar.
- Preserve the Assistant reading position across reconnects and follow new content only when already at the bottom.

### Improved

- Avoid rendering unchanged saved Assistant responses again while typing a draft.
- Bring the Assistant empty-state prompt, suggestions and composer together.
- Fit the recording status control to its content and improve transcript readability.

## [0.51.15] - 2026-10-17

### Fixed

- Ignore secondary mouse buttons on Delete All controls and support assistive
  click activation with a separate confirmation.
- Let Notetaker load meetings beyond the first 50 and keep interrupted badges
  readable in narrow windows.
- Save Paste Delay changes made with the keyboard or accessibility controls.
- Recheck the foreground app immediately before posting a paste, fence expired
  retry attempts, and restore focus after a cancelled destination handoff when
  Murmur still owns that handoff.
- Keep hold-to-record start and release events ordered during hold promotion.
- Show final inference queue time separately from model preparation time.

### Improved

- Skip live previews when the model is busy or unavailable, distinguish preview
  diagnostics from final results, and record content-free preview/VAD disagreements.
- Wake passive microphone topology watchers on events instead of frequent polling.
- Clarify idle keyboard diagnostics and document the actual 50 ms retrigger gap.

## [0.51.14] - 2026-10-17

### Fixed

- Keep the floating overlay in its proven menu-bar slot when opening status
  menus or Murmur Settings temporarily makes menu titles unreadable. Fresh
  crowded menus and display changes still re-evaluate placement.

## [0.51.13] - 2026-10-15

### Dictation

- With Smart destination on, a dictation you start in one app and finish in
  another app with a text field now pastes into the app you finished in, the
  same as with Smart destination off. Previously Murmur checked the paste
  against the app where you started, saw a different app in front, and left
  the text on the clipboard. This caused most of the recent missed pastes.
  Switching to an app with no text field, such as a screenshot tool, still
  hands the text back to the original field.
- Diagnostics now name why a paste was held back (app changed, field not
  editable, or clipboard changed) and why a paste was checked against the app
  where the recording started.

### Home

- The recording bar and monthly summary share one strip, and the dictation
  list now spans the full width. Each day is one grouped list, copy and more
  actions appear on hover or keyboard focus, and times read `3:26 PM` instead
  of `03:26 PM`.

### Meetings

- The Notetaker header is now one compact status bar, and the meeting list is
  grouped by day with the title, time, a one-line preview, and duration. Only
  incomplete meetings show a status badge.
- Meeting search runs as you type. Delete All Meetings moves into the list's
  menu and needs a press-and-hold to confirm.
- The meeting detail view has one header, a single Play/Pause audio control,
  and a Speakers menu beside the transcript.

### Assistant

- Previous queries no longer collapse into a narrow column in smaller
  windows, and answers render as formatted text under their question instead
  of showing raw Markdown markers.

## [0.51.12] - 2026-10-14

### Overlay

- Keep the live transcription preview directly beneath the floating pill on external displays, including while its controls expand or its calibrated position changes.
- Keep calibration consistent when apps or displays change, show the movement limits the current display can honor, and preserve the requested offset when temporarily clamped.
- Remove unsupported dragging from the anchored pill so it cannot be moved to a position that the next automatic refresh immediately overrides.

### Settings

- Find Calibrate in Settings search and jump directly to its control in General → Advanced.
- Show one clear button in Settings search instead of duplicate native and custom controls.

## [0.51.11] - 2026-10-14

### Dictation

- With Smart destination on, a dictation started in a text field still pastes
  there when you switch to another app while speaking, for example when a
  screenshot tool takes focus. Murmur pastes into the original field and
  returns you to the app you were in. If the app you switched to has a text
  field focused, Murmur cannot tell what is focused, or text was selected in
  the original field, the text stays on the clipboard as before.
- In the combined double-tap and hold mode, pressing a shortcut that uses the
  trigger key as a modifier (for example Cmd+Shift+4 for a screenshot) no
  longer stops a running double-tap dictation. Releasing the trigger key on
  its own still stops it.

## [0.51.10] - 2026-10-14

### Overlay

- On macOS 27, the floating pill on displays without a notch now moves into
  the menu bar. Murmur reads the menu-bar status items through Accessibility,
  because macOS 27 no longer reports them in the window list, so the pill
  always fell back to sitting under the bar.

## [0.51.9] - 2026-10-14

### Overlay

- On displays without a notch, the floating pill now moves into the menu bar
  within a few seconds of launch or a display change instead of waiting under
  the bar until you switch apps.
- The floating pill, live dictation preview, and transform review no longer
  draw a drop shadow that the window edge cut into a visible rectangle.

## [0.51.8] - 2026-10-14

### Dictation

- Smart destination now keeps the retained text field through ordinary page
  focus or a failed Accessibility lookup in the media app, and no longer drops
  a media handoff at delivery just because the media control lost focus while
  you spoke. Another editable field (even one Murmur cannot fully capture) or a
  secure field still cancels it, and delivery to the retained field now
  requires positively readable focus, otherwise the transcript stays on the
  clipboard.

## [0.51.7] - 2026-10-14

### Dictation

- Saved vocabulary spellings no longer revert or go unapplied after quick
  successive edits; a rejected edit restores the last settings Murmur actually
  applied, and startup waits for pending edits to settle.
- Smart destination pastes into the current field no longer wait 40 ms after
  the key post; only a media handoff still reads the field back.

### Meetings

- Meetings with retained audio can be exported as a single `.zip` containing the
  review document, every retained WAV segment as recorded, and a manifest that
  notes any segment whose audio is missing. The panel shows the audio size
  before saving. Deleting the meeting or starting a recording during the export
  cancels it without saving anything.

### Overlay

- On displays without a notch, the idle overlay pill now sits inside the menu
  bar instead of below it, so it no longer covers browser tab strips. It only
  does so in a gap that the frontmost app's menus and the status items leave
  free, and otherwise (unknown menu occupancy, no room, or a hidden menu bar)
  keeps the previous placement below the bar so it never covers menu items. It
  expands downward only on hover, and re-checks its placement when the frontmost
  app, the Space, or the display changes.

## [0.51.6] - 2026-10-14

### Dictation

- The Smart destination setting now says that a media handoff that cannot be
  verified leaves the text on the clipboard.

### Releases

- A newer merge to main no longer cancels an in-flight release build, and an
  older release that finishes late can no longer replace the newest one as the
  update offered to users.

## [0.51.5] - 2026-10-14

### Dictation

- Fixed the completion sound never playing after a dictation was pasted or
  copied; delivery failures now play the failure sound.
- The Smart destination setting now explains that dictation otherwise pastes
  normally.

## [0.51.4] - 2026-10-14

### Dictation

- Smart destination no longer refuses a dictation that normal auto-paste would
  deliver, including the first dictation after an update relaunch while Murmur
  was still frontmost. Only secure fields and media apps without a remembered
  text field stay clipboard-only.

## [0.51.3] - 2026-10-14

### Overlay

- Fixed the live dictation preview appearing far below the notch on MacBook
  displays. It is tucked directly under the notch again; floating overlays on
  external displays keep their clearance.

## [0.51.2] - 2026-10-14

### Dictation

- Fixed Smart destination still leaving dictations on the clipboard when the
  text, caret, or focus in the same app changed while you were speaking. Murmur
  now pastes into that app with normal auto-paste, as it does with Smart
  destination off; secure fields and other apps are still refused.

## [0.51.1] - 2026-10-14

### Dictation

- Fixed Smart destination leaving most dictations on the clipboard. When no
  text field can be identified at recording start, as is common in Chromium and
  Electron apps, Murmur now uses normal auto-paste instead of refusing. Secure
  fields and media apps without a remembered field still stay clipboard-only.

## [0.51.0] - 2026-10-13

### Dictation

- Added an opt-in macOS Smart destination setting that keeps dictation with a
  recent verified text field across supported media controls. The recording
  indicator names the destination app; uncertain targets stay on the clipboard.
  Delivery can briefly switch to the destination app and never submits the text.
- Fixed Technical mode removing punctuation from ordinary prose. Technical mode
  and the Code / technical writing style now detect commands automatically;
  use Terminal mode, Commands On, or the spoken `command` cue for unknown tools.
- Restored automatic paste in web editors that expose a non-editable accessibility
  role, while retaining Finder's protection against stray text-clipping files.
- A one-session writing style no longer turns automatic command detection off.

### Meetings

- Search active meeting reviews and see which fields matched.
- Create decisions, action items, and open questions from selected transcript
  segments, retaining their source links in review, search, and exports.
- Refresh the selected meeting's details automatically when capture finishes.

### Voice Query and appearance

- Simplified the Voice Query popover and its handoff to Assistant.
- Fixed overlay layout and positioning on external displays, including Macs
  running with the lid closed.

## [0.50.0] - 2026-09-14

### Assistant

- Pi Assistant now presents explicit confirmation cards for supported light
  actions, with status refresh and recovery handling when confirmation is
  uncertain. These actions require a configured Pi Personal/AgentOS bridge.
- Assistant dictation remains an editable local draft until you explicitly
  send it.
- Assistant shows a compact animated activity mark while Pi is working,
  adapted from the Whoop Coach activity animation and honoring reduced motion.

## [0.49.0] - 2026-09-13

### Improved
- Assistant microphone now transcribes into an editable local draft. Review your words and press Enter or Send when ready; finishing dictation no longer automatically submits a question.
- Simplified Assistant chat layout with aligned text, flatter surfaces, a compact conversation list and integrated voice/message controls.

### Assistant conversations

- Talk or type to a connected Pi Assistant in a dedicated workspace, with
  streaming replies, saved conversations, follow-ups, and a Stop control.
- Continue a completed Custom Voice Query in Assistant after explicit saving
  consent. Previous queries remain available in their own history view.
- Keep conversation storage private and separate from diagnostics, bind chats
  to their configured bridge, and mark interrupted turns without auto-resending.
- Requires the updated Pi Personal conversation bridge. No new household
  actions or light-control permissions are enabled.

## [0.48.0] - 2026-09-12

### Settings and appearance

- Settings has clearer navigation and Mode selection in light and dark themes,
  with quieter Smart Auto microphone controls and a simpler live meter (#769).
- Duplicate a saved Appearance theme into an independent library entry (#759).

### History and vocabulary

- Delete one transcript directly from its History card (#764), or delete the
  complete filtered result with Delete shown (#728).
- Export saved Vocabulary spellings as JSON and review imported spellings before
  adding them to the existing list (#766).
- Export and import custom Modes as JSON with validation before saving (#729).
- Apply enable, disable, and delete actions to all filtered Knowledge records (#730).

### Transforms and Insights

- Duplicate a saved transform into an independent draft (#757).
- Insights now shows Paste Last usage (#765) and the most-used transform (#758).

### Overlay

- Remove the idle shortcut hint that overlapped the Mode control in the expanded
  notch. Recording and recovery status labels remain available (#767).

## [0.47.0] - 2026-09-11

### Meetings

- Meeting sessions now have private titles and attendee lists that appear in
  lists, search, and exports (#716).
- Meeting review can name a session from a matching Calendar event, with a
  skippable onboarding step for Calendar access (#717).
- Meetings can suggest starting Notetaker when an in-progress Calendar event
  has a video-call link and a supported meeting app is frontmost (#718).
- Meeting review can now play back retained audio by segment or in full, with
  overlapping channels and silent gaps preserved (#724).

### Modes/Settings

- Modes now opens directly from Settings navigation, Customize, settings
  search, and ⌘K (#720).
- Settings includes a live Keyboard Shortcuts reference that opens the setting
  behind each shortcut (#721).
- Choose a Mode for just the next recording from ⌘K or the tray, without
  changing the app's default binding (#722).

### Voice Query

- Ask a spoken follow-up from a Voice Query answer, carrying the previous
  question and answer into a fresh bounded pass without saving a conversation (#733).
- Query history is now searchable by question and answer text (#749).

### Models

- Onboarding and Settings now recommend a speech model from a read-once local
  Apple chip and physical-memory check, and flag higher-memory choices without
  hiding them or preventing selection (#732).
- Remove an installed, unused transcription model directly from Settings (#748).

### Delivery/Overlay

- Clipboard-only delivery hints now include an inline Try again action in the
  overlay and main window, with clear feedback for every retry outcome (#731).

### Dictation

- Whisper Tiny and Base can show provisional live dictation previews while
  recording, ahead of the final transcript (#723).

### Insights

- Insights now shows total dictation time, estimated typing time saved,
  most-used Mode, monthly meeting minutes, transform approval rate, and
  corrections taught (#719).

### Home

- Home introduces a dismissible checklist and first-use hints that surface
  new features after setup (#725).

### Voice Commands

- Duplicate an existing Voice Command to create a new one from its settings (#750).

## [0.46.2] - 2026-09-11

### Changed

- Dark and imported themes now preserve readable text, controls, and recording
  states, and selecting a library theme switches to its matching light or dark
  mode.

### Fixed

- Smart Auto can record when background microphone checks are disabled, keeps
  its microphone controls compact until needed, and preserves the manual
  microphone layout outside Smart Auto.

## [0.46.1] - 2026-09-10

### Fixed

- Smart Auto now detects an open MacBook lid correctly and can select an
  included built-in microphone instead of waiting indefinitely for lid status.

## [0.46.0] - 2026-09-10

### Added

- Choose F1–F20 as the recording shortcut in Settings or first-run setup, with
  support for Hold Down, Double-Tap, and Both recording modes.
- Copy or save meeting captions as SubRip (.srt) or WebVTT (.vtt), with saved
  speaker names, original speech-segment timing, and visible transcription gaps.
- Transcribe MP4 and MOV videos from the file picker or drag and drop. Murmur
  selects a supported audio track locally and reports files without usable audio.

## [0.45.0] - 2026-09-10

### Added

- Download available updates without immediately restarting Murmur, then install
  and relaunch when ready from the update dialog or About page (#709).

### Changed

- Insights keeps its activity heatmap bounded and places analytics charts in
  separate, aligned sections that fit the default window more cleanly (#710).

### Fixed

- Voice Query now keeps provider state current, reports startup and registration
  failures with retry actions, preserves provider labels when discovery fails,
  and resolves Homebrew CLI runtimes when Murmur starts from Finder (#711).
- Query history shows readable failures and asks for confirmation before clearing
  saved entries; microphone preview states and local-processing copy are clearer
  across Settings and onboarding (#711).

## [0.44.1] - 2026-09-10

### Changed

- Home now centers on one compact recording card, with a single filter menu,
  quieter summary information, and transcript text that is directly clickable
  and reachable through voice control (#706).
- Settings now uses a consistent spacing rhythm across sections, rows, fields,
  callouts, and nested controls (#707).

## [0.44.0] - 2026-09-10

### Added

- Filter transcription history by Today, Last 7 days, or Last 30 days together
  with search and microphone/file filters; exports use the shown results.
- Copy an individual transcript as Markdown from its actions menu.
- Pin up to 20 useful transcripts and find them with the Pinned filter. Pins
  stay within the 200-entry history limit and are removed by Clear History.

### Changed

- Refactored settings, app orchestration, SQLite support, native popovers, and
  shared frontend utilities while preserving existing behavior; removed two
  unused Tauri commands and synchronized the reference documentation (#704).
- Smart Auto now shows an inline microphone inclusion menu, keeps disconnected
  choices, and uses automatic signal checks instead of a separate verification
  button (#700).

### Fixed

- The microphone picker now closes with the same transition after mode changes,
  current-row clicks, trigger clicks, outside clicks, and Escape (#699).

## [0.43.0] - 2026-09-09

### Added

- Smart Auto can verify five seconds of microphone signal in Settings and use
  recent signal evidence to select an approved input. It can also run bounded,
  consented probes when no approved microphone has recent evidence (#525).
- Voice Query can grant compatible Claude Code versions read-only access to an
  explicitly approved workspace for the current app session without exposing
  ancestor directories (#573).

### Fixed

- The update dialog gives release notes most of the available space and keeps
  its three actions in a compact two-row footer (#698).
- The weekly dictation startup SLO now treats a user cancellation before its
  400 ms deadline as a censored observation instead of a capture miss, while
  preserving late cancellations and genuine startup failures in the denominator
  (#486).
- Fleet diagnostics now judge 1 to 15 second production dictations against the
  stop-to-delivery target, show an explicit p50 and p95 verdict, and alert on a
  missed target without claiming that another app consumed a paste (#487).
- Private dictation captures on the Fleet dashboard now show their capture and
  expiry times and keep transcript text collapsed until the operator reveals it
  (#461).
- Smart Auto now excludes output-only audio devices, exposes per-microphone approvals in one unified picker, explains why an allowed input is unavailable, and keeps Settings branch and row spacing aligned (#688).

## [0.42.0] - 2026-09-08

### Fixed

- Close abandoned transform confirmations when a chained capture cannot start, and keep an older confirmation timer from dismissing a newer review (#682, #683).
- Reloading the notch restores the active recording or processing indicator from native state instead of showing idle while recording continues (#680).
- Smart Auto microphone routing now applies consistently to dictation, meetings, Voice Query, transforms, retries, and microphone previews, with bounded echo-cancellation recovery after device route changes (#678).
- Markdown links now follow CommonMark parsing rules, including correct heading-anchor allocation (#667).
- Dictation diagnostics distinguish successful completion from post-stop latency so empty or failed runs cannot appear as successful performance samples (#668).

### Added

- Correct the latest dictation with a spoken instruction, review the local model's proposed change, and copy or replace a matching selection. Optional ⌘⇧E shortcut, literal spelling preservation, and separate correction teaching (#676).
- Smart Auto can choose from approved physical microphones while preserving one immutable input choice for the full recording (#678).
- Meeting review can assign local, session-scoped labels to remote speakers without changing transcript evidence (#685).
- Diagnostics can compare compatible production dictation cohorts across app versions, with explicit exclusions and bounded retention (#686).
- Private native capture CI verifies first PCM from both production capture backends on trusted hardware (#687).

### Changed

- Dependent recording settings reveal their controls through quieter animated branches with actionable permission guidance (#677).
- Removed unused frontend components and added an automated dead-code audit to CI (#675).

## [0.41.0] - 2026-09-04

### Added

- Meeting Capture includes opt-in, realtime speaker-echo cancellation using
  bundled WebRTC AEC3 inside the signed capture worker with callback-clock
  stream alignment and automatic fallback to raw audio (#598).
- Diagnostics includes a reviewed one-shot consented dictation capture workflow
  with a bounded local store, persistent armed indicator, and isolated private
  diagnostic receiver (#674).

### Changed

- The main window adopts the Sona UI design language across home, history,
  insights, settings, dialogs, banners, command palette, and onboarding (#670).
- The home dashboard focuses on history with fluid tabs for source filters,
  animated dropdowns, compact recording controls, flat transcript rows, and an
  activity graph after 14 active days (#672).

### Fixed

- Live dictation preview renders non-empty partial transcripts in the hidden
  webview before showing its transparent window, eliminating premature empty
  window commits (#669).
- Setup assistant action buttons use gradient transitions to prevent white
  backing layer flash on hover in macOS WKWebView (#673).

## [0.40.0] - 2026-08-31

### Added

- Modes can activate for an exact host in Safari, Chrome, Edge, Brave, Arc,
  and Chromium. Murmur stores only the browser ID and normalized host, and
  discards URL paths, queries, fragments, page text, and browsing history
  (#631).
- Meetings now include a local review workspace with editable speaker labels,
  sourced summaries, decisions, action items, open questions, explicit draft
  restoration, and bounded Markdown, text, and JSON exports (#632).

### Changed

- The automatic microphone choice is now named Follow macOS Default and shows
  the physical input that macOS currently resolves (#660).
- Home and Insights now use shared theme-safe components for navigation,
  actions, statistics, and charts (#657).
- Insights gives analytics the full workspace width, aligns Voice Query
  provider data, and exposes exact chart values through mouse, keyboard, and
  touch interaction (#658).
- Home routes Text & Vocabulary, Voice Commands, Styles, and Transforms through
  one customization hub with explicit return navigation (#656).

### Fixed

- Copied transcript rows reserve room for their success label and keep a
  complete border without covering text or changing row height (#655).

## [0.39.1] - 2026-08-23

### Changed

- Transcript history now mounts the newest 30 matching rows first and reveals
  older rows in bounded batches, while search, filters, and exports still cover
  the complete retained history.

### Fixed

- Newly selected audio files now enter the sequential transcription queue
  immediately instead of remaining stuck at `queued` until another render.

## [0.39.0] - 2026-08-23

### Changed

- Setup assistant steps now share a consistent bottom navigation row, with
  clearer progress, keyboard focus, and safe navigation locking during model
  downloads (#643).
- Transcript history rows now copy their full text when clicked or activated
  from the keyboard, while Show More and Correct & Teach remain independent
  actions (#647).
- Settings hides the live microphone/application status while open, keeping
  the header focused on navigation (#648).
- Appearance settings now use the selected card border and checkmark instead
  of redundant active-theme summaries and badges, and long theme names
  truncate without displacing actions (#646).

### Fixed

- First-run Core ML installation now runs behind a bounded, killable process
  boundary. Native hangs reach a terminal error, incomplete-cache repairs are
  tracked across relaunches, and setup immediately restores Retry plus Whisper
  Base and CPU Parakeet fallback choices (#641).

## [0.38.2] - 2026-08-23

### Added

- Paste Last / Retry Delivery now supports an explicit, configurable global
  shortcut: `⌘⇧V`, `⌘⌥V`, `⌘⌃V`, or Disabled. Existing enabled installations
  keep `⌘⇧V`; invalid or conflicting values fail closed, and a failed native
  registration leaves the last working shortcut in place (#639).

### Changed

- Appearance Settings now clearly names and marks the active theme and mode,
  shows the currently resolved Light/Dark appearance when following the system,
  and reports a modified built-in preset as Custom rather than misleadingly
  calling it Sonic (#640).
- Removed the duplicate Settings entry from the bottom of the Home sidebar;
  the title-bar gear remains the general Settings entry point (#642).
- History's derived-result action is now a compact "Apply mode" control with
  clearer provenance styling (#636).

### Fixed

- Main-window errors are compact, dismissible, and lifecycle-aware. Stale
  responses cannot restore dismissed or superseded notices, and microphone
  cleanup guidance clears once recovery reaches Idle (#637).
- The System Audio permission check no longer fails on an authorized Mac. The
  check ran a full capture rehearsal and waited two seconds for audio, so with
  nothing playing it reported `CallbackStalled` and surfaced the catch-all
  "Meeting audio capture failed" — even though the tap, aggregate device, and
  IO proc had all started and access was granted. Permission now comes from the
  tap attempt, which Core Audio refuses at creation when unauthorized, and
  capture readiness and audio flow are reported as separate fields. A granted
  tap on a silent Mac is a healthy `granted` result. The host also preflights
  the Screen & System Audio Recording authorization and prompts only when the
  app is not yet determined, distinguishes a stale grant that needs a relaunch,
  gives the stalled cases their own messages, and writes a content-free
  terminal result for every probe so failures stop being invisible in
  `app.log` (#638).

## [0.38.1] - 2026-08-20

### Fixed

- The live dictation preview is readable again. It rendered inside the
  overlay's fixed 36pt wing, which fits roughly four characters and truncated
  from the *head*, so a whole utterance showed as its own first word forever
  ("Oka…") and never followed the speaker. Provisional text now renders in a
  dedicated `dictation-preview` popover under the notch — a non-activating,
  click-through glass card mirroring the voice-query answer popover — showing
  the trailing words as they are recognized. The overlay wing keeps its
  waveform (#611).
- Overlay quick settings no longer truncate longer mode names (#634).
- OTA canary failures now propagate through the updater callback and Fleet
  runner so a failed or missing post-release result correctly blocks release
  follow-up (#630).

## [0.38.0] - 2026-08-19

### Fixed

- The per-device capture backend fast-fail memo now persists across app
  launches, so a machine that has already learned to shrink its startup
  budget keeps that learning through an update or relaunch instead of paying
  two full-budget hangs to relearn it (#627).
- Server-armed hang diagnostics now work again: the receiver-side arming
  reply, `collect_now` control, and bundle upload endpoint are restored and
  hardened for the threaded receiver (#628).

### Added

- Server-armed hang-diagnostics bundles now include a live, pre-kill snapshot
  of the system audio graph (processes, taps, and devices touching Core
  Audio) alongside a post-kill snapshot and Murmur's own internal audio-owner
  state, plus a content-free counts event on every capture timeout (#629).

## [0.37.0] - 2026-08-19

### Changed

- Meetings now have a portable local artifact foundation with bounded
  hierarchical chunk merging, strict sourced summary/action schemas, explicit
  unknown owner/date values, and Markdown/text/JSON exports (#604).
- History entries with preserved raw recognition can now create a separate,
  provenance-linked result through another Mode without retranscribing audio,
  injecting text, updating dictation stats, or teaching corrections (#605).
- Settings now includes a local Modes manager for creating, duplicating,
  editing, enabling, deleting, testing, and binding reusable Modes across app
  profiles without injecting preview text (#603).
- Per-app dictation can now resolve through reusable Murmur Modes, with seven
  built-ins, bounded custom policy storage, immutable recording snapshots, and
  fail-closed invalid references while legacy profiles retain their behavior
  (#606).
- The main window now uses a full-width local-first dashboard with compact
  sidebar navigation, a 64px recording row, recent dictations above the fold,
  real usage insights, and explicit personalization setup milestones instead
  of an opaque tuning percentage (#613).
- The Home dashboard now preserves its approved sidebar, compact date-grouped
  history table, and monthly Insights rail at the native 880×720 window size
  instead of collapsing the rail below oversized transcript cards (#615).

## [0.36.1] - 2026-08-18

### Fixed

- Auto-paste now verifies the delivery target against the app that was
  frontmost when the recording **stopped**, not when it started. Switching
  apps while dictating, or starting dictation immediately after a Cmd+Tab, no
  longer strands the transcript in the clipboard; a degraded stop sample
  safely falls back to the recording-start target, and the
  `pipeline.delivery_target_verified` event now reports which anchor decided
  delivery via `anchor_code` (#596).
- On machines where the first capture attempt of a recording reliably hangs in
  stream start and the fallback rescues it within a second, the sacrificial
  primary budget now shrinks a second time — 2 s to 750 ms — once the pattern
  has held for four consecutive recordings, cutting the per-recording dead
  time from about 2.5 s to about 1.2 s. One primary success still restores
  full budgets (#597).

## [0.36.0] - 2026-08-17

### Added

- Appearance now includes a durable named theme library, independent light and
  dark variants, VS Code JSON/JSONC conversion, and an opt-in Open VSX browser
  with supported-license filtering, checksum and bounded-archive validation,
  atomic collection updates, source links, and no extension-code execution
  (#592).

## [0.35.0] - 2026-08-17

### Added

- Voice Query can now automatically copy completed answers through a durable,
  default-on preference while preserving exact-pass ownership and manual-copy
  behavior when disabled (#572).
- Performance Lab now includes a five-cycle microphone startup benchmark with
  per-backend timing distributions, fallback evidence, cancellation, and
  privacy-safe JSON export (#449).
- Fleet diagnostics now evaluate weekly dictation reliability SLOs from
  content-free startup, recovery, terminal, and presentation evidence (#537).
- Shipped diagnostic history is now indexed in a durable SQLite/WAL/FTS5 store
  with protected search, filters, pagination, deduplication, reconciliation,
  backup, and recovery controls (#434).

### Changed

- Settings, microphone preview, Performance Lab, and corpus recording now
  share one Rust-owned microphone inventory that refreshes when device topology
  or the system default input changes (#534).
- Automatic paste now verifies the immutable application process and launch
  instance captured at recording acceptance, while preserving clipboard-first
  recovery when the target can no longer be proven safe (#574).

### Fixed

- Every confirmed clipboard-only dictation now shows the accessible Command-V
  cue, including delayed and reordered delivery outcomes (#571).
- Performance diagnostics store failures now expose privacy-safe health and
  bounded recovery states without interrupting ordinary dictation (#536).
- Temporarily unavailable pinned microphones are re-resolved through bounded
  retries without silently substituting the system default, and the overlay
  gives a clear microphone-unavailable status (#542).

## [0.34.0] - 2026-08-14

### Added

- Voice Query now shows recognized words in the review popover while listening
  when Core ML Parakeet is selected, then clears them when the question is sent
  or cancelled (#561).

### Fixed

- Overlay calibration no longer restores stale off-notch positions from the
  former drag band. Existing offsets are reset once, new offsets are bounded to
  ±12pt and saved only after confirmation, and startup/applied native window
  coordinates are recorded in privacy-safe diagnostics (#580).
- The live Voice Query capture buffer is now resampled to 16 kHz before
  Core ML decode, matching the stop path (#561).
- Voice Query listening words no longer stop updating after 20 seconds of
  captured audio: each tick now re-decodes only the trailing 20-second window,
  so the popover keeps updating until the question is sent or cancelled (#561).
- Claude Voice Queries no longer answer with a fabricated file listing of the
  private query workspace: Murmur now appends a fixed, content-free
  system-prompt instruction telling the model it has no tools or file access
  and that its working directory is not the user's project (#561).

## [0.33.0] - 2026-08-13

### Added

- Voice Query now provides provider-aware setup for Claude Code, Codex, Grok,
  Cursor Agent, and custom local CLIs; structured provider adapters; bounded
  sign-in repair; and content-free session usage, cost, and performance
  insights (#550–#552).
- Voice Query can retain an off-by-default, local-only history and can
  optionally attach one immutable app/window or secure-field-aware selected
  text context snapshot. Context is excluded from telemetry, diagnostics,
  statistics, and history; per-app exclusions take precedence (#553, #554).

### Changed

- Murmur now enforces its macOS-only product boundary across app builds, CI,
  runtime platform paths, model metadata, and contributor documentation; the
  retired Linux/CUDA build lane and X11/Wayland compatibility code are removed
  (#570).

## [0.32.0] - 2026-08-13

### Changed

- Releases now run a real-path OTA canary on a trusted Mac before announcement,
  exercising update discovery, policy parsing, download, signature verification,
  installation, and relaunch from a prior public build (#560).

### Fixed

- Clipboard-only auto-paste outcomes now show a bounded `⌘V` cue in the
  always-visible overlay, so a safe target-app focus refusal no longer looks
  like a successful paste while the transcript remains ready to paste manually
  (#564).
- Every accepted live dictation now emits exactly one privacy-safe terminal
  outcome correlated from capture acceptance through final processing. Fleet
  diagnostics report stage drop-off plus missing or duplicate terminals using
  stable codes, without transcript, audio, paths, or free-form errors (#535).
- Update checks now preserve a verified update as optional when its
  minimum-version policy cannot be read or validated, and offer Retry plus a
  direct download option when a check fails (#558, #559).

## [0.31.3] - 2026-08-12

### Changed

- Releases now build, rehearse, promote, and publish macOS artifacts only;
  Linux packaging and its AppImage dependencies no longer gate Mac releases
  (#549).

### Fixed

- Voice Query no longer blocks normal dictation while an answer is generating;
  query review popovers remain available across macOS Spaces and explain any
  busy recording state (#556).
- Query review popovers stay non-activating, render CLI answers as sanitized
  Markdown, and preserve newer clipboard contents rather than overwriting them
  when a delayed answer completes (#557).

## [0.31.2] - 2026-08-12

### Fixed

- Voice Query now authenticates correctly with Claude Code: the cleared child
  environment forwards `USER` and `LOGNAME`, which Claude Code requires to
  locate its macOS Keychain credential. Without them it resolved a nonexistent
  "unknown" account and reported "Not logged in" despite a valid sign-in.

## [0.31.1] - 2026-08-12

### Fixed

- Update checks now read minimum-version policy from Tauri's native updater
  response, avoiding a webview cross-origin failure that hid available updates
  behind misleading connection guidance.

## [0.31.0] - 2026-08-11

### Fixed

- Diagnostic microphone-state refreshes now wait until dictation or transform
  capture releases lifecycle ownership, then coalesce into one idle refresh.
### Added

- Meeting Capture records the selected microphone and Mac playback as separate
  Me/Them channels, transcribes VAD-sized chunks incrementally with the local
  model, and keeps crash-safe searchable sessions in SQLite. System Audio
  access is explicit and optional; meeting audio is discarded after each
  durable transcript commit unless retention is enabled (#539).

- Settings → Dictation now has an automatic, local-only microphone input meter
  with RMS/peak guidance, safe device switching, and transparent pause/resume
  around real dictation, with no transcription, history, telemetry content, or
  retained audio (#524).
- Opt-in Voice Query dispatches a locally transcribed spoken question to one
  explicitly configured CLI argument without a shell, streams its bounded
  answer in a popover, and never auto-pastes or records query content in
  telemetry, history, stats, or file output (#538).

### Changed

- Transcript history and usage statistics now survive WebKit storage eviction
  and manual reinstalls through Rust-owned, local-only durable files. Existing
  localStorage data migrates automatically, the 200-entry history cap remains,
  and disabling history retention still discards new transcript content (#521).

### Fixed

- Release promotion now compares draft and updater-manifest notes with the same
  deterministic whitespace normalization, avoiding formatting-only failures
  while still rejecting edited content (#512).

- Microphone startup health now retains a bounded, content-free local history
  independently of general event traffic, so idle system telemetry no longer
  resets the five-recording signal and the Performance tab no longer polls the
  full event history every two seconds (#514).

## [0.30.1] - 2026-08-09

### Fixed

- Update checks now retry transient release-feed and minimum-version policy
  failures before showing actionable connection guidance.

## [0.30.0] - 2026-08-07

### Added

- Advanced Diagnostics can pop out into a movable standalone window and now
  includes a local, content-free latency map for History, Settings pages, and
  diagnostics navigation.
- Release validation now has an opt-in, local-only personal speech corpus and
  repeatable Mac benchmark harness. The recorder, audio, and benchmark build
  remain outside consumer builds and GitHub CI.

### Changed

- History and Settings navigation now keeps isolated compositor surfaces warm,
  gates inactive diagnostics work, and renders large event histories in a
  bounded window. Typical History-to-Settings latency fell from 112 ms to
  29 ms in release-build measurements, with overall P95 reduced from 197 ms
  to 59 ms.
- Dictation delivery now validates bundled capture and model artifacts, keeps
  private-history behavior isolated per recording, and verifies that automatic
  paste still targets the application that owned the dictation.

## [0.29.0] - 2026-08-07

### Added

- Diagnostics now surface capture-startup health and can schedule a
  privacy-bounded regression watch for recurring capture problems.

### Changed

- Transform prewarming keeps the speech-recognition model warm through
  instruction capture, reducing time to a visible rewrite.

### Fixed

- Update checks and installs now have a single owner, preventing duplicate
  downloads and state replacement during install preparation. Release
  promotion can publish a validated source-controlled minimum-version policy
  and fails if release notes drift from the updater manifest (#439).
- Capture processing now clears correctly after late helper teardown, while
  blocked-recovery paths receive explicit coverage.
- The notch overlay remains attached across Stage Manager sets and Spaces.
- The log shipper no longer performs microphone enumeration while idle.

## [0.28.1] - 2026-08-07

### Fixed

- Main-window title-bar content now aligns with the native macOS traffic lights
  without crowding the recording controls (#471).
- The NotchPill caption-mirroring toggle now appears only when macOS finds the
  companion app. Removing NotchPill makes mirroring dormant and deletes the
  stale caption while preserving the preference for a later reinstall (#474).

## [0.28.0] - 2026-08-06

### Added

- An opt-in integration mirrors live Murmur captions to NotchPill while keeping
  the feature disabled by default and deleting the caption when switched off
  (#468).

### Changed

- Header, settings-navigation, native-spacing, and waveform fixes complete the
  history-workspace redesign introduced in 0.27.0 (#469).

## [0.27.1] - 2026-08-06

### Fixed

- Main-window chrome, transcript cards, and Settings now follow shared geometry
  tokens: native traffic lights align with the single header row, Record and
  status controls remain stable across recording states, and Copy no longer
  reserves space in transcript metadata (#466).

## [0.27.0] - 2026-08-06

### Changed

- The main window now uses one line of recording chrome and gives the transcript
  history the workspace. File transcription moved to drag-and-drop, the command
  palette, and the history overflow menu; usage stats moved to a compact footer
  with an Insights popover. Settings now uses four searchable tabs with a
  consolidated six-tab editor window, onboarding includes explicit hotkey setup,
  diagnostics uses the Events / Runs / Performance / Compare / Transform order,
  and the notch overlay supports persisted vertical calibration.
- Spoken structure and number formatting now share one deterministic transform,
  and obsolete audio states have been removed (#462, #463).

### Added

- Fleet log install pages now show the last proven microphone activation and
  last non-empty live transcription with relative and exact Eastern timestamps,
  derived from the complete retained event stream with bounded memory (#459).
- Fleet log install pages now offer exact latest-200/latest-500 JSONL downloads
  and LLM-ready Markdown reports with plain-English event meanings, grouped
  findings, bounded device context, and untrusted-telemetry guidance (#457).

## [0.26.0] - 2026-08-04

### Added

- The fleet diagnostics dashboard now leads with privacy-safe plain-English
  health for microphone capture, shortcuts, dictation, updates, and transforms;
  repeated warnings collapse into counted incidents, recovered fallback is
  distinguished from failure, and raw technical evidence remains expandable
  (#454).
- The vocabulary editor is more compact and easier to scan and edit (#453).

### Changed

- Dictation no longer pays the previous fixed latency floor after capture
  completes (#456).

## [0.25.4] - 2026-08-04

### Added

- Maintainers can request bounded, on-demand diagnostic probes from installs
  that explicitly opted into remote hang diagnostics (#452).

## [0.25.3] - 2026-08-04

### Added

- Consented installs can be armed for privacy-bounded microphone hang
  diagnostics, with safe truncation and explicit server control (#451).

## [0.25.2] - 2026-08-04

### Fixed

- Capture remembers first-attempt backend hangs, gives the primary attempt a
  bounded budget, and safely resets the slow-rescue preference (#450).

## [0.25.1] - 2026-08-04

### Fixed

- A session-scoped backend preference skips repeated AUHAL timeouts and records
  per-call capture timing without leaking device details (#445).

## [0.25.0] - 2026-08-03

### Changed

- Settings now uses the full workspace below the status bar: dashboard usage
  cards hide while Settings is open, and Performance begins directly with its
  diagnostics tabs instead of repeating a page title (#441).
- Settings now separates the local model **Benchmark** from an embedded
  **Performance** diagnostics workspace. Events, resource charts, run history,
  transform diagnostics, and report comparison live in the main window;
  diagnostics shortcuts no longer open a separate Log Viewer window (#435).

### Fixed

- Microphone initialization now gives AUHAL and CPAL separate bounded attempts,
  requires confirmed helper termination before fallback, honors Stop between
  attempts, suspends active deadlines during a pending macOS permission prompt,
  and reports privacy-safe setup sub-phases for root-cause attribution. This is
  a capture-contract repair, not a claim that the underlying Core Audio hang is
  eliminated (#436).

## [0.24.2] - 2026-08-02

### Fixed

- In-app updates now detect macOS Gatekeeper App Translocation before
  downloading, explain how to reinstall Murmur from Finder, and distinguish
  installation failures from update-check failures (#432).

## [0.24.1] - 2026-08-02

### Fixed

- The signed production capture worker now uses standalone microphone sandbox
  entitlements instead of invalid inheritance, preventing macOS from terminating
  it before protocol startup. Release builds execute the final packaged worker's
  hello/start handshake, and protocol startup failures no longer appear as
  unsupported microphone configurations or retry another backend (#428).

## [0.24.0] - 2026-08-01

### Added

- Production microphone capture now runs behind a signed, killable helper with
  capture-scoped binary PCM framing, an allocation-free SPSC callback boundary,
  CPAL and direct AUHAL backends, exact-device pre-buffer failover, deterministic
  fault modes, and partial-transcript recovery for interrupted recordings
  (#405, #408, #409, #410, #411, #412).
- A probe-only signed capture helper now has strict runtime code-identity
  checks, content-free callback health, deterministic cancel/kill/reap tests,
  and exact release provenance. Production recording remains unchanged pending
  the signed/notarized TCC matrix (#407).
- Update availability now stays visible without a backend or disruptive optional-update modal: Murmur performs due-gated checks on macOS wake and foreground activation, adds a native menu-bar check/update action, and keeps a versioned pill beside Record and Transcribe File until the release is installed or skipped.
- Dictated prose can now include bounded inline slash-command references such as `slash command chat` → `/chat` without reformatting the surrounding sentence.

### Fixed

- macOS microphone startup now tries the direct AUHAL capture path before CPAL,
  avoiding an unbounded CPAL stream-open stall observed with healthy USB default
  inputs. Content-free phase timings distinguish helper launch, stream open,
  first callback, first retained PCM, and stop-to-exit latency (#426).
- Clipboard auto-paste bypasses the slow accessibility no-value fallback when
  an application does not expose a writable accessibility target (#394).

## [0.23.9] - 2026-07-30

### Fixed

- Fresh installs no longer report their device state snapshot under a throwaway identity (#400).

## [0.23.8] - 2026-07-30

### Added

- Diagnostics now include an event-driven device state snapshot (selected microphone and connected audio inputs), sent only when it changes (#399).

## [0.23.7] - 2026-07-30

### Fixed

- Device names with typographic apostrophes no longer arrive mangled in diagnostic uploads (#398).

## [0.23.6] - 2026-07-30

### Fixed

- Development builds (`tauri dev`) no longer upload diagnostic logs (#397).
- Restored auto-updater release manifests; v0.23.3-v0.23.5 were published without them and could not be discovered by the updater.

## [0.23.5] - 2026-07-30

### Added

- Diagnostic batches now include machine specs (chip, RAM, core count), and the log shipper stays disabled in CI so release smoke tests no longer appear as phantom installs (#396).

## [0.23.4] - 2026-07-30

### Added

- Diagnostic log batches now include the Mac's device name, macOS version, and hardware model so the maintainer's fleet dashboard can label each install stream (#395).

## [0.23.3] - 2026-07-30

### Added

- Zero-config diagnostic log shipping: every install uploads its privacy-stripped structured event log (timing, errors, pipeline stats — never audio or transcription text) to the maintainer's receiver for debugging, identified only by a random install ID. Launch with `MURMUR_LOG_SHIPPER=off` to disable (#393).

## [0.23.1] - 2026-07-30

### Fixed

- A Core Audio stream build that never returns no longer leaves Murmur in `Recovering` until restart. Deadline-expired and user-cancelled generations close their callback gate, release logical microphone ownership immediately, and are joined by a background reaper if macOS eventually returns, so a fresh recording attempt can start without relaunching (#389).

## [0.23.0] - 2026-07-29

### Added

- History search now starts as a compact toolbar control, animates open on hover, remains pinned while focused or filtering, and supports predictable Escape/close behavior with accessible keyboard and reduced-motion states (#391).

### Fixed

- Developer vocabulary from project scans and built-in technical terms now activates only for apps explicitly configured with the Code / technical writing style or Local IDE context, preventing identifiers such as `toBe` and `all__` from leaking into ordinary prose (#390).
- Long What's New release notes now scroll independently while keeping the modal title and primary action visible (#385).

## [0.22.1] - 2026-07-29

### Added

- Microphone initialization now has explicit Starting and Recovering states, visible and cancelable startup, a 5-second still-connecting signal, a 30-second hard deadline, and truthful guidance when macOS audio teardown remains blocked (#380).
- Selected-text transform capture now remains in Connecting until both its frozen selection and exact microphone owner are ready; slow startup and recovery are visible, and releasing before readiness offers Retry instead of silently losing speech (#380).

### Fixed

- Slow Core Audio initialization can no longer detach timed-out capture threads or allow overlapping microphone owners. One supervisor retains and joins every worker, rejects starts during recovery, suppresses late readiness and samples from cancelled generations, and starts recording duration only after the stream is ready (#380).
- Display-change notification storms are coalesced for 125ms and ignored when the complete monitor/notch snapshot is unchanged, avoiding repeated overlay repositioning during an identical macOS event burst (#380).

## [0.22.0] - 2026-07-28

### Added

- After an automatic update relaunches, Murmur now shows a one-time What's New summary with the release's features and fixes. Generated GitHub release notes are embedded directly in the updater manifest so the same sanitized Markdown is available before and after installation (#379).
- **Local Appearance Theme Engine** adds System, Light, and Dark modes; accessible custom accent, background, foreground, and contrast controls; synchronized main/log-viewer semantic tokens and native title bars; flash-free cached first paint; exact Sonic reset; and bounded atomic JSON import/export that never touches the clipboard. Overlay and transform-review transparency and always-dark glass remain unchanged (#377).

### Fixed

- Escape now cancels selected-text transforms during capture, instruction listening, and local-model thinking, while ready/failed reviews retain their existing popover-local Escape behavior (#347).

## [0.21.1] - 2026-07-23

### Fixed
- Production app bundles now contain only the Murmur executable and signed local-LLM sidecar. The mock sidecar and local evaluation CLI remain available as Cargo examples for development and CI, and release finalization fails closed on any unexpected executable (#324).

## [0.21.0] - 2026-07-23

### Added
- **Selected-text Transform** captures an explicit selection, records a local instruction, runs a sandboxed on-device language-model sidecar, and presents a review-first proposal with Apply, Retry, Cancel, and bounded Undo. The flow includes independent hotkeys, presets and saved transforms, secure-field fail-closed behavior, clipboard restoration, concurrency guards, and privacy-safe pass tracing (#312, #332).
- **Persistent Performance and Runs diagnostics** replace the transient metrics view with bounded local run history, CPU and memory timelines, transform-stage correlation, incomplete-run rejection, and a dashboard for comparing latency and resource behavior without capturing dictated text (#351, #352).
- **Portable diagnostics reports** can be imported into a session-only Reports workspace for schema-validated inspection and side-by-side comparison. Imported data is never silently adopted into local run history, and invalid or oversized reports fail closed (#353).
- **Exact-term Correct and Teach** lets users select one heard term inside a longer sentence and review the precise replacement before saving it, avoiding accidental sentence-wide learned rules (#349).
- **Performance Lab report export** — each saved benchmark report can now be copied as full JSON, saved to a configurable folder (default `Documents/Murmur`) under a self-identifying `benchmark-<version>-<machine>-<createdAt>.json` name, and its folder revealed in Finder. An optional auto-save writes every completed run to disk so reports survive the 10-slot in-app cap. All local, no network (#308).
- **Local dictation evaluation harness** adds strict versioned fixtures, a deterministic no-hardware CI tier, an opt-in installed-model/audio tier, and machine-readable recognition/transformation/delivery reports through `murmur-eval` (#267).
- **Transform selection capture now works in Chromium/Electron apps** (Brave, Chrome, Slack, …): when the webview exposes no accessible selection — or its accessibility tree fails or times out entirely, as Chromium's routinely does — capture falls back to a sentinel-guarded synthetic Cmd+C that restores the clipboard afterwards. The fallback only reproduces the user's own copy gesture: positively detected password fields and denied Accessibility stay fail-closed, and secure fields refuse Copy system-wide, so against them the fallback can only time out, never read (#329).

### Fixed
- Transform diagnostics validate stage names and values before persistence, preserving the telemetry privacy boundary while still allowing performance correlation (#332).
- Imported diagnostics reject incomplete runs that claim success, preventing misleading comparisons in Reports (#353).
- Correct and Teach now uses uniquely provable case-insensitive context alignment, so harmless casing differences cannot turn a one-word correction into a broad sentence rule; ambiguous repeated-token alignments fail closed (#348).
- The transform instruction mic now arms the moment the key is pressed, before selection capture, instead of after it. In Chromium apps capture can take over a second (accessibility warm-up retries + the clipboard fallback), and arming afterwards chopped the start off the spoken instruction — the reproducible "Didn't catch an instruction" in browsers. Audio from an aborted capture (secure field, error, cancel) is stopped and never transcribed (#329).
- A transform keypress that is refused because dictation, a benchmark, a file transcription, or another transform owns the pipeline now flashes an amber busy indicator on the overlay instead of being silently ignored (#329).
- Pressing the dictation key with a **ready** (Approve/Retry) transform popover open now dismisses the review — discarding the unaccepted proposal, exactly as Cancel would — and starts recording, instead of silently refusing until the popover was dismissed manually. Extends the #327 failed-review auto-dismiss to all reviews (#329).
- Rapidly pressing the transform key can no longer surface the hidden main window: the popover focus guard now uses a sticky main-window-visibility snapshot taken at the first popover show of a pass, instead of a per-call snapshot that could observe (and then preserve) a transiently-surfaced main window (#329).
- A failed transform review popover (sidecar crash, blank instruction, capture error, missing model) no longer blocks dictation until manually dismissed: pressing the dictation key now auto-dismisses the failed review — which holds nothing user-approvable — and records (#327; extended to ready reviews by #329 above).
- The selected-text transform popover no longer crashes the app on macOS 26. Its `NSWindow` level/activation and shadow treatment were mutated directly from async command context (a tokio worker); macOS 26 hard-traps on off-main `NSWindow` mutation. Those raw AppKit calls are now dispatched to the main thread via `run_on_main_thread`, matching the app's AX write paths (#325).
- Disabling Murmur from the overlay no longer traps it disabled: the hover quick-settings card — which holds the "Enable Murmur" power button — now stays reachable while disabled, so the overlay's own control can turn Murmur back on. Previously the global-disable state gated off the overlay's hover-expand, leaving the tray "Disable Murmur" check item as the only way back.

## [0.19.0] - 2026-07-20

### Added
- **Unified Settings and trustworthy Performance Lab state** reorganizes Settings into six task-oriented pages, adds a bounded memory-only running-app picker with manual bundle-ID fallback, and records privacy-safe environment/corpus/execution metadata in versioned benchmark reports while retaining legacy saved runs (#258).
- **Correct and Teach** lets users edit the newest local history entry, review one bounded high-confidence replacement, and explicitly save it as global, app, or unambiguous project-scoped knowledge. Learned rules persist locally, run deterministically through Smart Correction, and remain inspectable, editable, disableable, exportable, and deletable in Knowledge; ambiguous edits and Voice Command conflicts fail closed (#251).
- **Teach specific term** adds an explicit Correct and Teach escape hatch for selecting or entering one exact heard term and written replacement when automatic extraction is too broad or safely fails closed. The local review shows whole-term occurrences, before/after output, and scope while preserving confirmation-only persistence and existing knowledge and Voice Command conflicts (#349).
- A single transcription model catalog and runtime manager now expose backend capabilities, platform/install state, serialized load/warm/readiness/unload lifecycle, and privacy-safe generation-ordered status events for all seven shipped models (#247).
- **Voice Commands 2.0** upgrades legacy phrase replacements into typed, persistent local commands with multiline snippets, deterministic date/time variables, explicitly permitted clipboard insertion, global/per-app scopes, conflict validation, and a no-paste preview/test UI. Existing pairs migrate idempotently and retain built-in-first literal behavior (#248).
- **Performance Lab trust overhaul** — benchmark scoring now reports three tiers per model and fixture: raw decoder WER, normalized WER (digit/word, unit, and compound formatting differences no longer count as errors, #270), and delivered WER measuring the text after the production transform pipeline with the whisper dev-vocab prompt applied (#271). Five new stress fixtures (jargon, numbers, disfluent, 64s extra-long, fast speech) de-saturate model ranking (#273), one-time shared Metal/ANE init is measured separately instead of being charged to the first model loaded (#274), and a headless runner (`tests/headless_benchmark.rs`) produces full benchmark reports from the command line. Validation data and remaining caveats: `docs/investigations/benchmark-validation-2026-07-20.md`.
- **Persistent personal knowledge store** keeps replacement rules, vocabulary terms, and snippets in a versioned local SQLite database with deterministic migration/backup recovery. Settings provides bounded search, scoped inspection, create/edit/enable-disable/delete, atomic export/import, visible recovery state, and confirmed delete-all; transcription, Correct and Teach, and command execution remain separate future integrations (#246).
- **Explicit spoken vocabulary aliases** let users map exact recognized variants such as `Tori` and `Tory` to a canonical written term such as `Tauri`. Structured entries migrate existing vocabulary, validate ambiguity/cycles/command conflicts, run locally across every backend before fuzzy and CLI formatting, and include an in-memory Settings preview (#268).
- Opt-in per-app **Local IDE symbols and `@file` context** builds a bounded memory-only index from user-selected roots, corrects unique project symbols, and canonicalizes explicitly triggered file mentions to root-relative text. It never reads screen, selection, or clipboard context; ambiguous or stale references stay unchanged, and reviewed CLI formatting remains authoritative (#253).
- Per-app **Writing Styles** add explicit Inherit, Conversational, Polished prose, Code / technical, Verbatim, and Notes policies using only local deterministic transforms. Styles resolve once in the immutable recording context, never infer app type or capture app content, and preserve existing delivery behavior (#250).
- **Spoken CLI command formatting** — likely npm/npx, Git, Cargo, Docker, kubectl, and other developer commands now receive deterministic local formatting for versions, flags, paths, operators, quotes, and small canonical aliases. Detection is prefix/trigger/profile bounded, project `package.json` names extend the local lexicon, and ordinary prose remains unchanged (#256).
- Optional **Smart Formatting** turns clear spoken enumerations into lists, applies explicitly cued email/URL/symbol/quote/paragraph grammar, and handles bounded same-utterance restatements locally. It is independently controllable per app, bypasses CLI/code/verbatim contexts, leaves imported-file transcription raw, and keeps delivery final-only (#252).

### Changed

- Settings now uses one model selector, presents clipboard-first delivery and file-output suppression explicitly without overwriting the stored auto-paste preference, and uses semantic surface tokens throughout Performance Lab. The strict Fastest and Balanced recommendation contract is unchanged (#258).
- Onboarding, Settings, recording preparation, model downloads, and Performance Lab now consume the shared catalog/runtime contract. Unknown model identifiers fail closed, and model failures never trigger automatic cross-model fallback (#247).
- All supported backends now use one final-after-stop transcription path. The Whisper-only incremental worker, provisional overlay preview, preview setting, lifecycle events, reconciliation code, and incremental telemetry were removed; final clipboard, paste, file output, history, and stats delivery remains exactly once (#279).
- Post-recognition cleanup, voice commands, and Smart Correction now run through one ordered, backend-neutral transformation pipeline with privacy-safe per-stage timing/change telemetry and explicit failure policy (#244).

### Fixed
- Long Whisper batch and file transcriptions now retain timestamp-based continuation, preventing an early end-of-text token from silently dropping the remaining audio while preserving single-segment decoding for short audio (#269). Multi-segment output is additionally guarded against words gluing together at segment joins.
- Performance Lab recommendations now rank Fastest by the strict minimum duration-weighted realtime factor, while Balanced uses normalized WER within two accuracy points, an inclusive 10% speed band, then lower memory with deterministic ties (#272).
- Per-app profile matching now uses the native macOS frontmost-application query with bounded retries and a timeout-bounded compatibility fallback, while preserving one immutable recording-start snapshot and privacy-safe detection telemetry (#265).

## [0.17.2] - 2026-07-19

### Added
- Optional **Hotkey Timing Feedback** flashes the overlay amber when a bare-modifier tap times out before its second tap in Double-Tap or Both mode. The setting is off by default, and intentional holds, modifier shortcuts, processing skips, and valid double-taps remain silent (#154).

### Changed
- The notch overlay is minimal again: idle sits flush with the notch showing only the small mic tab on the left, recording expands to the right with the red dot and live waveform, and processing shows just the spinner instead of a row of static dots. The hover quick-settings card still exists but is now intent-gated — it opens only after the cursor dwells on the island for 150 ms (no more popping open on a graze) and is more compact. A transparent-background regression from the Sonic Canvas reskin that painted the whole overlay window as a dark box is fixed, and global disable is now also available as a "Disable Murmur" check item in the tray menu.
- The main window, settings, transcription history, recording controls, and log viewer now use the Sonic Canvas surface hierarchy and semantic palette in light and dark appearances (#141).
- Release automation now builds signed macOS and Linux artifacts once on trusted `main`, keeps Cargo/CUDA cache ownership off tags and pull requests, and promotes only commit-SHA-matched artifacts with fail-closed updater-signature checks (#220).
- Successful trusted version-bump builds now automatically create the matching tag and publish their already-verified artifacts; manual builds remain rehearsals and tag pushes remain a recovery path (#239).

### Fixed
- The setup assistant's model step now detects every already-downloaded model, badges installed rows, and offers Continue instead of Download for them; the wizard is also skipped entirely when permissions are granted and any model exists on disk (#240).
- Consecutive Core ML dictations now start with fresh Parakeet decoder state, preventing later one-shot recordings from collapsing to punctuation-only empty transcripts (#236).
- `murmur-diag` now reads and source-labels both release and dev log streams without duplicate file ingestion, keeps cross-build correlation isolated, and uses one documented user-level MCP registration instead of per-worktree registrations (#191).
- Code-vocabulary scans now keep the View-all dialog keyboard focus contained and restore the opener on close, correlate live progress by scan ID, and report superseded results when settings change during a walk instead of presenting non-adopted terms as complete (#209).
- Global modifier hotkeys now recover when macOS disables the underlying event tap, avoid stale modifier-state dead zones after system context changes, and no longer process mouse movement or perform main-thread key-name translation on the modifier hot path (#194, fixes #137).
- Quick Both-mode holds now stop and transcribe as soon as the 200 ms promotion threshold is reached instead of being discarded by an obsolete 300 ms grace window; empty Core ML results after VAD also retry once with the original audio and emit privacy-safe diagnostics (#221).
- Fast hold-down dictations no longer disappear when key release races Core Audio startup; native start, stop, and cancel transitions are serialized and the frontend waits for startup before processing (#216).
- Parakeet v2 downloads now survive an interrupted extraction: Murmur reuses the completed archive, validates a staged bundle, and publishes it atomically instead of leaving a partial model that appears undownloaded (#215).
- Core ML model setup now shows an animated indeterminate Installing state across onboarding, Settings, and Performance Lab instead of a frozen 0% bar (#217).

## [0.16.0] - 2026-07-17

### Added
- **In-app transcription Performance Lab** — benchmark installed models against bundled audio fixtures from Settings, with scoring, busy-state isolation, and lifecycle management (#212, #213).
- **First-launch setup assistant** — new installs get a guided wizard (Welcome → Microphone → Accessibility → Model download → Done) instead of a dismissible permissions banner next to a lone model-download screen. The microphone step fires the native macOS permission dialog in-app (new `request_microphone_access` command via `AVCaptureDevice.requestAccess`) instead of waiting for the first recording attempt; both permission steps poll live so a grant made in System Settings flips the step when you come back, and denied/stale-TCC states get inline reset-and-retry paths. Existing installs with permissions and a model already in place are grandfathered silently. Re-run anytime via Settings → About → Run Setup Assistant (`OnboardingFlow.tsx`, `lib/onboarding.ts`).

## [0.14.1] - 2026-07-16

### Changed
- Migrated installed clients to the `latest-v2.json` updater channel while retaining macOS 13 compatibility. This bridge release keeps automatic updates working before Murmur's macOS 14 transition.

## [0.14.0] - 2026-06-24

### Added
- **Live code-vocabulary scan feedback** — choosing a project folder now shows a live scan strip: a breadth-first walk streams files and skipped directories as it indexes, with running counts, a cap warning when the walk truncates, and the top terms found. Replaces the previous silent, feedback-free scan (`VocabScanStrip`, `useVocabScan`, `scan_code_vocab`).
- **View-all scanned terms pop-out** — a searchable, sortable modal listing every kept identifier with its frequency, split into the top-96 that feed Whisper's prompt and the remainder that feed Smart Correction (`VocabTermsModal`).
- **Decoupled vocabulary budgets** — Whisper's initial prompt stays token-bound at the top 96 terms, while Smart Correction now consumes the top 500 (no token limit) — a large recall win for post-recognition correction on every engine.

### Changed
- **Breadth-first folder scan** — the walk now samples across sibling projects (FIFO, name-sorted) instead of depth-diving the first subdirectory, so a parent folder like `~/code` indexes fairly. Walk caps raised to 1000 files / 32 MB (per-file 512 KB unchanged).
- **Bounded scan memory** — identifiers are extracted per file during the walk and the contents dropped, so memory is bounded by the unique-term count rather than total bytes scanned.
- Whisper's initial prompt is now deduplicated across folder-scan, built-in, and custom sources so a term never burns two slots of the token budget.

### Fixed
- **Smart Correction no longer re-fragments its own output** — Tier-2 fuzzy tokenization treats `_` as a word character, so a snake_case form produced by Tier 1 (e.g. `error_message`) is no longer split and a sub-token fuzzy-rewritten (`error` → `Errorf`).
- **Tier-2 fuzzy over-correction** — only structured identifiers (camelCase / snake_case / digit) are fuzzy-eligible; plain words (`Errorf`, `Record`, `kubectl`) are exact-match only, so dictating ordinary English no longer flips to a scanned identifier.
- Smart Correction rebuilds with folder terms on the lazy path after restart (previously stayed built-in-only until an unrelated settings change).

## [0.13.0] - 2026-06-23

### Added
- **Smart Correction** — vocabulary is now applied to the transcript *after* recognition, on **every** engine (including the default Parakeet, which ignores Whisper's prompt). Tier 1 is an exact spoken→written map (Aho-Corasick, single pass) that turns "use effect" into `useEffect`; Tier 2 is opt-out "sounds-like" matching (phonetic key + edit distance, fires only near your vocabulary) that recovers close mishearings like "red pivot" → `rePivot`. Built once on settings-change, runs inline in well under a millisecond (logged as a `correction_ms` telemetry phase). Common dev abbreviations (e.g. "standard error" → `stderr`) are included when Code-Aware Vocabulary is on. Settings: Vocabulary → Smart Correction (on by default) + Sounds-like matching sub-toggle (`correction.rs`).

### Changed
- Code-Aware Vocabulary now also corrects the transcript on every backend via Smart Correction, not just Whisper's prompt.

## [0.12.0] - 2026-06-23

### Added
- **Overlay hover-expand quick settings** — hovering the Dynamic Island reveals a quick-settings dropdown with global-disable, auto-paste, and settings-window controls; inline recording timer while hovering (#135)
- **Accessibility permission reset** troubleshooting button in the permissions banner — resets the app's stale TCC entry for the current bundle id (`tccutil reset Accessibility`) and reopens System Settings
- **Save dictation output to file**: optional "Save Transcript to File" (`.txt`) and "Save Audio to File" (`.wav`) toggles for live hotkey dictation, with a configurable output folder (defaults to `Documents/Murmur`). When either is enabled, text is still copied to the clipboard but auto-paste is paused (`file_output.rs`).
- **History source badge**: each history entry now shows whether it came from live recording ("Mic") or a transcribed file ("File", with the source file name).
- **Built-in code vocabulary** — code-aware vocabulary now works with no folder selected, biasing transcription toward a curated dev-term dictionary (`useEffect`, `kubectl`, `stderr`, …); an optional project folder layers your own identifiers on top (`vocab::builtin_terms_prompt`).
- **Custom voice commands** — define your own spoken `phrase → replacement` pairs (applied after the built-in commands) in Settings (`voice_commands::apply_voice_commands_with_custom`).
- **Transcript cleanup sub-toggles** — independently turn off "remove filler words" and "capitalize sentences" while keeping cleanup on.
- **Per-app transcript-cleanup override** — per-app profiles can now force cleanup on/off per frontmost app, alongside the existing auto-paste override.

### Changed
- **Unified Vocabulary settings** — the manual Custom Vocabulary input and the Code-Aware Vocabulary controls now live together in one "Vocabulary" section (both feed the same Whisper initial prompt).

### Fixed
- **Microphone permission banner no longer false-negatives** after a dev rebuild or app move (stale TCC, #190). The banner now reads the live 4-state `AVCaptureDevice` authorization status and treats `notDetermined`/`unknown` as transient (not a hard "denied"), so a stale TCC entry can't mislabel a working mic. Added a microphone **reset** troubleshooting button (`tccutil reset Microphone <bundle-id>`) mirroring the Accessibility reset.
- Strip recording-status-changed emissions from `ensure_vad_model` to reduce event noise

## [0.11.0] - 2026-06-19

### Added
- **Insights dashboard** — usage analytics view surfacing words, WPM, recordings, and token metrics (#196)
- **Per-app profiles** — frontmost-app detection drives per-application dictation settings and behavior (#199)
- **Voice commands** — spoken command recognition during dictation (#197)
- **AI cleanup** — post-transcription text cleanup pass (#198)
- **Multi-language support** — configurable default language and additional language selection (#200)
- **Multi-file drag-and-drop** — queue and transcribe multiple audio files via drag-and-drop (#201)
- **Code-aware vocabulary** — vocabulary biasing for code and technical terms (#202)

### Fixed
- **Microphone permission stale-TCC fix** — banner no longer false-negatives from a stale TCC entry (#204)
- **Auto-paste `.textClipping` fix** — corrects clipboard/auto-paste handling to prevent `.textClipping` artifacts (#203)

## [0.8.0] - 2026-03-02

### Added
- **Structured event system** with `TauriEmitterLayer`, ring buffer, JSONL export, and privacy stripping (`telemetry.rs`)
- **Log viewer window** with Events and Metrics tabs for real-time structured event inspection

## [0.7.8] - 2026-03-01

### Fixed
- Cache `WhisperState` to eliminate per-transcription alloc/free cycles, improving latency

## [0.7.7] - 2026-03-01

### Added
- **Collapsible accordion sections** for the settings panel
- **Pre-VAD RMS logging** and VAD sensitivity slider for tuning speech detection

## [0.7.6] - 2026-02-28

### Fixed
- CI: set `CMAKE_OSX_DEPLOYMENT_TARGET=11.0` to fix `std::filesystem` errors with Xcode 16.4
- CI: add ARM i8mm flags to rust check job

## [0.7.5] - 2026-02-28

### Added
- **Silero VAD pre-processing** to filter silence and prevent whisper hallucination loops (`vad.rs`)
- **Configurable auto-paste delay** with retry logic and failure notification

### Fixed
- Discard phantom recordings and add transcription logging
- Reposition overlay on display configuration change

### Changed
- Split `lib.rs` into focused single-responsibility modules (`state.rs`, `audio.rs`, etc.)
- Split `keyboard.rs` into focused submodules
- Rename `ui/` to `app/` at repo root

## [0.7.0] - 2026-02-27

### Added
- **"Both" recording mode** — simultaneous hold-down + double-tap (`useCombinedToggle.ts`)

### Fixed
- Allow scrolling within long transcription history entries
- Restore tray icon and fix overlay click surfacing main window

## [0.6.7] - 2026-02-27

### Changed
- **Rebrand to Murmur** — app rename with new icon

## [0.6.5] - 2026-02-26

### Added
- **OTA auto-updater** with min-version enforcement (`useAutoUpdater.ts`, `lib/updater.ts`)
- Custom styled select dropdowns replacing native selects

### Fixed
- Log accessibility permission status in keyboard listener start/stop

## [0.6.2] - 2026-02-26

### Added
- **Microphone device selection** in settings
- **Launch at login** toggle

## [0.6.0] - 2026-02-26

### Added
- **Interactive overlay** with Dynamic Island notch integration (`OverlayWidget.tsx`, `commands/overlay.rs`)

## [0.5.3] - 2026-02-24

### Added
- Group model selector by backend (Moonshine / Whisper)
- CI: Rust tests and settings migration tests in CI pipeline
- CI: post-build smoke test in release workflow

### Fixed
- Statically link sherpa-rs to fix launch crash

## [0.5.0] - 2026-02-23

### Added
- **Moonshine transcription backend** via sherpa-rs as an alternative to Whisper
- **Hold-Down recording mode** replacing Key Combo mode (press to start, release to stop)
- `TranscriptionBackend` trait extracted from `transcriber.rs` for backend abstraction

### Fixed
- Eliminate auto-paste toggle race conditions and silent failures
- Surface Control shortcut failures and warn in settings

## [0.4.0] - 2026-02-20

### Added
- **In-app model downloader** for first-launch onboarding
- Per-phase timing instrumentation for the transcription pipeline

### Fixed
- Surface rdev listener failures and add heartbeat logging

## [0.3.2] - 2026-02-19

### Fixed
- Auto-paste toggle shrinks and loses track in dark mode
- Set `signingIdentity` so local builds use Developer ID cert
- Use draft-then-publish pattern in release workflow

## [0.3.0] - 2026-02-19

### Added
- **Live resource monitor** with CPU/memory chart (`resource_monitor.rs`, `useResourceMonitor.ts`)
- **Logging viewer** for inspecting app logs in real time
- **Double-tap modifier key recording mode** — double-tap Shift/Option/Control to start recording, single tap to stop
- **Recording mode setting** — choose between "Key Combo" and "Double-Tap" modes in Settings
- Unit tests (23 tests) for the `DoubleTapDetector` state machine
- `keyboard.rs` module for double-tap detection and rdev listener management

### Fixed
- Settings help text incorrectly described recording behavior
- rdev macOS crash: switched to git `main` branch and added `set_is_main_thread(false)` to prevent TIS/TSM segfaults

### Changed
- Accessibility permission now also required for double-tap recording mode

## [0.2.0] - 2026-02-19

### Added
- Native audio capture via cpal (replaced Web Audio + Python sidecar)
- Pure Rust transcription pipeline via whisper-rs with Metal GPU acceleration
- Auto-paste toggle with osascript Cmd+V simulation
- File-based logging with rotation (`~/Library/Application Support/local-dictation/logs/`)
- Word statistics with stats bar and localStorage persistence
- Custom hotkey binding
- Status widget — tray icon, overlay pill, audio waveform
- Warm neutral UI redesign

### Removed
- Python sidecar dependency — all processing is now pure Rust
- Web Audio capture module (`audioCapture.ts`)

## [0.1.0] - 2026-02-19

### Added
- Tauri desktop app with React/TypeScript frontend
- System tray integration (menubar icon)
- Global hotkey support (Shift+Space, Option+Space, Control+Space)
- Settings panel (model selection, hotkey configuration)
- Transcription history with copy-to-clipboard
- Recording status indicator with duration timer
- macOS permissions guidance
- About window with version info
- Production build with DMG installer
- Python sidecar for transcription (whisper.cpp)
- JSON-based communication protocol
- Support for multiple Whisper models (tiny.en to large-v3-turbo)
- Local processing with no cloud dependencies
