// What people see and tap. Departures come from a recording, so nothing here contacts BART or the public feed.
const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const { last, at } = require('../days.js');
const RECORDED = JSON.parse(fs.readFileSync(path.join(__dirname, 'departures.json'), 'utf8'));
const PUBLIC = path.join(__dirname, '../../public');

// 10 in the morning on a weekday that the saved timetable covers.
const day = new Date(at(last(5), '10:00:00'));

// Safari's engine words a request that a reload cut off as if the site had refused it, and the map can start one at
// any moment. A site can't refuse its own page this way, so for our own files this isn't an error. A file that is
// really missing is caught by its answer instead.
const cutOff = (error, site) => error.replace('http: /', 'http://').startsWith(`Fetch API cannot load ${site}/`) && error.endsWith('due to access control checks.');

const test = base.extend({
  // What the feed answers. A test can take a destination out, let minutes pass, or turn the feed off.
  feed: async ({}, use) => use({ off: false, without: null, later: 0, asked: [] }),
  page: async ({ page, feed, baseURL }, use) => {
    const errors = [], outside = [];
    page.on('pageerror', e => { if (!cutOff(String(e), baseURL)) errors.push(String(e)); });
    page.on('response', r => { if (r.status() >= 400 && r.url().startsWith(baseURL) && !r.url().endsWith('/api/etd')) errors.push(r.status() + ' ' + r.url()); });
    await page.clock.setFixedTime(day);
    await page.route(url => url.origin !== baseURL && /^http/.test(url.protocol), route => { outside.push(route.request().url()); return route.abort(); });
    await page.route('**/api/etd', route => answer(route, feed));
    await use(page);
    expect(errors, 'errors on the page').toEqual([]);
    expect(outside, 'requests to other sites').toEqual([]);
  },
});
function answer(route, feed) {
  feed.asked.push(route.request().url());
  if (feed.off) return route.fulfill({ status: 503, json: { error: 'off' }, headers: { 'Access-Control-Allow-Origin': '*' } });
  const station = RECORDED.root.station.map(s => ({ ...s, etd: s.etd.filter(e => e.abbreviation !== feed.without).map(e => (feed.later ? { ...e, estimate: e.estimate.map(m => ({ ...m, minutes: String((+m.minutes || 0) - feed.later) })).filter(m => m.minutes > 0) } : e)) }));
  return route.fulfill({ json: { ageMs: 0, root: { station } }, headers: { 'Access-Control-Allow-Origin': '*' } });
}

const status = page => page.locator('#statusText');
const board = page => page.locator('#board');
const remind = page => page.locator('#leaveTrains').getByRole('button', { name: /^Remind me/ });
async function open(page) { await page.goto('/'); await expect(status(page)).toContainText('live from BART'); }
// Wait until the map has moved and loaded.
const finished = page => expect.poll(() => page.evaluate(() => !BartMap.map.isMoving() && BartMap.map.areTilesLoaded()), { timeout: 20e3 }).toBe(true);
async function reopen(page) { await finished(page); await page.reload(); await expect(status(page)).not.toHaveText('Connecting to BART'); }
const zoom = page => page.evaluate(() => BartMap.map.getZoom());

test('shows live trains, with the line list folded until it is opened', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText(/^\d+ trains, live from BART at 10:00 AM$/);
  await expect(page.locator('#lines')).toBeHidden();
  await page.click('#fold');
  await expect(page.locator('#lines')).toBeVisible();
  await reopen(page);
  await expect(page.locator('#lines')).toBeVisible();
});

test('uses the timetable when the feed is off', async ({ page, feed }) => {
  feed.off = true;
  await page.goto('/');
  await expect(status(page)).toHaveText(/^[1-9]\d* trains, from the timetable\. Live data is unavailable$/);
});

test('shows only one line, and remembers it', async ({ page }) => {
  await open(page);
  await page.click('#fold');
  await page.click('[data-only=RED]');
  await expect(page.locator('.toggle[aria-pressed=true]')).toHaveCount(1);
  await reopen(page);
  await expect(page.locator('.toggle[aria-pressed=true]')).toHaveText('Red');
  await page.click('[data-only=RED]');
  await expect(page.locator('.toggle[aria-pressed=false]')).toHaveCount(0);
});

test('moves the map to the chosen station, and remembers the station', async ({ page }) => {
  await open(page);
  expect(await zoom(page)).toBeLessThan(10);
  await page.selectOption('#station', 'EMBR');
  await expect.poll(() => zoom(page)).toBeCloseTo(12, 1);
  await reopen(page);
  await expect(page.locator('#station')).toHaveValue('EMBR');
  await expect.poll(() => zoom(page)).toBeCloseTo(12, 1);
  await finished(page);
  // The station is in the part of the map that nothing covers.
  const covered = await page.evaluate(() => {
    const p = BartMap.map.project([-122.396742, 37.792874]);
    return document.elementFromPoint(p.x, p.y).closest('#side, #zoom, #credit') !== null;
  });
  expect(covered).toBe(false);
  await page.click('#clear');
  await reopen(page);
  await expect(page.locator('#station')).toHaveValue('');
});

