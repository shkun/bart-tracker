// The messages of both reminders, with stand-ins for BART, Google Cloud Tasks and a phone's push service.
const test = require('node:test');
const assert = require('node:assert');
const c = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Push = require('./push.js');
const SITE = 'https://map.example', MIN = 60e3;

test('encrypts as in the example of RFC 8291', () => {
  const raw = s => Buffer.from(s, 'base64url');
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  assert.equal(Push.encrypt('When I grow up, I want to be a watermelon', keys, raw('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), raw('DGv6ra1nlYgDCS1FRnbzlw')).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('sends only to the push services of browsers', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) assert.ok(Push.allowed(ok), ok);
  for (const no of ['http://fcm.googleapis.com/x', 'https://example.com/fcm.googleapis.com', 'https://fcm.googleapis.com.example.com/x', 'https://evilpush.apple.com.example/x', 'https://notpush.apple.com/x', 'https://a@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'http://169.254.169.254/x', 'x']) assert.ok(!Push.allowed(no), no);
});

// A phone: takes messages at an address, checks who sent them and reads them.
function phone(publicKey) {
  const me = c.createECDH('prime256v1'), auth = c.randomBytes(16), got = [];
  me.generateKeys();
  const kdf = (s, salt, info, n) => Buffer.from(c.hkdfSync('sha256', s, salt, info, n));
  function read(body) {
    const salt = body.subarray(0, 16), theirs = body.subarray(21, 21 + body[20]), rest = body.subarray(21 + body[20]);
    const s = kdf(me.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), me.getPublicKey(), theirs]), 32);
    const d = c.createDecipheriv('aes-128-gcm', kdf(s, salt, 'Content-Encoding: aes128gcm\0', 16), kdf(s, salt, 'Content-Encoding: nonce\0', 12));
    d.setAuthTag(rest.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(rest.subarray(0, -16)), d.final()]).toString().slice(0, -1));
  }
  function take(headers, body, origin) {
    const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(headers.authorization), [head, claims, sig] = jwt.split('.');
    assert.equal(k, publicKey());
    const p = Buffer.from(k, 'base64url'), key = c.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') } });
    assert.ok(c.verify('sha256', Buffer.from(head + '.' + claims), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
    const said = JSON.parse(Buffer.from(claims, 'base64url'));
    assert.equal(said.aud, origin);
    assert.match(said.sub, /^https:/);
    assert.ok(+headers.ttl >= 60);
    got.push(read(body));
  }
  return { got, take, sub: address => ({ endpoint: address, keys: { p256dh: me.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } }) };
}

const listen = async (t, fn) => {
  const s = http.createServer((q, r) => { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => fn(q, r, Buffer.concat(parts))); });
  await new Promise(ok => s.listen(0, '127.0.0.1', ok));
  t.after(() => { s.close(); s.closeAllConnections(); });
  return `http://127.0.0.1:${s.address().port}`;
};

// The whole feed, as it runs on Google Cloud. BART lists Dublin trains at Embarcadero at these minutes.
async function start(t, minutes, pushKey = Push.newKey()) {
  const bart = { asked: 0, minutes, off: false }, queue = new Map(), w = { bart, queue, status: 201, key: pushKey };
  let key = '';
  w.phone = phone(() => key);
  const bartAt = await listen(t, (q, r) => {
    bart.asked++;
    if (bart.off) { r.statusCode = 500; return r.end(); }
    const etd = (abbreviation, minutes) => ({ destination: { DUBL: 'Dublin/Pleasanton', DALY: 'Daly City' }[abbreviation], abbreviation, estimate: minutes.map(m => ({ minutes: String(m), color: 'BLUE', length: '6', delay: '0', platform: '2' })) });
    const stations = bart.stations || { EMBR: { DUBL: bart.minutes } };
    r.end(JSON.stringify({ root: { station: Object.entries(stations).map(([abbr, to]) => ({ abbr, etd: Object.entries(to).map(([d, m]) => etd(d, m)) })) } }));
  });
  const phoneAt = await listen(t, (q, r, body) => { if (w.status < 300) w.phone.take(q.headers, body, phoneAt); r.statusCode = w.status; r.end(); });
  const google = await listen(t, (q, r, body) => {
    if (q.url === '/token') return r.end('{"access_token":"T","expires_in":3600}');
    assert.equal(q.headers.authorization, 'Bearer T');
    const url = q.url.slice(4).split('?')[0];
    if (q.method === 'POST') { const { task } = JSON.parse(body); assert.equal(url, 'queue/tasks'); if (queue.has(task.name)) r.statusCode = 409; else queue.set(task.name, task); return r.end('{}'); }
    if (q.method === 'DELETE') { queue.delete(url); return r.end('{}'); }
    if (w.broken) { r.statusCode = 403; return r.end('{"error":"no access to projects/secret-name"}'); }
    r.end(JSON.stringify(url === 'queue' ? { state: w.paused ? 'PAUSED' : 'RUNNING' } : { tasks: [...queue.values()].map(({ name, scheduleTime }) => ({ name, scheduleTime })) }));
  });
  const feed = spawn(process.execPath, [path.join(__dirname, 'index.js')], { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, PORT: '0', BART_API_KEY: 'K', ALLOW_ORIGIN: SITE, BART_ETD_URL: bartAt + '/?cmd=etd', PUSH_KEY: w.key, TASKS_QUEUE: 'queue', TASKS_API: google + '/v2/', TOKEN_URL: google + '/token', SELF: 'https://feed.example', PUSH_ALSO: phoneAt, VERSION: 'abc123' } });
  t.after(() => feed.kill());
  const port = await new Promise(ok => feed.stdout.on('data', d => { const m = /port (\d+)/.exec(d); if (m) ok(m[1]); }));
  w.ask = (p, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...o, headers: { Origin: SITE, ...o.headers } });
  key = (await (await w.ask('/push-key')).json()).key;
  // A reminder for the train `due` minutes away, with this walk.
  w.reminder = (due, walk, more) => { const hi = Date.now() + due * MIN; return { sub: w.phone.sub(phoneAt + '/me'), station: 'EMBR', to: 'DUBL', walk, next: true, key: 'BLUE-DUBL', color: 'BLUE', end: 0, dest: 'DUBL', lo: hi - MIN, hi, mid: hi - MIN / 2, ...more }; };
  w.other = i => ({ sub: w.phone.sub(phoneAt + '/phone' + i) }); // another phone
  w.add = (x, from) => w.ask('/reminders', { method: 'POST', body: JSON.stringify(x), headers: from ? { 'X-Forwarded-For': from } : {} });
  // Google runs the one waiting task, whatever its time.
  w.run = async () => { const [[name, task]] = queue; queue.delete(name); assert.equal(task.httpRequest.url, 'https://feed.example/remind'); const r = await w.ask('/remind', { method: 'POST', body: Buffer.from(task.httpRequest.body, 'base64') }); return { status: r.status, ...(await r.json()) }; };
  w.inMin = () => (Date.parse([...queue.values()][0].scheduleTime) - Date.now()) / MIN;
  return w;
}

