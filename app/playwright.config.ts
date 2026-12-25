import { defineConfig } from '@playwright/test';

const port = Number(process.env.MURMUR_VISUAL_PORT ?? 1420);
// The app runs in WebKit, so geometry that depends on the engine is checked there.
const webkitSpecs = ['**/insights-tooltip-geometry.spec.ts', '**/windowed-transcript.spec.ts'];
// These specs need the container's font metrics, CSS source, or window geometry.
const containerSpecs = [
  '**/first-run-interaction.spec.ts',
  '**/typography.spec.ts',
  '**/window-lifecycle-zoom.spec.ts',
];
// These specs load source modules through the Vite dev server.
const devSpecs = [
  '**/window-fullscreen.spec.ts',
  '**/window-lifecycle.spec.ts',
];
// CI sets MURMUR_VISUAL_PREVIEW per job: '1' serves the bundle an earlier step built, '0' the dev server.
// Unset on a developer machine, the main project runs against a bundle built here and the other
// projects keep the dev server. Transforming modules for every page load cost over half the suite's CPU.
const mode = process.env.MURMUR_VISUAL_PREVIEW;
const split = mode === undefined && !process.env.CI;
const bundlePort = split ? port + 1000 : port;
const url = (serverPort: number) => `http://127.0.0.1:${serverPort}`;
const listen = (serverPort: number) => `--host 127.0.0.1 --port ${serverPort} --strictPort`;

const configuredServer = {
  command: `npm run ${mode === '1' ? 'preview' : 'dev'} -- ${listen(port)}`,
  url: `${url(port)}/visual-fixtures.html`,
  reuseExistingServer: !process.env.CI,
};
// Outside node_modules, which worktrees sometimes share through a symlink.
const outDir = '--outDir .visual-build';
const bundleServer = {
  command: `npx vite build --mode development ${outDir} && npx vite preview ${outDir} ${listen(bundlePort)}`,
  url: `${url(bundlePort)}/visual-fixtures.html`,
  env: { MURMUR_VISUAL_PREVIEW: '1', NODE_ENV: 'development' },
  // A server left running would serve an old build.
  reuseExistingServer: false,
  timeout: 120_000,
};

export default defineConfig({
  testDir: './visual-tests',
  fullyParallel: true,
  projects: [
    { name: 'chromium', testIgnore: [...webkitSpecs, ...containerSpecs, ...devSpecs], use: { browserName: 'chromium', baseURL: url(bundlePort) } },
    { name: 'chromium-dev', testMatch: devSpecs, use: { browserName: 'chromium' } },
    { name: 'chromium-container', testMatch: containerSpecs, use: { browserName: 'chromium' } },
    { name: 'webkit', testMatch: webkitSpecs, use: { browserName: 'webkit' } },
  ],
  reporter: 'line',
  use: {
    baseURL: url(port),
    viewport: { width: 880, height: 720 },
    deviceScaleFactor: 1,
    // Keep time-based fixture text independent of the machine's time zone.
    timezoneId: 'UTC',
  },
  webServer: split ? [configuredServer, bundleServer] : configuredServer,
});
