// The published map without a signal, and what happens when a new version comes out. It has a server and a stamped copy of
// its own, because the ordinary one on this computer keeps no files.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { last, at } = require('../days.js');
const ROOT = path.join(__dirname, '../..'), RECORDED = fs.readFileSync(path.join(__dirname, 'departures.json'));
const day = new Date(at(last(5), '10:00:00'));

async function site() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-')), out = path.join(dir, 'site');
  const bart = http.createServer((q, r) => r.end(RECORDED));
  await new Promise(ok => bart.listen(0, '127.0.0.1', ok));
  let server, port = 0;
  const s = {
    out,
    // change: edits a copy of public/ first, as a merge would.
    publish(change) {
      fs.rmSync(dir, { recursive: true, force: true });
      const from = path.join(dir, 'public');
      fs.cpSync(path.join(ROOT, 'public'), from, { recursive: true });
      if (change) change(from);
      execFileSync(process.execPath, [path.join(ROOT, 'tools/stamp.js'), from, out]);
    },
    unstamped() { fs.rmSync(out, { recursive: true }); fs.cpSync(path.join(ROOT, 'public'), out, { recursive: true }); },
    async start() {
      server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { PATH: process.env.PATH, PORT: String(port), MAP_DIR: out, BART_ETD_URL: `http://127.0.0.1:${bart.address().port}/` } });
      port = await new Promise(ok => server.stdout.on('data', d => { const m = /localhost:(\d+)/.exec(d); if (m) ok(+m[1]); }));
      s.url = `http://localhost:${port}/`;
    },
    // No signal: nothing answers at all.
    async stop() { const gone = new Promise(ok => server.on('exit', ok)); server.kill(); await gone; },
    async end() { server.kill(); bart.close(); bart.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  s.publish();
  // The server needs a port that stays the same after a restart.
  port = await new Promise(ok => { const x = http.createServer().listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => ok(p)); }); });
  await s.start();
  return s;
}
const version = page => page.evaluate(() => document.documentElement.dataset.version);
const keeps = page => expect.poll(() => page.evaluate(async () => !!navigator.serviceWorker.controller && (await caches.keys()).filter(k => k.startsWith('map-')).length), { timeout: 20e3 }).toBeTruthy();
const streets = page => expect.poll(() => page.evaluate(() => BartMap.map.isStyleLoaded() && BartMap.map.areTilesLoaded() && BartMap.map.queryRenderedFeatures({ layers: ['hwy', 'major', 'water'] }).length), { timeout: 20e3 }).toBeGreaterThan(0);
const back = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

let map;
test.beforeEach(async ({ page }) => { map = await site(); await page.clock.setFixedTime(day); });
test.afterEach(() => map.end());

test('opens without a signal, with trains from the timetable', async ({ page }) => {
  await page.goto(map.url);
  await expect(page.locator('#statusText')).toContainText('live from BART');
  await page.selectOption('#station', 'EMBR');
  await keeps(page);
  await page.reload(); // now the streets come through the worker, which keeps them
  await streets(page);
  await map.stop();
  await page.reload();
  await expect(page.locator('#statusText')).toHaveText(/^[1-9]\d* trains, from the timetable\. /);
  await expect(page.locator('#station')).toHaveValue('EMBR');
  await expect(page.locator('#board li').first()).toBeVisible();
  expect(await page.evaluate(() => document.fonts.check('500 12px "Barlow Semi Condensed"'))).toBe(true);
  await streets(page);
  // With a signal again, live trains come back by themselves.
  await map.start();
  await back(page);
  await expect(page.locator('#statusText')).toContainText('live from BART');
});

test('a new version replaces the old one as a whole, the next time the map is looked at', async ({ page }) => {
  await page.goto(map.url);
  await keeps(page);
  const first = await version(page);
  map.publish(dir => { for (const f of ['app.js', 'messages.js']) fs.appendFileSync(path.join(dir, f), `\nwindow.NEW = (window.NEW || 0) + 1;`); });
  await page.reload();
  expect(await version(page)).toBe(first); // it opens at once with what is on the device
  expect(await page.evaluate(() => window.NEW)).toBeUndefined();
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).filter(k => k.startsWith('map-')).length), { timeout: 20e3 }).toBe(2);
  await expect.poll(async () => { await back(page).catch(() => {}); return version(page).catch(() => first); }, { timeout: 20e3 }).not.toBe(first);
  await expect.poll(() => page.evaluate(() => window.NEW)).toBe(2);
});

test('keeps the version it has when a new one arrives only in part', async ({ page }) => {
  await page.goto(map.url);
  await keeps(page);
  const first = await version(page);
  // The site gives out the new list of files, but a file that changed is from yet another version.
  const next = dir => fs.appendFileSync(path.join(dir, 'app.js'), '\nwindow.NEW = 1;');
  map.publish(next);
  fs.appendFileSync(path.join(map.out, 'app.js'), '\n// from yet another version');
  const sets = () => page.evaluate(async () => (await caches.keys()).filter(k => k.startsWith('map-')).length);
  // Look for the new version now, and wait until it is refused.
  const look = () => page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration(), found = new Promise(ok => r.addEventListener('updatefound', () => {
      const w = r.installing, done = () => ['activated', 'redundant'].includes(w.state) && ok(w.state);
      w.addEventListener('statechange', done); done();
    }));
    r.update().catch(() => {});
    return found;
  });
  expect(await look()).toBe('redundant');
  expect(await sets()).toBe(1);
  await back(page);
  await page.waitForTimeout(500); // it would open a new one now
  expect(await version(page)).toBe(first);
  await map.stop();
  await page.reload();
  expect(await version(page)).toBe(first);
  await expect(page.locator('#statusText')).toContainText('from the timetable');
  // Once the site is whole, the update goes through.
  map.publish(next);
  await map.start();
  expect(await look()).toBe('activated');
  expect(await sets()).toBe(2);
});

test('without the stamp nothing is kept, which also clears what was', async ({ page }) => {
  await page.goto(map.url);
  await keeps(page);
  map.unstamped();
  await page.reload();
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length), { timeout: 20e3 }).toBe(0);
  await page.reload();
  expect(await version(page)).toBeUndefined();
  await expect(page.locator('#statusText')).toContainText('live from BART');
});
