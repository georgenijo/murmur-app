// Checks the landing page and writes its screenshots.
//
//   node site/tools/check-landing.mjs            # check, then write docs/landing/*.png
//   node site/tools/check-landing.mjs --no-shots # check only
//
// Serves site/ from a local static server (no network beyond 127.0.0.1) and, at
// 1440 and 390 wide: fails on console errors, unloaded images, horizontal page
// scroll, missing landmarks, and any axe-core violation. Uses the Playwright
// and axe-core already installed under app/node_modules (run `npm ci` in app/).
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const siteDir = join(root, 'site');
const shotsDir = join(root, 'docs/landing');
const require = createRequire(join(root, 'app/package.json'));
const { chromium } = require('@playwright/test');
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const writeShots = !process.argv.includes('--no-shots');

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = normalize(join(siteDir, path.endsWith('/') ? `${path}index.html` : path));
  if (!file.startsWith(siteDir) || file.includes(`${siteDir}/tools`)) { res.writeHead(404).end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}/`;

const VIEWPORTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'mobile-390', width: 390, height: 844 },
];

const problems = [];
const browser = await chromium.launch();
try {
  if (writeShots) mkdirSync(shotsDir, { recursive: true });
  for (const vp of VIEWPORTS) {
    for (const motion of ['reduce', 'no-preference']) {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: motion });
      const tag = `${vp.name}/${motion}`;
      page.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag}: console error: ${m.text()}`); });
      page.on('pageerror', (e) => problems.push(`${tag}: page error: ${e.message}`));
      page.on('requestfailed', (r) => problems.push(`${tag}: request failed: ${r.url()}`));
      page.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) problems.push(`${tag}: off-site request: ${r.url()}`); });
      await page.goto(base, { waitUntil: 'networkidle' });

      // Scroll through so lazy images load and every section reveals.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) { scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 60)); }
        scrollTo({ top: 0, behavior: 'instant' });
      });
      await page.waitForTimeout(motion === 'reduce' ? 200 : 900);

      const dom = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        brokenImages: [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src')),
        hiddenReveals: [...document.querySelectorAll('.reveal')].filter((el) => getComputedStyle(el).opacity !== '1').length,
        landmarks: ['header', 'main', 'footer', 'nav', 'h1'].filter((s) => !document.querySelector(s)),
        h1s: document.querySelectorAll('h1').length,
        // The hero pill (resting on "Pasted") must not sit on top of the held key.
        pillOverKey: (() => {
          const p = document.querySelector('.pill').getBoundingClientRect();
          const k = document.querySelector('.hold-key').getBoundingClientRect();
          return p.left < k.right && k.left < p.right && p.top < k.bottom && k.top < p.bottom;
        })(),
        wideElements: [...document.querySelectorAll('body *')]
          .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && !el.closest('.table-scroll'))
          .slice(0, 5).map((el) => el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '')),
      }));
      if (dom.overflow > 0) problems.push(`${tag}: page scrolls sideways by ${dom.overflow}px (${dom.wideElements.join(', ')})`);
      if (dom.brokenImages.length) problems.push(`${tag}: images did not load: ${dom.brokenImages.join(', ')}`);
      if (dom.hiddenReveals) problems.push(`${tag}: ${dom.hiddenReveals} sections still hidden after scrolling`);
      if (dom.landmarks.length) problems.push(`${tag}: missing ${dom.landmarks.join(', ')}`);
      if (motion === 'reduce' && dom.pillOverKey) problems.push(`${tag}: hero pill overlaps the key`);
      if (dom.h1s !== 1) problems.push(`${tag}: expected one h1, found ${dom.h1s}`);

      if (motion === 'reduce') {
        await page.addScriptTag({ content: axeSource });
        const axe = await page.evaluate(async () => {
          const r = await window.axe.run(document, { resultTypes: ['violations'] });
          return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
        });
        axe.forEach((v) => problems.push(`${tag}: axe ${v}`));
        if (writeShots) {
          const file = join(shotsDir, `landing-${vp.name}.png`);
          await page.screenshot({ path: file, fullPage: true });
          console.log(`wrote ${file}`);
        }
      } else {
        // With motion on, the hero loop must actually run and its pause control must show.
        const phases = new Set();
        for (let i = 0; i < 14; i++) { phases.add(await page.getAttribute('[data-stage]', 'data-phase')); await page.waitForTimeout(500); }
        if (!phases.has('listen') || !phases.has('pasted')) problems.push(`${tag}: hero loop did not run (saw ${[...phases].join(', ')})`);
        if (await page.isHidden('[data-stage-toggle]')) problems.push(`${tag}: hero pause control is hidden while motion runs`);
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Landing page checks passed at 1440 and 390, with and without reduced motion.');
