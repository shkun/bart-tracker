// Messages of the two reminders, "Time to leave" and "Ride back", for a phone whose map is closed.
//
// A waiting reminder is kept as one scheduled task: the task holds the phone's push address and the trip, and nothing else
// does. When it runs, it looks at the shared departures and either sends a message or not, and
// schedules itself again. After the second message at most, nothing is scheduled and nothing is left. The rules for when to
// tell are the map's own (public/leave.js and getoff.js), so both always agree.
const c = require('crypto'), fs = require('fs'), path = require('path');
const Push = require('./push.js');
// deploy.sh puts the map's files in map/, because only this folder goes to Google Cloud.
const map = path.join(__dirname, fs.existsSync(path.join(__dirname, 'map')) ? 'map' : '../public');
global.window ||= {};
require(path.join(map, 'schedule.js'));
const S = global.window.SCHEDULE;
const model = require(path.join(map, 'trains.js')).create(S);
const R = require(path.join(map, 'rideback.js')).create(S, model);
const L = require(path.join(map, 'leave.js')).create(S, model, R);
const G = require(path.join(map, 'getoff.js')).create(S, model, R);

const LAG = 60e3, STALE = 180e3; // as in public/app.js
const FAR = 4 * 3600e3; // BART lists trains up to about an hour and a half ahead
// New reminders a minute: from one phone, from one network (many phones can share one) and from everyone together.
const PHONE = 10, NETWORK = 30, MOST = 120;
const WAITING = 1000; // reminders waiting at once, from everyone together
const name = id => S.stations[id][0];
const bad = why => ({ code: 400, body: { error: why } });

const isStation = x => typeof x === 'string' && Object.hasOwn(S.stations, x);
// A time as BART gives it: the earliest and the latest, and not too far from now.
const isTime = (w, now) => Array.isArray(w) && w.length === 2 && w.every(Number.isFinite) && w[0] <= w[1] && w[1] - w[0] <= 600e3 && w[0] <= now + FAR;
const isTrain = t => !!t && isStation(t.dest) && Object.hasOwn(S.lines, t.color) && t.color !== 'GREY' && t.key === t.color + (t.end ? '+' : '-') + t.dest;

// What each kind of reminder does at one look:
//   read(x, now): what a phone may ask for, or null. Only these fields are kept, and the words in a message are the feed's own.
//   follow(r, at): with BART's latest times, or null once it is over. news(r, now, live): what to tell now, if anything.
//   message(r, what, now, live): the words, and until when they are of use. more(what): whether to go on after telling this.
const LEAVE = {
  read(x, now) {
    const { station, to, walk, next, key, color, end, dest, lo, hi, mid } = x;
    if (![station, to].every(isStation) || !isTrain({ key, color, end, dest })) return null;
    if (!Number.isInteger(walk) || walk < 1 || walk > 60) return null;
    if (!isTime([lo, hi], now) || !Number.isFinite(mid) || lo > mid || mid > hi || hi < now) return null;
    return L.walking({ station, to, walk, next: !!next, key, color, end: end ? 1 : 0, dest, lo, hi, mid, told: false, missing: null, gone: false }, walk);
  },
  follow(r, at) { const next = L.follow(r, at); return next && L.advance(next, at); },
  over: L.over, news: L.news, tell: L.tell,
  // Look again halfway to the time for the next message, and then exactly at that time.
  lookAt(r, now) {
    const due = r.told ? L.againAt(r) : r.leave, left = due - now;
    let at = left <= 45e3 ? due : now + Math.min(300e3, Math.max(30e3, left / 2));
    if (r.missing) at = Math.min(at, now + 35e3);
    return Math.max(at, now + 5e3);
  },
  message(r, what, now, live) {
    const other = live ? L.after(r, now) : null;
    return { text: L.message(r, what, now, live, { station: name(r.station), train: name(r.dest) }, other), until: what === 'leave' ? r.hi - r.walk * 60e3 : what === 'again' ? other && other.leave : r.hi };
  },
  more: what => what === 'leave',
};
const RIDE = {
  read(x, now) {
    const { station, off, back, train, board, near, at, on } = x;
    if (![station, off].every(isStation) || ![back, train].every(isTrain) || ![board, near, at, on].every(w => isTime(w, now)) || at[1] < now) return null;
    // The train back goes from the station to where you get off, and the train home the other way.
    const goes = (t, a, b) => { const l = S.lines[t.color], i = l.indexOf(a), j = l.indexOf(b); return i >= 0 && j >= 0 && (t.end ? j > i : j < i); };
    if (!goes(back, station, off) || !goes(train, off, station)) return null;
    const only = ({ key, color, end, dest }) => ({ key, color, end: end ? 1 : 0, dest });
    const r = { kind: 'ride', station, off, said: off, back: only(back), train: only(train), board, near, at, on, safe: !!x.safe, cross: !!x.cross, risk: !!x.risk, told: null, sent: 0, missing: null, away: null, tight: null, lost: false, gone: false, alone: false };
    return { ...r, due: G.dueAt(r) };
  },
  follow: G.follow, over: G.over, news: G.news, tell: G.tell, lookAt: G.lookAt,
  message: (r, what, now, live) => ({ text: { ...G.message(r, what, live, { station: name, train: t => name(t.dest) }, live ? G.after(r) : null), tag: 'ride' }, until: what === 'gone' ? r.board[1] : r.at[0] }),
  more: what => what === 'change',
};
const rules = r => (r.kind === 'ride' ? RIDE : LEAVE);

