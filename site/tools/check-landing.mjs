// Checks the landing page and writes its screenshots.
//
//   node site/tools/check-landing.mjs            # check, then write docs/landing/*.png
//   node site/tools/check-landing.mjs --no-shots # check only
//
// Serves site/ from a local static server (no network beyond 127.0.0.1). At 1440
// and 390 wide, with and without reduced motion, it fails on console errors,
// off-site requests, unloaded images, horizontal page scroll, missing landmarks,
// axe-core violations, a HUD island that covers the brand or Download button, and
// broken interactions: hold-to-talk, phantom-tap discard, double-tap mode,
// keyboard use of the on-screen key, rule inspector, tabs, model filter, and the
// overlay switch. Uses Playwright and axe-core from app/node_modules (`npm ci` in app/).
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
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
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
const expect = (ok, msg) => { if (!ok) problems.push(msg); };
const overlap = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

async function checkInteractions(page, tag) {
  const state = () => page.getAttribute('[data-release]', 'data-state');
  const typed = () => page.textContent('[data-typed]');
  const key = page.locator('[data-keycap]');
  await key.scrollIntoViewIfNeeded();
  const box = await key.boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  // Hold to talk: press, words stream, release, transcribe, land.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(700);
  expect(await state() === 'listen', `${tag}: holding the key did not start listening (state ${await state()})`);
  expect(await page.getAttribute('[data-island]', 'data-state') === 'listen', `${tag}: the HUD island did not listen while the key was held`);
  // Streamed words must render with a visible gap between them, not run together.
  const gaps = await page.$$eval('[data-said] .w', (ws) => ws.slice(1).map((w, i) => {
    const a = ws[i].getBoundingClientRect(), b = w.getBoundingClientRect();
    return a.top === b.top ? b.left - a.right : null;
  }).filter((g) => g !== null));
  expect(gaps.length > 0 && gaps.every((g) => g >= 4), `${tag}: streamed words run together (gaps ${gaps.map((g) => g.toFixed(1)).join(', ')} px)`);
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-release]').dataset.state === 'done', null, { timeout: 3000 }).catch(() => {});
  expect(await state() === 'done', `${tag}: releasing the key did not land the text`);
  expect((await typed()).includes('4:30 PM'), `${tag}: typed result is wrong: ${await typed()}`);

  // A tap shorter than 0.3 s is a phantom trigger.
  await page.mouse.down(); await page.waitForTimeout(80); await page.mouse.up();
  await page.waitForTimeout(120);
  expect(await state() === 'cancel', `${tag}: a quick tap was not discarded (state ${await state()})`);

  // Keyboard only: Space held on the focused key.
  await key.focus();
  await page.keyboard.down('Space'); await page.waitForTimeout(500); await page.keyboard.up('Space');
  await page.waitForFunction(() => document.querySelector('[data-release]').dataset.state === 'done', null, { timeout: 3000 }).catch(() => {});
  expect(await state() === 'done', `${tag}: holding Space on the focused key did not complete a dictation`);

  // Terminal sample, then double-tap mode from the settings pane.
  await page.check('input[name="dest"][value="terminal"]', { force: true });
  await page.check('input[name="mode"][value="double"]', { force: true });
  await key.scrollIntoViewIfNeeded();
  const b2 = await key.boundingBox();
  await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
  for (let i = 0; i < 2; i++) { await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up(); await page.waitForTimeout(90); }
  expect(await state() === 'listen', `${tag}: double-tap did not start listening (state ${await state()})`);
  await page.waitForTimeout(500);
  await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-release]').dataset.state === 'done', null, { timeout: 3000 }).catch(() => {});
  expect((await typed()).includes('--test-threads=1'), `${tag}: double-tap terminal sample did not land: ${await typed()}`);
  await page.check('input[name="mode"][value="hold"]', { force: true });
  await page.check('input[name="dest"][value="notes"]', { force: true });

  // Rule inspector.
  await page.check('input[name="utter"][value="4"]', { force: true });
  expect((await page.textContent('[data-ins-typed]')).includes('--test-threads=1'), `${tag}: rule inspector did not switch`);
  expect(await page.$eval('.stages li[data-stage="cli"]', (li) => li.classList.contains('on')), `${tag}: CLI stage not lit for a command`);
  await page.check('input[name="utter"][value="0"]', { force: true });

  // Tabs with the keyboard.
  await page.focus('#tab-home');
  await page.keyboard.press('ArrowRight');
  expect(await page.getAttribute('#tab-notes', 'aria-selected') === 'true', `${tag}: ArrowRight did not select the Notetaker tab`);
  expect(await page.isVisible('#panel-notes .lanes'), `${tag}: Notetaker panel not visible after selecting it`);
  await page.keyboard.press('Home');

  // Model filter.
  await page.check('input[name="accel"][value="ane"]', { force: true });
  const visibleModels = await page.$$eval('[data-models] li', (ls) => ls.filter((l) => !l.hidden).length);
  expect(visibleModels === 1, `${tag}: Neural Engine filter shows ${visibleModels} models, expected 1`);
  await page.check('input[name="accel"][value="all"]', { force: true });

  // Overlay switch moves the page's own HUD to the bottom as a pill.
  await page.check('input[name="overlay"][value="pill"]', { force: true });
  const pillTop = await page.$eval('[data-island]', (el) => el.getBoundingClientRect().top);
  expect(pillTop > 200, `${tag}: floating pill did not move to the bottom (top ${pillTop})`);
  await page.check('input[name="overlay"][value="notch"]', { force: true });
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(300);
}

