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
  // What the feed answers. A test can take a destination out, let minutes pass, give another answer, or turn the feed off.
  feed: async ({}, use) => use({ off: false, without: null, later: 0, drop: null, root: null, asked: [] }),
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
  if (feed.root) return route.fulfill({ json: { ageMs: 0, root: feed.root }, headers: { 'Access-Control-Allow-Origin': '*' } });
  const dropped = (e, m) => feed.drop && e.abbreviation === feed.drop.dest && !(m.minutes > feed.drop.within);
  const station = RECORDED.root.station.map(s => ({ ...s, etd: s.etd.filter(e => e.abbreviation !== feed.without).map(e => (feed.later ? { ...e, estimate: e.estimate.filter(m => !dropped(e, m)).map(m => ({ ...m, minutes: String((+m.minutes || 0) - feed.later) })).filter(m => m.minutes > 0) } : e)) }));
  return route.fulfill({ json: { ageMs: 0, root: { station } }, headers: { 'Access-Control-Allow-Origin': '*' } });
}

const status = page => page.locator('#statusText');
const board = page => page.locator('#board');
const remind = page => page.locator('#leaveTrains').getByRole('button', { name: /^Remind me/ });
async function open(page) { await page.goto('/'); await expect(status(page)).toContainText('live from BART'); }
// Wait until the map has moved and loaded.
// If it never does, the failure says what it was waiting for: Safari's engine once hung here on GitHub.
const finished = page => expect.poll(() => page.evaluate(() => {
  const { map } = BartMap;
  if (map.isMoving()) return 'moving';
  if (map.areTilesLoaded()) return 'finished';
  const parts = performance.getEntriesByType('resource').filter(r => r.name.includes('/data/'));
  return `waiting for ${Object.keys(map.getStyle().sources).filter(s => !map.isSourceLoaded(s))}, page ${document.visibilityState}, ${parts.length} pieces came, the last after ${Math.round(Math.max(0, ...parts.map(r => r.responseEnd)))} of ${Math.round(performance.now())} ms`;
}), { timeout: 20e3 }).toBe('finished');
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

// BART's answer after its last train of the night, as recorded on December 28, 2026. It kept repeating it until morning.
const lastTrain = date => ({
  date: `${date.slice(4, 6)}/${date.slice(6)}/${date.slice(0, 4)}`,
  time: new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(at(date, '02:02:17')),
  station: [{ name: 'Milpitas', abbr: 'MLPT', etd: [{ destination: 'Berryessa', abbreviation: 'BERY', estimate: [{ minutes: 'Leaving', platform: '1', direction: 'South', length: '6', color: 'ORANGE', delay: '857', cancelflag: '0' }] }] }],
});