test('picks the nearest station from the location', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 37.8037, longitude: -122.2716 });
  await open(page);
  await page.click('#locate');
  await expect(page.locator('#station')).toHaveValue('12TH');
  await expect(page.locator('#where')).toContainText('looks nearest');
});

test('remembers the departures filter, and shows all when it has no trains', async ({ page, feed }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await page.click('#board [aria-label="Show only trains to Daly City"]');
  await reopen(page);
  await expect(board(page).locator('p')).toHaveText('Live departures to Daly City');
  // Every train to Daly City, whatever its line.
  await expect(board(page).locator('li')).toHaveText([/^Daly City.*9 min$/, /^Daly City.*17 min$/, /^Daly City.*29 min$/]);
  feed.without = 'DALY';
  await reopen(page);
  await expect(board(page).locator('p')).toContainText('No trains to Daly City listed right now');
  await expect(board(page).locator('li').filter({ hasText: 'Antioch' }).first()).toBeVisible();
  feed.without = null;
  await reopen(page);
  await expect(board(page).locator('p')).toHaveText('Live departures to Daly City');
  await board(page).getByRole('button', { name: 'Show all' }).click();
  await expect(board(page).locator('p')).toHaveText('Live departures');
});

test('remembers the way home at each station', async ({ page }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await page.click('#tabRide');
  await page.selectOption('#home', 'YELLOW0');
  await expect(page.locator('#advice')).toContainText('Your next train: Antioch');
  await page.selectOption('#station', 'FRMT'); // no Yellow line here
  await expect(page.locator('#home')).toHaveValue('');
  await page.selectOption('#home', 'ORANGE0');
  await page.selectOption('#station', 'EMBR');
  await expect(page.locator('#home')).toHaveValue('YELLOW0');
  await reopen(page);
  await expect(page.locator('#home')).toHaveValue('YELLOW0');
});

test('suggests where to ride back to', async ({ page }) => {
  await open(page);
  await page.selectOption('#station', 'BAYF');
  await page.click('#tabRide');
  await page.selectOption('#home', 'GREEN0');
  await expect(page.locator('#advice h3')).toHaveText('Ride back to San LeandroSafe');
  await expect(page.locator('#advice ol li').first()).toHaveText(/^Take Richmond/);
  await expect(page.locator('#advice')).toContainText('Other trains going the other way');
});

// Minutes go by: the clock and BART's answers move on together.
async function pass(page, feed, minutes) {
  feed.later = minutes;
  await page.clock.setFixedTime(new Date(+day + minutes * 60e3));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(status(page)).toContainText(`live from BART at 10:${String(minutes).padStart(2, '0')} AM`);
}
// Stands in for the browser's own notifications, and keeps what was sent.
const notifications = (page, permission) => page.addInitScript(answer => {
  window.sent = [];
  window.Notification = class { static permission = 'default'; static async requestPermission() { return (window.Notification.permission = answer); } constructor(title, o) { window.sent.push(title + '. ' + o.body); } };
}, permission);
async function openLeave(page) {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await page.click('#tabLeave');
  await page.selectOption('#leaveTo', 'DUBL');
  await page.selectOption('#walk', '8');
}

test('reminds you when to leave for the train you chose', async ({ page, feed }) => {
  await notifications(page, 'granted');
  await openLeave(page);
  // Dublin trains are 1, 19 and 38 minutes away. A later one is only listed at stations before this one so far.
  await expect(page.locator('#leaveTrains')).toContainText('One train leaves before you can get there.');
  await expect(page.locator('#leaveTrains li')).toHaveText([/Leave in 9 min, train in 1[89] min/, /Leave in 28 min, train in 3[78] min/, /Leave in 4\d min/]);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText('Leave in 9 min');
  await expect(page.locator('#leaveTrains li').first().getByRole('button')).toHaveText('Reminder set');
  // It stays when you look at something else, and through a reload.
  await page.click('#clear');
  await reopen(page);
  await expect(page.locator('#reminder')).toContainText('Leave in 9 min');
  await expect(page.locator('#notice')).toBeHidden();
  await pass(page, feed, 10);
  await expect(page.locator('#notice')).toContainText('Leave now for Embarcadero');
  await expect(page.locator('#notice')).toContainText('Your Dublin/Pleasanton train gets there in about 9 min. Your walk is 8 min.');
  await expect(page.locator('#reminder')).toContainText('Leave now');
  await page.click('#noticeClose');
  await page.waitForTimeout(2500); // the panel has been drawn again
  await expect(page.locator('#notice')).toBeHidden();
  await pass(page, feed, 21);
  await expect(page.locator('#reminder')).toBeHidden();
});