test('waits halfway to the time to leave, without asking BART yet', async t => {
  const w = await start(t, [10, 30]);
  assert.equal((await w.add(w.reminder(10, 1))).status, 201);
  assert.ok(Math.abs(w.inMin() - 3.5) < 0.1, String(w.inMin())); // leave in 9 - 1 - 1 = 7: at half of that
  assert.equal(w.bart.asked, 0);
});

test('sends when it is time, encrypted for the phone', async t => {
  const w = await start(t, [10, 30]);
  await w.add(w.reminder(10, 8)); // here in 9 to 10 minutes, with an 8 minute walk: leave now
  assert.equal((await w.run()).done, 'leave');
  assert.equal(w.phone.got.length, 1);
  assert.match(w.phone.got[0].title, /^Leave now for Embarcadero/);
  assert.match(w.phone.got[0].body, /^Your Dublin.* train gets there in about (9|10) min\. Your walk is 8 min\.$/);
  // One more, for someone who hasn't left: once this train can't be caught any more.
  assert.equal(w.queue.size, 1);
  assert.ok(w.inMin() > 0.9 && w.inMin() < 2.1, String(w.inMin()));
  assert.equal(w.bart.asked, 1);
});

test('the second message names the next train, and is the last', async t => {
  const w = await start(t, [10, 30]), now = Date.now();
  await w.add(w.reminder(10, 8));
  await w.run();
  // Three minutes later, as far as the reminder knows: the task is signed, so change it the way the feed would.
  const [[name, task]] = w.queue, { text } = JSON.parse(Buffer.from(task.httpRequest.body, 'base64')), job = JSON.parse(text);
  assert.equal(job.r.told, 'leave');
  job.r.toldAt = now - 3 * MIN; job.r.walk = 10;
  const changed = JSON.stringify(job);
  w.queue.set(name, { ...task, httpRequest: { ...task.httpRequest, body: Buffer.from(JSON.stringify({ text: changed, sig: Push.create(w.key, SITE).sign(changed) })).toString('base64') } });
  assert.equal((await w.run()).done, 'again');
  assert.equal(w.phone.got.length, 2);
  assert.equal(w.phone.got[1].title, "Haven't left yet?");
  assert.match(w.phone.got[1].body, /^The next train gets to Embarcadero/);
  assert.equal(w.queue.size, 0);
});