test('the last train goes off the map when BART only repeats it', async ({ page, feed }) => {
  const night = last(5), time = t => new Date(at(night, t));
  feed.root = lastTrain(night);
  await page.clock.setFixedTime(time('02:02:40'));
  await page.goto('/');
  await page.selectOption('#station', 'MLPT');
  await expect(status(page)).toHaveText('1 train, live from BART at 2:02 AM');
  await expect(board(page).locator('p')).toHaveText('Live departures');
  // Later answers are the same one again, so they don't make the train live again.
  const asked = feed.asked.length;
  await page.clock.setFixedTime(time('02:04:30'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => feed.asked.length).toBeGreaterThan(asked);
  await page.clock.setFixedTime(time('02:06:30'));
  await expect(status(page)).toHaveText(/^No trains are running\. The first leaves at \d+:\d\d AM$/);
  await expect(board(page).locator('li')).toHaveCount(0);
});

test('the last train is not shown to someone who opens the map after it has gone', async ({ page, feed }) => {
  const night = last(5);
  feed.root = lastTrain(night);
  await page.clock.setFixedTime(new Date(at(night, '02:30:00')));
  await page.goto('/');
  await expect(status(page)).toHaveText(/^No trains are running\. The first leaves at \d+:\d\d AM$/);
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

test("doesn't say to stay when the train that's here now would work", async ({ page }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await page.click('#tabRide');
  await page.selectOption('#home', 'YELLOW0');
  await expect(page.locator('#advice .stay')).toHaveText("You can only ride back on a train that's here now. If you can't board it right away, stay here.");
  await expect(page.locator('#advice .other').first()).toContainText('here now');
  await expect(page.locator('#advice .other').first().getByRole('button', { name: /^Remind me/ })).toBeVisible();
});

test('says at the station that live times are gone, in view on a phone too', async ({ page, feed }) => {
  await open(page);
  await page.selectOption('#station', 'EMBR');
  await expect(page.locator('#stale')).toBeHidden();
  feed.off = true;
  await page.clock.setFixedTime(new Date(+day + 4 * 60e3));
  await expect(page.locator('#stale')).toHaveText("BART's live times aren't coming in. These are from the timetable, so delays don't show.");
  await expect(page.locator('#stale')).toBeInViewport({ ratio: 1 });
  feed.off = false;
  await pass(page, feed, 5);
  await expect(page.locator('#stale')).toBeHidden();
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
  await expect(page.locator('#leaveTrains')).toContainText(/^Dublin\/PleasantonTrain (now|in 1 min), 8 min walkYou'd miss it/);
  await expect(page.locator('#leaveTrains .next')).toContainText(/Next train you can catchLeave in 9 minDublin\/Pleasanton reaches Embarcadero in 1[89] min/);
  await expect(page.locator('#leaveTrains .missed button')).toHaveCount(0);
  await expect(page.locator('#leaveTrains ol:not(.missed) li')).toHaveText([/Leave in 28 min, train in 3[78] min/, /Leave in 4\d min/]);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText('Leave in 9 min');
  await expect(page.locator('#leaveTrains li').getByRole('button').first()).toHaveText('Reminder set');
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
  // One more for someone who hasn't left, and no third.
  await pass(page, feed, 12);
  await expect(page.locator('#notice')).toContainText("Haven't left yet?The next train gets to Embarcadero at about 10:3");
  await expect(page.locator('#reminder')).toContainText(/Your train comes in [67] min/);
  await page.click('#noticeClose');
  await pass(page, feed, 14);
  await expect(page.locator('#reminder')).toContainText(/Your train comes in [45] min/);
  await expect(page.locator('#notice')).toBeHidden();
  // The train has left the station, so the reminder is gone. It doesn't move to a later train.
  await pass(page, feed, 20);
  await expect(page.locator('#reminder')).toBeHidden();
});

test("there is no second message for someone who says they've left", async ({ page, feed }) => {
  await openLeave(page);
  await remind(page).first().click();
  await pass(page, feed, 10);
  await expect(page.locator('#notice')).toBeVisible();
  await page.getByRole('button', { name: /^I've left/ }).click();
  await expect(page.locator('#notice')).toBeHidden();
  await pass(page, feed, 13);
  await expect(page.locator('#reminder')).toContainText('Your train comes in');
  await expect(page.locator('#notice')).toBeHidden();
});

// A browser that takes messages from the feed. What the page asks the feed goes into `asked`.
async function pushable(page, asked) {
  await notifications(page, 'granted');
  await page.addInitScript(() => {
    window.PushManager ||= class {};
    const manager = { getSubscription: async () => null, subscribe: async o => ({ toJSON: () => ({ endpoint: 'https://push.example/me', keys: { bytes: o.applicationServerKey.length } }) }) };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => {}, ready: Promise.resolve({ pushManager: manager }) } });
  });
  await page.route('**/api/push-key', route => route.fulfill({ json: { key: Buffer.alloc(65, 4).toString('base64url') } }));
  await page.route('**/api/reminders**', route => { const q = route.request(); asked.push([q.method(), new URL(q.url()).pathname, q.postDataJSON()]); return route.fulfill({ json: { id: 'abc' + asked.length } }); });
}

test('asks the feed to send the message when the map is closed, and takes it back', async ({ page, feed }) => {
  const asked = [];
  await pushable(page, asked);
  await openLeave(page);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText("You'll get a notification, even with the map closed.");
  expect(asked[0].slice(0, 2)).toEqual(['POST', '/api/reminders']);
  expect(asked[0][2]).toMatchObject({ sub: { endpoint: 'https://push.example/me', keys: { bytes: 65 } }, station: 'EMBR', to: 'DUBL', walk: 8, next: true });
  // A longer walk replaces it.
  await page.selectOption('#walk', '12');
  await expect.poll(() => asked.map(a => a[0])).toEqual(['POST', 'DELETE', 'POST']);
  expect(asked[1][1]).toBe('/api/reminders/abc1');
  expect(asked[2][2].walk).toBe(12);
  // It is still known after a reload, so that it can be canceled.
  await reopen(page);
  await expect(page.locator('#reminder')).toContainText('even with the map closed');
  await page.getByRole('button', { name: 'Cancel the reminder', exact: true }).click();
  await expect.poll(() => asked.map(a => a[1]).slice(3)).toEqual(['/api/reminders/abc3']);
  expect(feed.asked.length).toBeGreaterThan(0);
});

test('shows a message that the feed sends, without the page', async ({ playwright, baseURL }, info) => {
  test.skip(info.project.name !== 'computer', 'once is enough, and only Chromium lets a test deliver a message');
  const browser = await playwright.chromium.launch({ channel: 'chromium' }); // the usual one for tests has no notifications
  try {
    const context = await browser.newContext(), page = await context.newPage();
    await context.grantPermissions(['notifications'], { origin: baseURL });
    await page.route('**/api/etd', route => route.fulfill({ json: { ageMs: 0, root: RECORDED.root } }));
    await page.route(url => url.origin !== baseURL && /^http/.test(url.protocol), route => route.abort());
    await page.goto(baseURL);
    const cdp = await context.newCDPSession(page), found = new Promise(ok => cdp.on('ServiceWorker.workerRegistrationUpdated', e => e.registrations[0] && ok(e.registrations[0].registrationId)));
    await cdp.send('ServiceWorker.enable');
    await page.evaluate(async () => { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; });
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: baseURL, registrationId: await found, data: JSON.stringify({ title: 'Leave now for Embarcadero', body: 'Your walk is 8 min.' }) });
    // Asking for the list while Chromium is still putting the notification up makes it drop it, about 1 time in 14.
    await page.waitForTimeout(1000);
    await expect.poll(() => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => n.title + '. ' + n.body))).toEqual(['Leave now for Embarcadero. Your walk is 8 min.']);
  } finally { await browser.close(); }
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
  await remind(page).nth(1).click(); // a later train, chosen by hand
  await expect(page.locator('#reminder')).toContainText('Leave in 28 min');
  feed.without = 'DUBL';
  await pass(page, feed, 1);
  await pass(page, feed, 3);
  await expect(page.locator('#notice')).toContainText('BART no longer lists your train at Embarcadero');
  await page.getByRole('button', { name: 'Clear the reminder' }).click();
  await expect(page.locator('#reminder')).toBeHidden();
});