const browser = await chromium.launch();
try {
  if (writeShots) mkdirSync(shotsDir, { recursive: true });
  for (const vp of VIEWPORTS) {
    for (const motion of ['reduce', 'no-preference']) {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: motion, hasTouch: false });
      const tag = `${vp.name}/${motion}`;
      page.on('console', (m) => { if (m.type() === 'error') problems.push(`${tag}: console error: ${m.text()}`); });
      page.on('pageerror', (e) => problems.push(`${tag}: page error: ${e.message}`));
      page.on('requestfailed', (r) => problems.push(`${tag}: request failed: ${r.url()}`));
      page.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) problems.push(`${tag}: off-site request: ${r.url()}`); });
      await page.goto(base, { waitUntil: 'networkidle' });

      // Scroll through so lazy images load.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) { scrollTo({ top: y, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 50)); }
        scrollTo({ top: 0, behavior: 'instant' });
      });
      await page.waitForTimeout(300);

      const dom = await page.evaluate(() => {
        const r = (s) => document.querySelector(s)?.getBoundingClientRect().toJSON();
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          brokenImages: [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src')),
          landmarks: ['header', 'main', 'footer', 'nav', 'h1'].filter((s) => !document.querySelector(s)),
          h1s: document.querySelectorAll('h1').length,
          island: r('[data-island]'), brand: r('.top .brand'), download: r('.top .btn'),
          wideElements: [...document.querySelectorAll('body *')]
            .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && !el.closest('.island'))
            .slice(0, 5).map((el) => el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '')),
        };
      });
      expect(dom.overflow <= 0, `${tag}: page scrolls sideways by ${dom.overflow}px (${dom.wideElements.join(', ')})`);
      expect(!dom.brokenImages.length, `${tag}: images did not load: ${dom.brokenImages.join(', ')}`);
      expect(!dom.landmarks.length, `${tag}: missing ${dom.landmarks.join(', ')}`);
      expect(dom.h1s === 1, `${tag}: expected one h1, found ${dom.h1s}`);
      expect(!overlap(dom.island, dom.brand), `${tag}: the idle HUD island covers the brand`);
      expect(!overlap(dom.island, dom.download), `${tag}: the idle HUD island covers the Download button`);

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
      }
      await checkInteractions(page, tag);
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