test('looks again soon when BART leaves the train out, and says nothing yet', async t => {
  const w = await start(t, [40]);
  await w.add(w.reminder(20, 8));
  assert.equal((await w.run()).done, 'later'); // left out once
  assert.ok(w.inMin() < 0.7);
  const [[name, task]] = w.queue, body = JSON.parse(Buffer.from(task.httpRequest.body, 'base64'));
  assert.equal(name.split('-').pop(), '1');
  assert.ok(JSON.parse(body.text).r.missing > 0);
  assert.equal(w.phone.got.length, 0);
});

test('many reminders still lead to one request to BART', async t => {
  const w = await start(t, [30]);
  for (let i = 0; i < 20; i++) await w.add(w.reminder(30, 5, w.other(i)));
  await Promise.all(Array.from({ length: 20 }, () => w.run()));
  assert.equal(w.bart.asked, 1);
  assert.equal(w.queue.size, 20);
});

test('sends from the last known time when BART is down, and says so', async t => {
  const w = await start(t, []);
  w.bart.off = true;
  await w.add(w.reminder(10, 8));
  assert.equal((await w.run()).done, 'leave');
  assert.match(w.phone.got[0].body, /live times are unavailable/);
});

test('a canceled reminder is deleted', async t => {
  const w = await start(t, [30]);
  const { id } = await (await w.add(w.reminder(30, 5))).json();
  await w.add(w.reminder(30, 6, w.other(2)));
  assert.equal(w.queue.size, 2);
  assert.equal((await w.ask('/reminders/' + id, { method: 'DELETE' })).status, 200);
  assert.equal(w.queue.size, 1);
  assert.ok(![...w.queue.keys()][0].includes(id));
});

test('tries again when the push service has a problem, and stops when the phone is gone', async t => {
  const w = await start(t, [10]);
  await w.add(w.reminder(10, 8));
  const [task] = w.queue;
  w.status = 503;
  assert.equal((await w.run()).status, 500); // Google repeats a task that fails
  w.queue.set(...task);
  w.status = 410;
  assert.equal((await w.run()).status, 200);
  assert.equal(w.queue.size, 0);
});

test('a phone has one reminder of each kind, and a new one takes the place of the old one', async t => {
  const w = await start(t, [30]);
  await w.add(w.reminder(30, 5));
  const { id } = await (await w.add(w.reminder(30, 6))).json();
  assert.equal(w.queue.size, 1);
  assert.ok([...w.queue.keys()][0].includes(id));
  await w.add(ride(w, 10, 20));
  await w.add(w.reminder(30, 5, w.other(1)));
  assert.equal(w.queue.size, 3);
});

test('after a restart, the newer of two reminders stays', async t => {
  const w = await start(t, [30]), add = async made => {
    await w.add(w.reminder(30, 5));
    const [[name, task]] = w.queue, job = JSON.parse(JSON.parse(Buffer.from(task.httpRequest.body, 'base64')).text);
    w.queue.delete(name);
    const text = JSON.stringify({ ...job, id: made + job.id.slice(1), made: +made });
    return { ...task, name: 'queue/tasks/' + made, httpRequest: { ...task.httpRequest, body: Buffer.from(JSON.stringify({ text, sig: Push.create(w.key, SITE).sign(text) })).toString('base64') } };
  };
  const old = await add('1'), newer = await add('2');
  const w2 = await start(t, [30], w.key); // knows neither of them
  w2.queue.set('new', { ...newer }); await w2.run();
  w2.queue.clear(); w2.queue.set('old', { ...old });
  assert.equal((await w2.run()).done, 'replaced');
});