test('uses the notifications of the browser when they are allowed', async ({ page, feed }) => {
  await notifications(page, 'granted');
  await openLeave(page);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText('Keep this page open. On a phone');
  await pass(page, feed, 10);
  await expect(page.locator('#notice')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toEqual([expect.stringMatching(/^Leave now for Embarcadero\. Your Dublin/)]);
});

test('still tells you on the page when notifications are refused', async ({ page, feed }) => {
  await notifications(page, 'denied');
  await openLeave(page);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText('Keep this page open and on the screen');
  await pass(page, feed, 10);
  await expect(page.locator('#notice')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
});

test('says when the train you chose is no longer listed', async ({ page, feed }) => {
  await openLeave(page);
  await remind(page).first().click();
  feed.without = 'DUBL';
  await pass(page, feed, 1);
  await pass(page, feed, 3);
  await expect(page.locator('#notice')).toContainText('BART no longer lists the one you chose');
  await page.getByRole('button', { name: 'Clear the reminder' }).click();
  await expect(page.locator('#reminder')).toBeHidden();
});

test('a reminder can be canceled, and a longer walk moves it', async ({ page }) => {
  await openLeave(page);
  await remind(page).first().click();
  await page.selectOption('#walk', '12');
  await expect(page.locator('#reminder')).toContainText('Leave in 5 min');
  await page.getByRole('button', { name: 'Cancel the reminder', exact: true }).click();
  await expect(page.locator('#reminder')).toBeHidden();
  await expect(remind(page).first()).toBeVisible();
  await reopen(page);
  await expect(page.locator('#reminder')).toBeHidden();
  await expect(page.locator('#walk')).toHaveValue('12');
  await expect(page.locator('#leaveTo')).toHaveValue('DUBL');
});

test('shows an example of the message', async ({ page }) => {
  await openLeave(page);
  await page.click('text=See an example');
  await expect(page.locator('#notice')).toContainText('Example');
  await expect(page.locator('#notice')).toContainText('Leave now for Embarcadero');
});

test('fits the screen', async ({ page }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  for (const tab of ['#tabBoard', '#tabRide', '#tabLeave']) {
    await page.click(tab);
    if (tab === '#tabLeave') { await page.selectOption('#leaveTo', 'DUBL'); await remind(page).first().click(); }
    const wide = await page.evaluate(() => [...document.querySelectorAll('#side, #side *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).length);
    expect(wide).toBe(0);
  }
  // At least a third of the screen is left for the map.
  const { width, height } = page.viewportSize(), side = await page.locator('#side').boundingBox();
  expect(side.width * side.height).toBeLessThan((width * height * 2) / 3);
});

test('explains how it works, and goes back to where you were', async ({ page }) => {
  await open(page);
  const help = page.getByRole('dialog', { name: 'How it works' });
  await page.click('#helpLink');
  await expect(help).toBeVisible();
  await help.getByRole('button', { name: 'Close' }).click();
  await expect(help).toBeHidden();
  await page.selectOption('#station', 'EMBR');
  await page.click('#helpOpen');
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(page.locator('#station')).toHaveValue('EMBR'); // Escape closed only the guide
  await page.click('#helpOpen');
  await page.mouse.click(5, 5); // outside it
  await expect(help).toBeHidden();
});

test('the guide fits the screen, and its close button stays in reach', async ({ page }) => {
  await open(page);
  await page.click('#helpOpen');
  const wide = await page.evaluate(() => [...document.querySelectorAll('#help, #help *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).length);
  expect(wide).toBe(0);
  await page.locator('#helpText section').last().scrollIntoViewIfNeeded();
  await expect(page.locator('#helpText section').last()).toBeInViewport();
  await expect(page.locator('#helpClose')).toBeInViewport({ ratio: 1 });
});

test('the guide names buttons as they are on the map', async ({ page }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await expect(board(page).locator('li').first()).toBeVisible();
  await page.click('#tabLeave');
  await page.selectOption('#leaveTo', 'DUBL');
  await expect(remind(page).first()).toBeVisible();
  const { named, missing } = await page.evaluate(() => {
    const buttons = new Set([...document.querySelectorAll('#side button')].map(b => b.textContent.trim()));
    const named = [...document.querySelectorAll('#help .ui')].map(b => b.textContent);
    return { named: named.length, missing: named.filter(n => !buttons.has(n)) };
  });
  expect(named).toBeGreaterThan(0);
  expect(missing).toEqual([]);
});

test('the public page reads the shared feed, never BART', async ({ page, feed }) => {
  const site = 'https://map.example/bart-tracker/';
  await page.route(site + '**', route => route.fulfill({ path: path.join(PUBLIC, new URL(route.request().url()).pathname.slice(14) || 'index.html') }));
  await page.route('https://*.run.app/etd', route => answer(route, feed));
  await page.goto(site);
  await expect(status(page)).toContainText('live from BART');
  expect(new Set(feed.asked).size).toBe(1);
  expect(feed.asked[0]).toMatch(/^https:\/\/bart-feed-.*\.run\.app\/etd$/);
});
