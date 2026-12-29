// Tests of the screen, in a real browser: npm run test:screen
const { defineConfig, devices } = require('@playwright/test');

const PORT = 5188;
module.exports = defineConfig({
  testDir: 'tools/screen',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  timeout: 45e3,
  expect: { timeout: 10e3 },
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, locale: 'en-US', timezoneId: 'America/Los_Angeles' },
  projects: [
    { name: 'phone', use: devices['Pixel 7'] },
    { name: 'computer', use: { viewport: { width: 1280, height: 800 } } },
    // Safari's engine, as on an iPhone. Runs on GitHub, or with SAFARI=1 where Playwright's WebKit is installed.
    // An iPhone has 9 pixels for each one here. Without a graphics chip, drawing them all can freeze the page for seconds.
    ...(process.env.CI || process.env.SAFARI ? [{ name: 'iphone', use: { ...devices['iPhone 15'], deviceScaleFactor: 1 } }] : []),
  ],
  // The tests bring their own departures. If one ever got past them, this address leads nowhere, not to BART.
  webServer: { command: 'node server.js', port: PORT, env: { PORT: String(PORT), BART_ETD_URL: 'http://127.0.0.1:9/' } },
});