test('one phone or one network can\'t use up the reminders of everyone else', async t => {
  const w = await start(t, [30]), codes = [];
  for (let i = 0; i < 12; i++) codes.push((await w.add(w.reminder(30, 5), '10.0.0.' + i)).status);
  assert.deepEqual(codes, [...Array(10).fill(201), 429, 429]);
  assert.equal((await w.add(w.reminder(30, 5, w.other(1)), '10.1.0.1')).status, 201);
  // Only the last address is Google's. A made-up one in front of it changes nothing.
  codes.length = 0;
  for (let i = 0; i < 32; i++) codes.push((await w.add(w.reminder(30, 5, w.other('n' + i)), `1.2.3.${i}, 10.2.0.1`)).status);
  assert.deepEqual(codes, [...Array(30).fill(201), 429, 429]);
  assert.equal((await w.add(w.reminder(30, 5, w.other(2)), '10.3.0.1')).status, 201);
});

test('the health check says so when reminders don\'t work, without giving away names', async t => {
  const health = async w => { const r = await w.ask('/health'); return [r.status, await r.json()]; };
  const fine = await start(t, [30]), broken = await start(t, [30]), paused = await start(t, [30]), late = await start(t, [30]), refused = await start(t, [10]);
  assert.deepEqual(await health(fine), [200, { ok: true, state: 'Live departures are coming in', version: 'abc123' }]);
  broken.broken = true;
  assert.deepEqual(await health(broken), [503, { ok: false, state: "Reminders: the queue can't be used. Cloud Tasks answered 403", version: 'abc123' }]);
  paused.paused = true;
  assert.equal((await health(paused))[1].state, 'Reminders: the queue is paused');
  late.queue.set('x', { name: 'x', scheduleTime: new Date(Date.now() - 11 * MIN).toISOString() });
  assert.match((await health(late))[1].state, /waiting too long/);
  refused.status = 403;
  for (let i = 0; i < 3; i++) {
    assert.equal((await health(refused))[0], 200); // one or two can be bad luck
    await refused.add(refused.reminder(10, 8, refused.other(i))); await refused.run();
  }
  assert.match((await health(refused))[1].state, /messages are refused by 127/);
  refused.status = 201;
  await refused.add(refused.reminder(10, 8)); await refused.run();
  assert.equal((await health(refused))[0], 200);
});

