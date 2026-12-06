import { defineConfig } from '@playwright/test';

const port = Number(process.env.MURMUR_VISUAL_PORT ?? 1420);
const webkitSpec = '**/insights-tooltip-geometry.spec.ts';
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
const server = process.env.MURMUR_VISUAL_PREVIEW === '1' ? 'preview' : 'dev';

export default defineConfig({
  testDir: './visual-tests',
  fullyParallel: true,
  projects: [
    { name: 'chromium', testIgnore: [webkitSpec, ...containerSpecs, ...devSpecs], use: { browserName: 'chromium' } },
    { name: 'chromium-dev', testMatch: devSpecs, use: { browserName: 'chromium' } },
    { name: 'chromium-container', testMatch: containerSpecs, use: { browserName: 'chromium' } },
    { name: 'webkit', testMatch: webkitSpec, use: { browserName: 'webkit' } },
  ],
  reporter: 'line',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 880, height: 720 },
    deviceScaleFactor: 1,
    // Keep time-based fixture text independent of the machine's time zone.
    timezoneId: 'UTC',
  },
  webServer: {
    command: `npm run ${server} -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/visual-fixtures.html`,
    reuseExistingServer: !process.env.CI,
  },
});
