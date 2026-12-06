# Murmur landing page

A static marketing page for Murmur, built from plain HTML, CSS and a small
script. It has no build step, no dependencies and no external requests. The
design language is described in `docs/landing/DESIGN.md`.

## View it

```bash
python3 -m http.server -d site 8000   # then open http://127.0.0.1:8000
```

Opening `site/index.html` directly also works.

## Check it and update the screenshots

Both tools use the Playwright and axe-core already installed in `app/`
(`cd app && npm ci`).

```bash
node site/tools/check-landing.mjs   # axe, overflow, images, console, motion; writes docs/landing/*.png
```

To regenerate the app renders in `site/assets/`, serve the visual-fixture
bundle in production mode and capture it:

```bash
cd app
MURMUR_VISUAL_PREVIEW=1 npx vite build
MURMUR_VISUAL_PREVIEW=1 npx vite preview --host 127.0.0.1 --port 1438 --strictPort &
cd ..
node site/tools/capture-app-shots.mjs
```

The fixtures mock all IPC, so capturing uses no microphone, model or network.

Every claim on the page comes from `README.md` or `docs/FEATURES.md`. Check
any change against those files.
