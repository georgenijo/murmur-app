// Renders real Murmur screens for the landing page from the app's visual fixtures.
//
// The fixtures render the production React UI with mocked Tauri IPC, so nothing
// here talks to a microphone, a model, or the network. Build and serve the
// fixture bundle first (production mode, so the DEV badge is gone):
//
//   cd app
//   MURMUR_VISUAL_PREVIEW=1 npx vite build
//   MURMUR_VISUAL_PREVIEW=1 npx vite preview --host 127.0.0.1 --port 1438 --strictPort
//
// then, from the repository root:
//
//   node site/tools/capture-app-shots.mjs [http://127.0.0.1:1438]
//
// The Home fixture's placeholder history copy is swapped for sample dictations
// in the DOM before the shot. Everything else is the fixture as the tests see it.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const require = createRequire(join(root, 'app/package.json'));
const { chromium } = require('@playwright/test');

const base = process.argv[2] ?? 'http://127.0.0.1:1438';
const out = join(root, 'site/assets');
mkdirSync(out, { recursive: true });

// Sample dictations: invented text, chosen to show what the text pipeline does.
const HOME_TEXT = [
  [/^The compact transcript keeps.*/, 'Moved the design review to Thursday at 4:30 PM so the beta build can land first.'],
  [/^Imported audio uses.*/, 'Recap: onboarding copy is final, the installer still needs a signed build, and Sam owns the release notes.'],
  [/^History owns the window.*/, 'Can you check whether anything is still listening on port 8080 before the demo?'],
  [/^Local fixture dictation from 1 day ago.*/, 'Thanks for the quick turnaround. I will send the updated numbers by Friday.'],
  [/^Local fixture dictation from 2 days ago.*/, 'cargo test -- --test-threads=1'],
  [/^Local fixture dictation from 3 days ago.*/, 'Interview notes: the team wants fewer meetings and clearer owners for each launch step.'],
  [/^Local fixture dictation from 4 days ago.*/, 'Version 2.17.2 fixes the crash on wake, so we can close the three oldest tickets.'],
  [/^Local fixture dictation from 5 days ago.*/, 'Grocery run: oat milk, lemons, two loaves of bread, and coffee filters.'],
  [/^Local fixture dictation from 6 days ago.*/, 'The first draft is in the shared folder. Comments welcome before September 17, 2026.'],
  [/^Local fixture dictation from \d+ days ago.*/, 'Followed up with the venue about the room for the offsite.'],
  [/^local-note-11\.wav$/, 'voice-memo.m4a'],
];

const SHOTS = [
  { name: 'app-home', state: 'idle', text: HOME_TEXT },
  { name: 'app-notetaker', state: 'meetings-recording' },
  { name: 'app-insights', state: 'insights-more' },
];

const browser = await chromium.launch();
try {
  for (const shot of SHOTS) {
    const page = await browser.newPage({
      viewport: { width: 1180, height: 740 },
      deviceScaleFactor: 2,
      colorScheme: 'dark',
      reducedMotion: 'reduce',
      timezoneId: 'UTC',
    });
    await page.goto(`${base}/visual-fixtures.html?state=${shot.state}&appearance=dark`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    if (shot.text) {
      const rules = shot.text.map(([re, to]) => [re.source, to]);
      await page.evaluate((pairs) => {
        const compiled = pairs.map(([src, to]) => [new RegExp(src), to]);
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.nodeValue.trim();
          const hit = compiled.find(([re]) => re.test(text));
          if (hit) node.nodeValue = hit[1];
        }
      }, rules);
    }
    const file = join(out, `${shot.name}.png`);
    await page.screenshot({ path: file });
    console.log(file);
    await page.close();
  }
} finally {
  await browser.close();
}