// departures(): the shared { at, root }, or null. tasks: { add(name, at, body), drop(id) }. push: from push.js.
// also: another push address to accept, for tests.
function create({ departures, tasks, push, also }) {
  // Take in the shared answer. After its last train BART repeats an old one, which doesn't count as live.
  let taken = 0;
  async function live() {
    const d = await departures();
    if (!d) return null;
    const said = model.saidAt({ root: d.root }), at = said && d.at - said > LAG ? said : d.at;
    if (at > taken) { taken = at; R.update(model.parseEtd({ root: d.root }), at); }
    return Date.now() - at < STALE ? at : null;
  }

  function read(x) {
    const { sub } = x || {};
    if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length > 1000 || !Push.allowed(sub.endpoint, also)) return null;
    const k = sub.keys || {}, bytes = s => (typeof s === 'string' ? Buffer.from(s, 'base64url').length : 0);
    if (bytes(k.p256dh) !== 65 || bytes(k.auth) !== 16) return null;
    const r = rules(x).read(x, Date.now());
    return r && { sub: { endpoint: sub.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } }, r };
  }

  // What is waiting: a reminder's number to { phone, kind, made, seen }. Only in memory, like everything here. After a
  // restart it fills up again as the tasks come by, at most 5 minutes apart.
  const waiting = new Map();
  const phoneOf = sub => c.createHash('sha256').update(sub.endpoint).digest('base64url'), kindOf = r => r.kind || 'leave';
  const others = (id, sub, r) => [...waiting].filter(([k, w]) => k !== id && w.phone === phoneOf(sub) && w.kind === kindOf(r));

  // Whether reminders work, for the alert. One failure can be bad luck, so it takes 3 in a row, and an hour later they no
  // longer count. The queue is looked at every 5 minutes at most.
  const failed = {};
  const brief = e => e.message.split(':')[0]; // anyone can open /health, and the rest can name the Google Cloud project
  const note = (what, why) => { failed[what] = why ? { n: (failed[what] ? failed[what].n : 0) + 1, at: Date.now(), why } : null; };
  let looked = { at: -Infinity };
  function trouble() {
    for (const f of Object.values(failed)) if (f && f.n >= 3 && Date.now() - f.at < 3600e3) return Promise.resolve(f.why);
    if (tasks.trouble && Date.now() - looked.at > 300e3) looked = { at: Date.now(), answer: tasks.trouble().catch(e => 'the queue can\'t be used. ' + brief(e)) };
    return looked.answer || Promise.resolve('');
  }

  const dropped = new Map(); // canceled while its task was running
  async function wait(id, n, sub, r, made) {
    const { id: number, backId, trainId, ...rest } = r; // trains are numbered afresh in each copy of the feed
    const text = JSON.stringify({ id, n, sub, r: rest, made });
    try { await tasks.add(`${id}-${n}`, rules(r).lookAt(r, Date.now()), JSON.stringify({ text, sig: push.sign(text) })); } catch (e) { note('wait', 'they can\'t be put in the queue. ' + brief(e)); throw e; }
    note('wait');
    waiting.set(id, { phone: phoneOf(sub), kind: kindOf(r), made, seen: Date.now() });
  }

  // One look at a waiting reminder.
  async function run(body) {
    let job;
    try { const { text, sig } = JSON.parse(body); if (push.signed(text, sig)) job = JSON.parse(text); } catch { /* not ours */ }
    if (!job) return { code: 403, body: { error: 'Not a reminder' } };
    const { id, n, sub, made = 0 } = job;
    const done = what => { if (what !== 'later') waiting.delete(id); return { code: 200, body: { done: what } }; };
    const at = await live(), now = Date.now();
    let r = job.r;
    const { follow, over, news, tell, message, more } = rules(r);
    if (dropped.has(id)) return done('canceled');
    if (others(id, sub, r).some(([, w]) => w.made > made)) return done('replaced');
    if (at) { r = follow(r, at); if (!r) return done('left'); }
    if (over(r, now)) return done('over');
    const what = news(r, now + 1e3, !!at);
    const later = async next => { await wait(id, n + 1, sub, next, made); if (dropped.has(id)) { waiting.delete(id); await tasks.drop(id); } };
    if (!what) { await later(r); return done('later'); }
    const { text, until } = message(r, what, now, !!at);
    // Worth delivering only while it is still of use.
    const taken = text && await deliver(sub, text, Math.max(60, Math.round((until - now) / 1000)));
    // An error here must not make Google repeat this step, or the message would go out twice.
    const goesOn = taken && more(what);
    if (goesOn) await later(tell(r, what, now)).catch(e => { waiting.delete(id); console.error('No second message:', e.message); });
    else waiting.delete(id);
    return { code: 200, body: { done: text ? what : 'nothing' } };
  }
  async function deliver(sub, text, ttl) {
    let how;
    try { how = await push.send(sub, text, ttl); } catch (e) { note('push', 'messages can\'t be sent. ' + brief(e)); throw e; }
    if (how === 'refused') note('push', 'messages are refused by ' + new URL(sub.endpoint).hostname); else if (how === 'sent') note('push');
    return how === 'sent';
  }

  let recent = [];
  async function add(body, from) {
    let x;
    try { x = JSON.parse(body); } catch { return bad('Not readable'); }
    const ask = read(x), now = Date.now();
    if (!ask) return bad('Not a reminder this feed can send');
    const phone = phoneOf(ask.sub), id = c.randomBytes(16).toString('hex'); // whoever has the id can cancel the reminder, and nobody can guess it
    recent = recent.filter(x => now - x.at < 60e3);
    for (const [k, w] of waiting) if (now - w.seen > 900e3) waiting.delete(k); // its task never came back
    const before = others(id, ask.sub, ask.r), count = test => recent.filter(test).length;
    if (count(x => x.phone === phone) >= PHONE || (from && count(x => x.from === from) >= NETWORK) || recent.length >= MOST || waiting.size - before.length >= WAITING) return { code: 429, body: { error: 'Too many reminders right now' } };
    recent.push({ at: now, phone, from });
    // A phone has one reminder of each kind, so a new one takes the place of the old one.
    for (const [old] of before) await cancel(old).catch(e => console.error('Could not take back a reminder:', e.message));
    await wait(id, 0, ask.sub, ask.r, now);
    return { code: 201, body: { id } };
  }
  async function cancel(id) {
    if (!/^[0-9a-f]{32}$/.test(id)) return bad('Not a reminder');
    const now = Date.now();
    for (const [k, t] of dropped) if (now - t > 600e3) dropped.delete(k);
    dropped.set(id, now);
    waiting.delete(id);
    await tasks.drop(id);
    return { code: 200, body: { canceled: true } };
  }

  // Answers { code, body }, or null if the address is not about reminders. `body` is what was sent, as text.
  // from: the network address it came from, if known. It is kept for a minute, for the limits.
  async function handle(method, address, body, from) {
    if (address === '/push-key' && method === 'GET') return { code: 200, body: { key: push.publicKey } };
    if (address === '/reminders' && method === 'POST') return add(body, from);
    if (address === '/remind' && method === 'POST') return run(body);
    const m = /^\/reminders\/(\w+)$/.exec(address);
    return m && method === 'DELETE' ? cancel(m[1]) : null;
  }
  return { handle, run, trouble };
}

// Reads what was sent with a request. A reminder is under 2 KB.
function sent(req) {
  return new Promise((ok, no) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', d => { text += d; if (text.length > 8e3) { no(new Error('Too long')); req.destroy(); } });
    req.on('end', () => ok(text)); req.on('error', no);
  });
}

// Waiting reminders in this process, for the local server: they last until it stops.
function timers(run) {
  const all = new Map();
  return {
    async add(key, at, body) { all.set(key, setTimeout(() => { all.delete(key); run(body).catch(e => console.error('Could not send a reminder:', e.message)); }, at - Date.now())); },
    async drop(id) { for (const [key, t] of all) if (key.startsWith(id + '-')) { clearTimeout(t); all.delete(key); } },
  };
}
module.exports = { create, sent, timers };