test('refuses made-up tasks, other websites and odd reminders', async t => {
  const w = await start(t, [30]), fine = w.reminder(30, 5);
  assert.equal((await w.ask('/remind', { method: 'POST', body: JSON.stringify({ text: JSON.stringify({ id: 'x', n: 0, sub: fine.sub, r: fine }), sig: 'x' }) })).status, 403);
  assert.equal((await w.ask('/reminders', { method: 'POST', body: JSON.stringify(fine), headers: { Origin: 'https://other.example' } })).status, 403);
  for (const odd of [{ sub: { ...fine.sub, endpoint: 'https://example.com/' } }, { sub: { ...fine.sub, keys: { p256dh: 'x', auth: 'y' } } }, { sub: null }, { station: '__proto__' }, { station: 'NOPE' }, { walk: 0 }, { walk: '5' }, { key: 'x' }, { hi: 1 }, { lo: null }, { lo: Date.now() + 9e7, mid: Date.now() + 9e7, hi: Date.now() + 9e7 }])
    assert.equal((await w.add({ ...fine, ...odd })).status, 400, JSON.stringify(odd));
  assert.equal((await w.add('x'.repeat(9000)).then(r => r.status, () => 'cut off')) === 201, false);
  assert.equal(w.queue.size, 0);
  const r = await w.ask('/reminders', { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  assert.match(r.headers.get('access-control-allow-methods'), /DELETE/);
});

// Riding back from Embarcadero towards Daly City, to change at Powell St for Dublin. The Daly City train leaves in `t` minutes.
const boards = (t, home) => ({ EMBR: { DALY: [t].filter(m => m > 0), DUBL: [home + 4] }, MONT: { DALY: [t + 2], DUBL: [home + 2] }, POWL: { DALY: [t + 4], DUBL: [home] } });
const ride = (w, t, home, more) => {
  const now = Date.now(), at = m => [now + (m - 1) * MIN, now + m * MIN], { sub } = w.reminder(1, 1);
  return { sub, kind: 'ride', station: 'EMBR', off: 'POWL', said: 'POWL', back: { key: 'BLUE+DALY', color: 'BLUE', end: 1, dest: 'DALY', destName: 'x' }, train: { key: 'BLUE-DUBL', color: 'BLUE', end: 0, dest: 'DUBL' }, board: at(t), near: at(t + 2), at: at(t + 4), on: at(home), safe: true, cross: false, risk: false, ...more };
};

test('Ride back: looks every minute, and says nothing while all is well', async t => {
  const w = await start(t, []);
  assert.equal((await w.add(ride(w, 10, 20))).status, 201);
  assert.ok(Math.abs(w.inMin() - 1) < 0.1, String(w.inMin())); // and then every minute
  assert.equal(w.bart.asked, 0);
  w.bart.stations = boards(10, 20);
  assert.equal((await w.run()).done, 'later');
  assert.equal(w.phone.got.length, 0);
});

test('Ride back: says where to get off one stop before, once', async t => {
  const w = await start(t, []);
  await w.add(ride(w, 0.5, 10));
  assert.ok(w.inMin() < 1.6);
  w.bart.stations = boards(-1, 8);
  assert.equal((await w.run()).done, 'off');
  assert.deepEqual(w.phone.got, [{ title: 'Get off at Powell Street', body: "It's the stop after Montgomery Street. Your Dublin / Pleasanton train gets there about 5 min after you.", tag: 'ride' }]);
  assert.equal(w.queue.size, 0);
});

test('Ride back: tells about a change of plan, and then goes on to the last message', async t => {
  const w = await start(t, []);
  await w.add(ride(w, 5, 12));
  w.bart.stations = boards(5, 9); // both at Powell at the same time
  assert.equal((await w.run()).done, 'change');
  assert.equal(w.phone.got[0].title, 'Change of plan: get off at Montgomery Street');
  assert.match(w.phone.got[0].body, /^Powell Street is too tight now\. Your Dublin.* train gets there about 4 min after you\./);
  assert.equal(w.queue.size, 1);
  const job = JSON.parse(JSON.parse(Buffer.from([...w.queue.values()][0].httpRequest.body, 'base64')).text);
  assert.deepEqual([job.r.off, job.r.said, job.r.sent, job.r.backId], ['MONT', 'MONT', 1, undefined]);
  assert.equal((await w.run()).done, 'later'); // not again
  assert.equal(w.phone.got.length, 1);
});

test('Ride back: still tells you from the last times when BART is down', async t => {
  const w = await start(t, []);
  w.bart.off = true;
  await w.add(ride(w, 0.5, 10, { near: [Date.now() - MIN, Date.now()] }));
  assert.equal((await w.run()).done, 'off');
  assert.match(w.phone.got[0].body, /live times are unavailable/);
});

test('Ride back: refuses odd reminders, and cancels', async t => {
  const w = await start(t, []), fine = ride(w, 10, 20);
  for (const odd of [{ off: 'NOPE' }, { off: '__proto__' }, { off: 'EMBR' }, { off: 'WOAK' }, { off: 'BALB', back: fine.train }, { back: null }, { train: { ...fine.train, key: 'x' } }, { train: fine.back }, { board: null }, { at: [1, 2] }, { at: [2, 1] }, { on: ['a', 'b'] }, { near: [1] }, { on: [Date.now() + 9e7, Date.now() + 9e7] }, { kind: 'other' }])
    assert.equal((await w.add({ ...fine, ...odd })).status, 400, JSON.stringify(odd));
  assert.equal(w.queue.size, 0);
  const { id } = await (await w.add(fine)).json();
  await w.ask('/reminders/' + id, { method: 'DELETE' });
  assert.equal(w.queue.size, 0);
});
