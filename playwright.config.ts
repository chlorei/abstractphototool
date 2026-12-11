import { defineConfig } from '@playwright/test';

/** Needs an installed Chrome and a fresh `npm run build`: the tests open dist/. */
export default defineConfig({
  testDir: 'tests/browser',
  timeout: 90_000,
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    launchOptions: { args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] },
  },
  // Serves the sources to render.spec.ts, which looks inside the studio.
  webServer: { command: 'npx vite --port 5198 --strictPort --bypass-lock', url: 'http://localhost:5198/', reuseExistingServer: false },
});