test('uses the last known time, and says so, when BART only repeats an old answer', async ({ page, feed }) => {
  const date = last(5);
  feed.root = { ...RECORDED.root, ...lastTrain(date), station: RECORDED.root.station, time: lastTrain(date).time.replace('02:02:17', '10:00:00') };
  await openLeave(page);
  await remind(page).first().click();
  // Ten minutes later the feed still answers, but with the same departures as before.
  const asked = feed.asked.length;
  await page.clock.setFixedTime(new Date(+day + 10 * 60e3));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => feed.asked.length).toBeGreaterThan(asked);
  await expect(page.locator('#notice')).toContainText('Leave now for Embarcadero');
  await expect(page.locator('#notice')).toContainText("gets there in about 9 min. Your walk is 8 min. BART's live times are unavailable");
  await expect(page.locator('#leaveTrains')).toContainText("isn't available right now");
});

test('a reminder for the next train moves to the one after it when that is canceled', async ({ page, feed }) => {
  await openLeave(page);
  await remind(page).first().click();
  feed.drop = { dest: 'DUBL', within: 25 };
  await pass(page, feed, 1);
  await pass(page, feed, 3);
  await expect(page.locator('#reminder')).toContainText('Leave in 25 min');
  await expect(page.locator('#reminder')).toContainText('The one before may be canceled');
  await expect(page.locator('#notice')).toBeHidden();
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

// From Powell, riding back on the SFO/Millbrae train in 3 minutes. It gets to 16th St Mission in 7, and the Dublin train in 12.
async function rideBack(page) {
  await open(page);
  await page.selectOption('#station', 'POWL');
  await page.click('#tabRide');
  await page.selectOption('#home', 'BLUE0');
  await expect(page.locator('#advice h3')).toHaveText('Ride back to 16th St MissionSafe');
}
const rideReminder = page => page.locator('#rideReminder');

test('Ride back reminds you to get off one stop before, and stays until your train home has left', async ({ page, feed }) => {
  await notifications(page, 'granted');
  await rideBack(page);
  await page.locator('#advice .main').click();
  await expect(rideReminder(page)).toBeInViewport({ ratio: 1 });
  await expect(rideReminder(page).locator('h3')).toHaveText('Get off at 16th St MissionCancel');
  await expect(rideReminder(page)).toContainText(/SFO\/Millbrae leaves Powell in [23] min, gets there in [67] min/);
  await expect(rideReminder(page)).toContainText('Dublin/Pleasanton comes about 5 min after you');
  await expect(rideReminder(page)).toContainText('You get a message one stop before. Keep this page open.');
  await expect(page.locator('#advice .main')).toHaveText('Reminder set');
  await pass(page, feed, 2);
  await expect(page.locator('#notice')).toBeHidden();
  await pass(page, feed, 4);
  await expect(page.locator('#notice')).toContainText('Get off at 16th St Mission');
  await expect(page.locator('#notice')).toContainText("It's the stop after Civic Center. Your Dublin/Pleasanton train gets there about 5 min after you.");
  expect(await page.evaluate(() => window.sent)).toHaveLength(1);
  await reopen(page); // it is still there, and says nothing twice
  await expect(rideReminder(page)).toContainText('Get off at 16th St Mission');
  await expect(page.locator('#notice')).toBeHidden();
  await pass(page, feed, 8);
  await expect(rideReminder(page).locator('h3')).toHaveText(/^Board your train in [34] minDone$/);
  await expect(page.locator('#notice')).toBeHidden(); // no second one
  await pass(page, feed, 13);
  await expect(rideReminder(page)).toBeHidden();
});

test('a Ride back reminder can be canceled, from the box and from the button that set it', async ({ page }) => {
  await rideBack(page);
  const button = page.locator('#advice .main');
  await button.click();
  await page.getByRole('button', { name: 'Cancel the reminder to get off' }).first().click();
  await expect(rideReminder(page)).toBeHidden();
  await button.click();
  await expect(rideReminder(page)).toBeVisible();
  await button.click();
  await expect(rideReminder(page)).toBeHidden();
  await expect(button).toHaveText('Remind me');
  // Another train back has a reminder of its own, in place of the first.
  await button.click();
  await page.locator('#advice .other button').first().click();
  await expect(page.locator('#advice [aria-pressed=true]')).toHaveCount(1);
  await expect(button).toHaveText('Remind me');
});

test('says so when the plan for riding back changes', async ({ page, feed }) => {
  await rideBack(page);
  await page.locator('#advice .main').click();
  // The Dublin trains now come 4 minutes sooner, and still do a minute later.
  for (const t of [1, 2]) {
    feed.root = { station: RECORDED.root.station.map(s => ({ ...s, etd: s.etd.map(e => ({ ...e, estimate: e.estimate.map(m => ({ ...m, minutes: String((+m.minutes || 0) - t - (e.abbreviation === 'DUBL' ? 4 : 0)) })).filter(m => m.minutes > 0) })) })) };
    await pass(page, feed, t);
  }
  await expect(page.locator('#notice')).toContainText('Change of plan: get off at Civic Center');
  await expect(page.locator('#notice')).toContainText('16th St Mission is too tight now.');
  await expect(rideReminder(page)).toContainText('Get off at Civic Center');
  await expect(rideReminder(page)).toContainText('16th St Mission became too tight.');
});

test('asks the feed to send the message for riding back, and keeps the two reminders apart', async ({ page }) => {
  const asked = [];
  await pushable(page, asked);
  await openLeave(page);
  await remind(page).first().click();
  await expect(page.locator('#reminder')).toContainText('even with the map closed');
  await page.selectOption('#station', 'POWL');
  await page.click('#tabRide');
  await page.selectOption('#home', 'BLUE0');
  await page.locator('#advice .main').click();
  await expect(rideReminder(page)).toContainText("You'll get a notification, even with the map closed.");
  expect(asked.map(a => a[0])).toEqual(['POST', 'POST']);
  expect(asked[1][2]).toMatchObject({ sub: { endpoint: 'https://push.example/me' }, kind: 'ride', station: 'POWL', off: '16TH', back: { color: 'RED', end: 1 }, train: { key: 'BLUE-DUBL' } });
  await page.locator('#advice .main').click();
  await expect.poll(() => asked.slice(2).map(a => a.slice(0, 2))).toEqual([['DELETE', '/api/reminders/abc2']]);
  await expect(page.locator('#reminder')).toBeVisible();
});

test('shows the last train that is out of reach, and only that one', async ({ page }) => {
  await openLeave(page);
  await page.selectOption('#walk', '25');
  await expect(page.locator('#leaveTrains .missed li')).toHaveText([/Train in 1[89] min, 25 min walkYou'd miss it$/]);
  await expect(page.locator('#leaveTrains .next')).toContainText('Leave in 11 min');
});

test('brings the reminder into view when it is set', async ({ page }) => {
  await openLeave(page);
  // On a phone the button is further down in the card than the box that says what happens next.
  await remind(page).last().scrollIntoViewIfNeeded();
  await remind(page).last().click();
  await expect(page.locator('#reminder')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#reminder .keep')).toBeInViewport({ ratio: 1 });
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
    if (tab === '#tabRide') { await page.selectOption('#station', 'POWL'); await page.selectOption('#home', 'BLUE0'); await page.locator('#advice .main').click(); }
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

// Move the map in small steps and count how often each name changes its place beside its station.
const nameMoves = (page, how) => page.evaluate(how => {
  const { map } = BartMap, middle = map.getCenter(), draw = CanvasRenderingContext2D.prototype.fillText;
  let seen = {};
  CanvasRenderingContext2D.prototype.fillText = function (t, x, y) { if (y > 0 && y < innerHeight && x < innerWidth && x + this.measureText(t).width > 0) seen[t] = [x, y]; return draw.apply(this, arguments); };
  const step = (center, zoom) => { map.jumpTo({ center, zoom }); seen = {}; BartMap.begin(); return { seen, zoom, q: map.project(middle) }; };
  const moves = {}, start = how === 'zoom' ? 9 : 9.4;
  step(middle, start);
  let was = step([middle.lng + 1e-6, middle.lat], start);
  for (let i = 1; i <= 200; i++) {
    const far = i <= 100 ? i : 200 - i; // out and back
    const now = how === 'zoom' ? step(middle, start + far / 100) : step([middle.lng + far * 0.001, middle.lat + far * 0.0004], start);
    const k = 2 ** (now.zoom - was.zoom);
    for (const t in now.seen) {
      if (!was.seen[t]) continue;
      const [x, y] = now.seen[t], [a, b] = was.seen[t];
      if (Math.hypot(x - now.q.x - (a - was.q.x) * k, y - now.q.y - (b - was.q.y) * k) > 8) moves[t] = (moves[t] || 0) + 1;
    }
    was = now;
  }
  CanvasRenderingContext2D.prototype.fillText = draw;
  return { names: Object.keys(was.seen).length, most: Math.max(0, ...Object.values(moves)), all: Object.values(moves).reduce((a, b) => a + b, 0) };
}, how);

test('station names keep their places while the map moves', async ({ page }) => {
  await open(page);
  await finished(page);
  await page.evaluate(() => document.fonts.ready);
  const drag = await nameMoves(page, 'drag');
  expect(drag.names).toBeGreaterThan(10);
  // A name may step aside at the edge of the screen and come back. Flipping from side to side is far more than this.
  expect(drag.most, 'moves of one name in a drag').toBeLessThanOrEqual(3);
  // Zooming changes how much room there is, so some names have to move, but not at every step.
  const zoomed = await nameMoves(page, 'zoom');
  expect(zoomed.most, 'moves of one name in a zoom').toBeLessThanOrEqual(10);
});

// MapLibre asks for each part of the map only once, so losing the signal for a moment left holes until a reload.
const drawnRoads = page => page.evaluate(() => (BartMap.map.isStyleLoaded() || BartMap.map.getLayer('major') ? BartMap.map.queryRenderedFeatures({ layers: ['major', 'minor', 'hwy'] }).length : 0));
for (const [how, lose] of [['fail', route => route.abort()], ['get nowhere', () => {}]]) test(`streets and hills come after all when their first requests ${how}`, async ({ page }) => {
  let lost = true, tried = { streets: 0, hills: 0 };
  await page.route(url => url.pathname.startsWith('/data/') && !url.pathname.endsWith('.js'), route => {
    if (!lost) return route.continue();
    tried[route.request().url().includes('/dem/') ? 'hills' : 'streets']++;
    return lose(route);
  });
  await open(page);
  await expect.poll(() => tried.streets && tried.hills).toBeGreaterThan(0);
  expect(await drawnRoads(page)).toBe(0);
  lost = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => drawnRoads(page), { timeout: 20e3 }).toBeGreaterThan(20);
  await finished(page);
});

// Drag the map. Each time the streets are drawn, measure how far the last drawn lines are from where they belong.
// With one pixel for each one here: drawing a phone's 7 without a graphics chip took up to 43 of the 45 seconds on GitHub.
test.describe(() => {
test.use({ deviceScaleFactor: 1 });
test('the lines move together with the streets', async ({ page }) => {
  await open(page);
  await finished(page);
  await page.evaluate(() => {
    const { map } = BartMap, start = CanvasRenderingContext2D.prototype.moveTo, clear = CanvasRenderingContext2D.prototype.clearRect;
    let first = null, next = false, home = null; // where the first line starts, on the screen and on the map
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (!this.canvas.isConnected) next = true; return clear.apply(this, a); };
    CanvasRenderingContext2D.prototype.moveTo = function (x, y) { if (next && !this.canvas.isConnected) { first = [x, y]; next = false; } return start.call(this, x, y); };
    window.gaps = [];
    let was = '';
    map.on('render', () => {
      const now = map.getCenter() + ' ' + map.getZoom(), moved = now !== was;
      was = now;
      if (!first) return;
      if (!home) { home = map.unproject(first); return; }
      const q = map.project(home);
      if (moved) gaps.push(Math.hypot(q.x - first[0], q.y - first[1]));
    });
    map.jumpTo({ center: map.getCenter().toArray().map(v => v + 1e-7) });
  });
  await page.waitForTimeout(500);
  const { width } = page.viewportSize(), x = width * 0.7, y = 200;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 25; i++) { await page.mouse.move(x - i * 6, y + i * 3); await page.waitForTimeout(20); }
  await page.mouse.up();
  await finished(page);
  const dragged = await page.evaluate(() => gaps.splice(0));
  expect(dragged.length, 'steps in the drag').toBeGreaterThan(5);
  expect(Math.max(...dragged), 'pixels behind in a drag').toBeLessThan(0.5);
});
});

// A finger on the panel once moved or enlarged the whole page, map and all.
const allowed = page => page.locator('#side').evaluate(e => getComputedStyle(e).touchAction);
test('a swipe on the panel scrolls it, or does nothing', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'needs a touch screen');
  await open(page);
  await expect.poll(() => allowed(page)).toBe('none'); // it all fits
  await page.selectOption('#station', 'EMBR');
  await expect.poll(() => allowed(page)).toBe('pan-y');
  await page.click('#foldStop');
  await expect.poll(() => allowed(page)).toBe('none');
});

test('fingers never move or enlarge the page itself', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'only Chromium can be given real finger gestures');
  await open(page);
  const phone = await page.context().newCDPSession(page);
  // Real finger positions: Chromium's ready-made pinch counts as a trackpad's, which these rules don't cover.
  const move = async (selector, fingers) => {
    const b = await page.locator(selector).boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
    const send = (type, points) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
    await send('touchStart', fingers(x, y, 0));
    for (let i = 1; i <= 14; i++) { await send('touchMove', fingers(x, y, i)); await page.waitForTimeout(16); }
    await send('touchEnd', []);
    await page.waitForTimeout(200);
    const seen = await page.evaluate(() => [visualViewport.scale, visualViewport.offsetLeft, visualViewport.offsetTop, scrollY]);
    expect(seen, 'the page after fingers on ' + selector).toEqual([1, 0, 0, 0]);
  };
  const pinch = selector => move(selector, (x, y, i) => [{ x: x - 12 - i * 5, y }, { x: x + 12 + i * 5, y }]);
  const swipe = selector => move(selector, (x, y, i) => [{ x, y: y - i * 8 }]);
  const scrolled = selector => page.locator(selector).evaluate(e => e.scrollTop);
  for (const part of ['#side', '#zoom', '#credit']) await pinch(part);
  await page.selectOption('#station', 'EMBR');
  await expect.poll(() => allowed(page)).toBe('pan-y');
  await pinch('#side');
  await swipe('#side');
  expect(await scrolled('#side')).toBeGreaterThan(20); // the panel itself still scrolls
  await pinch('#pull');
  await swipe('#pull');
  await expect(page.locator('#side')).toHaveClass(/tall/); // a finger pulls the panel up
  await page.click('#pull'); // down again, off the ? button
  await page.click('#helpOpen');
  for (const part of ['#helpText', '#help > header']) await pinch(part);
  await swipe('#helpText');
  expect(await scrolled('#helpText')).toBeGreaterThan(20);
});

