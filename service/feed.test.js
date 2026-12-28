const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

// A stand-in for BART that counts requests.
async function start(t, answer) {
  const bart = { asked: 0, urls: [] };
  const fake = http.createServer((q, r) => { bart.asked++; bart.urls.push(q.url); setTimeout(() => answer(r), 50); });
  await new Promise(ok => fake.listen(0, '127.0.0.1', ok));
  const feed = spawn(process.execPath, [path.join(__dirname, 'index.js')], { env: { PATH: process.env.PATH, PORT: '0', BART_API_KEY: ' TEST-KEY\n', ALLOW_ORIGIN: 'https://map.example', BART_ETD_URL: `http://127.0.0.1:${fake.address().port}/etd?cmd=etd` } });
  t.after(() => { feed.kill(); fake.close(); fake.closeAllConnections(); });
  const port = await new Promise(ok => feed.stdout.on('data', d => { const m = /port (\d+)/.exec(d); if (m) ok(m[1]); }));
  return { bart, get: (p, o) => fetch(`http://127.0.0.1:${port}${p}`, o) };
}

test('many visitors at once lead to one request to BART', async t => {
  const { bart, get } = await start(t, r => r.end('\uFEFF' + JSON.stringify({ root: { station: [{ abbr: 'EMBR' }] } })));
  const all = await Promise.all(Array.from({ length: 200 }, () => get('/etd')));
  const j = await all[199].json();
  assert.ok(all.every(r => r.status === 200));
  assert.equal(j.root.station[0].abbr, 'EMBR');
  assert.ok(j.ageMs >= 0 && j.ageMs < 5000);
  assert.equal(all[0].headers.get('access-control-allow-origin'), 'https://map.example');
  assert.equal((await get('/etd?x=1')).status, 200);
  assert.equal(bart.asked, 1);
  assert.match(bart.urls[0], /cmd=etd&key=TEST-KEY$/);
});

test('an outage at BART does not lead to more requests', async t => {
  const { bart, get } = await start(t, r => { r.statusCode = 500; r.end(); });
  for (let i = 0; i < 5; i++) assert.equal((await get('/etd')).status, 503);
  assert.equal(bart.asked, 1);
});

test('nothing else asks BART', async t => {
  const { bart, get } = await start(t, r => r.end('{}'));
  assert.equal((await get('/')).status, 404);
  assert.equal((await get('/etd', { method: 'POST' })).status, 405);
  assert.equal(bart.asked, 0);
});

const { trainsExpected } = require('./index.js');
const pacific = (date, time, offset = '-08:00') => trainsExpected(Date.parse(`${date}T${time}:00${offset}`));

test('the health check shares the request to BART and sees live departures', async t => {
  const { bart, get } = await start(t, r => r.end(JSON.stringify({ root: { station: [{ abbr: 'EMBR', etd: [{ estimate: [{ minutes: '4' }] }] }] } })));
  const [health] = await Promise.all([get('/health'), get('/etd'), get('/health')]);
  assert.equal(health.status, 200);
  assert.equal(bart.asked, 1);
});

test('the health check fails when BART is down, refuses the key or sends something odd', async t => {
  const cases = [
    [r => { r.statusCode = 500; r.end(); }, /error 500/],
    [r => { r.statusCode = 400; r.end('{"root":{"message":{"error":{"text":"Invalid key","details":"The api key was missing or invalid."}}}}'); }, /refuses the key/],
    [r => r.end('<html>Maintenance</html>'), /can't be read/],
    [r => r.end('{"root":{"message":{"error":{"text":"Something else"}}}}'), /can't be read/],
    [r => r.destroy(), /can't be reached/],
  ];
  for (const [answer, why] of cases) {
    const { get } = await start(t, answer);
    const r = await get('/health');
    assert.equal(r.status, 503);
    assert.match((await r.json()).state, why);
  }
});

test('no trains is a problem only when BART should be running', async t => {
  for (const root of [{ station: [{ abbr: 'EMBR' }] }, { message: '' }]) {
    const { get } = await start(t, r => r.end(JSON.stringify({ root })));
    const r = await get('/health');
    assert.equal(r.status, trainsExpected(Date.now()) ? 503 : 200);
  }
});

test('departures that BART stopped updating are a problem only when BART should be running', async t => {
  const station = [{ abbr: 'MLPT', etd: [{ estimate: [{ minutes: 'Leaving' }] }] }];
  const stamp = ms => { // as BART writes it: 12/28/2026, 02:02:17 AM PST
    const f = o => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', ...o }).format(ms);
    return { date: f({ year: 'numeric', month: '2-digit', day: '2-digit' }), time: f({ hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }) };
  };
  for (const [minutes, stuck] of [[0, false], [5, false], [30, true]]) {
    const { get } = await start(t, r => r.end(JSON.stringify({ root: { ...stamp(Date.now() - minutes * 60e3), station } })));
    const r = await get('/health');
    assert.equal(r.status, stuck && trainsExpected(Date.now()) ? 503 : 200);
    assert.match((await r.json()).state, !stuck ? /coming in/ : trainsExpected(Date.now()) ? /has not updated/ : /closed/);
  }
});

test('BART should be running from early morning to midnight, later on weekends and holidays', () => {
  for (const [date, from, offset] of [
    ['2026-12-28', '05:30'], ['2027-01-02', '06:30'], ['2027-01-03', '08:30'], // Monday, Saturday, Sunday
    ['2027-01-01', '08:30'], ['2027-01-18', '08:30'], ['2027-02-15', '08:30'], ['2026-11-26', '08:30'], ['2026-12-25', '08:30'],
    ['2027-05-31', '08:30', '-07:00'], ['2026-09-07', '08:30', '-07:00'], ['2027-05-24', '05:30', '-07:00'], ['2026-07-06', '05:30', '-07:00'],
  ]) {
    const before = from.replace('30', '29');
    assert.equal(pacific(date, before, offset), false, date + ' ' + before);
    assert.equal(pacific(date, from, offset), true, date + ' ' + from);
    assert.equal(pacific(date, '23:59', offset), true, date + ' 23:59');
    assert.equal(pacific(date, '00:00', offset), false, date + ' 00:00');
  }
});
