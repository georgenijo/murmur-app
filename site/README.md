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
node site/tools/check-landing.mjs              # axe, overflow, images, console, motion; writes docs/landing/*.png
node site/tools/check-landing.mjs --no-shots   # the same checks, without touching docs/landing/
```

## CI and publishing

- **Check.** The `site-check` job in `.github/workflows/ci.yml` runs
  `check-landing.mjs --no-shots` on every pull request or push that changes
  `site/**`, and `ci-pass` requires it. It never rewrites `docs/landing/*.png`.
  Refresh those screenshots locally with the first command above.
- **Publish.** `.github/workflows/pages.yml` uploads `site/` to GitHub Pages on
  every push to `main` that changes `site/**`, and on manual dispatch. The page
  lives at `https://georgenijo.github.io/murmur-app/`; the `og:url` and
  `og:image` tags in `index.html` assume that address.
- **One-time setup.** In the repository, open Settings → Pages and set Source to
  **GitHub Actions**. Until then the deploy job fails at `configure-pages`.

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