// The bar once went away whenever everything fitted, as with the list of trains folded, and could only make the panel larger.
test('the bar moves the panel up and down on a phone, a step at a time, whatever is folded', async ({ page, isMobile }) => {
  await open(page);
  const pull = page.locator('#pull'), side = page.locator('#side'), lines = page.locator('#lines'), picker = page.locator('#station');
  if (!isMobile) return expect(pull).toBeHidden();
  const still = () => side.evaluate(e => Promise.allSettled(e.getAnimations().map(a => a.finished)));
  const height = async () => { await still(); return (await side.boundingBox()).height / page.viewportSize().height; };
  const drag = async by => {
    await still();
    const b = await pull.boundingBox(), x = b.x + b.width / 2, y = b.y + 12;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + by / 2); await page.mouse.move(x, y + by); await page.mouse.up();
  };
  // No station yet and the list of trains folded: everything fits, and the bar still works both ways.
  await expect(lines).toBeHidden();
  await drag(120);
  await expect(picker).toBeHidden();
  await expect.poll(height).toBeLessThan(0.2);
  await drag(120); // as small as it gets
  await expect(pull).toBeVisible();
  await drag(-120);
  await expect(picker).toBeVisible();
  await expect(lines).toBeHidden();
  await drag(-120);
  await expect(lines).toBeVisible();
  await expect.poll(height).toBeGreaterThan(0.6);
  // Folding the list makes the panel small again at once, also for a station chosen in the same moment.
  await page.evaluate(() => {
    document.querySelector('#fold').click();
    const s = document.querySelector('#station'); s.value = 'EMBR'; s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // With a station: half, tall and back, then folded.
  await expect.poll(height).toBeLessThan(0.47);
  await drag(-150);
  await expect.poll(height).toBeGreaterThan(0.7);
  await expect(lines).toBeHidden();
  await drag(150);
  await expect.poll(height).toBeLessThan(0.47);
  await expect(picker).toBeVisible();
  await drag(150);
  await expect(picker).toBeHidden();
  // By taps: open the station, make it tall, and small again.
  await pull.click();
  await expect(picker).toBeVisible();
  await expect.poll(height).toBeLessThan(0.47);
  await pull.click();
  await expect.poll(height).toBeGreaterThan(0.7);
  await expect(pull).toHaveAttribute('aria-label', 'Show less of the panel');
  await pull.click();
  await expect.poll(height).toBeLessThan(0.47);
  // A tap on the map lowers a tall panel.
  await pull.click();
  await expect.poll(height).toBeGreaterThan(0.7);
  await finished(page);
  await page.touchscreen.tap(20, 60);
  await expect.poll(height).toBeLessThan(0.47);
});

test('the credits fold into a button on a phone, and open again', async ({ page, isMobile }) => {
  await open(page);
  const text = page.locator('#creditText');
  await expect(text).toBeVisible();
  if (!isMobile) return expect(page.locator('#creditOpen')).toBeHidden();
  await expect(text).toBeHidden();
  await page.click('#creditOpen');
  await expect(text).toContainText('OpenStreetMap');
  await page.touchscreen.tap(200, 200);
  await expect(text).toBeHidden();
});

test('the train card is only redrawn when it changes', async ({ page }) => {
  await page.addInitScript(() => { let map; Object.defineProperty(window, 'BartMap', { get: () => map, set(m) { const draw = m.drawTrains; m.drawTrains = (list, ...more) => { window.onMap = list; draw(list, ...more); }; map = m; } }); });
  await open(page);
  await finished(page);
  await page.waitForFunction(() => window.onMap?.some(t => t.color === 'YELLOW')); // zoomed out, trains are drawn a few times a second
  const [x, y] = await page.evaluate(() => { const t = onMap.find(t => t.color === 'YELLOW' && t.x > 60 && t.x < innerWidth - 70 && t.y > 80 && document.elementFromPoint(t.x, t.y).tagName === 'CANVAS' && !onMap.some(o => o !== t && Math.hypot(o.x - t.x, o.y - t.y) < 12)); return [t.x, t.y]; });
  await page.mouse.click(x, y);
  await expect(page.locator('#train')).toBeVisible();
  await expect(page.locator('#trainSaid')).toHaveText(/^To .+, Yellow line, \d+ cars, /);
  const same = await page.evaluate(async () => { const first = document.querySelector('#train header'); await new Promise(r => setTimeout(r, 4500)); return first === document.querySelector('#train header'); });
  expect(same).toBe(true);
});

test('there is no less of the map to see with the panel folded', async ({ page }) => {
  await open(page);
  await page.click('#fit'); await finished(page);
  const before = await zoom(page);
  await page.click('#foldStop');
  await page.click('#fit'); await finished(page);
  expect(await zoom(page)).toBeGreaterThanOrEqual(before - 0.001);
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

test('draws only as often as something moves', async ({ page }) => {
  await page.addInitScript(() => {
    window.drawn = 0;
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (this.canvas.id === 'live') window.drawn++; return draw.apply(this, a); };
  });
  await open(page);
  await finished(page);
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => window.drawn);
  await page.waitForTimeout(2000);
  const still = await page.evaluate(() => window.drawn) - before;
  expect(still).toBeGreaterThan(2); // trains go on moving
  expect(still).toBeLessThan(20); // and not 60 times a second
  // Up close trains cross the screen quickly, so there it draws much more often.
  expect(await page.evaluate(() => { BartMap.map.jumpTo({ zoom: 16 }); return new Promise(ok => setTimeout(() => ok(BartMap.pause()), 300)); })).toBeLessThan(20);
});
