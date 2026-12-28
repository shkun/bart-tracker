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
