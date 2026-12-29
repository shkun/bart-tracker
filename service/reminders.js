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
const MOST = 60; // new reminders a minute, from everyone together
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

  const dropped = new Map(); // canceled while its task was running
  async function wait(id, n, sub, r) {
    const { id: number, backId, trainId, ...rest } = r; // trains are numbered afresh in each copy of the feed
    const text = JSON.stringify({ id, n, sub, r: rest });
    await tasks.add(`${id}-${n}`, rules(r).lookAt(r, Date.now()), JSON.stringify({ text, sig: push.sign(text) }));
  }

  // One look at a waiting reminder.
  async function run(body) {
    let job;
    try { const { text, sig } = JSON.parse(body); if (push.signed(text, sig)) job = JSON.parse(text); } catch { /* not ours */ }
    if (!job) return { code: 403, body: { error: 'Not a reminder' } };
    const done = what => ({ code: 200, body: { done: what } });
    const { id, n, sub } = job;
    const at = await live(), now = Date.now();
    let r = job.r;
    const { follow, over, news, tell, message, more } = rules(r);
    if (dropped.has(id)) return done('canceled');
    if (at) { r = follow(r, at); if (!r) return done('left'); }
    if (over(r, now)) return done('over');
    const what = news(r, now + 1e3, !!at);
    const later = async next => { await wait(id, n + 1, sub, next); if (dropped.has(id)) await tasks.drop(id); };
    if (!what) { await later(r); return done('later'); }
    const { text, until } = message(r, what, now, !!at);
    // Worth delivering only while it is still of use.
    const taken = text && await push.send(sub, text, Math.max(60, Math.round((until - now) / 1000)));
    // An error here must not make Google repeat this step, or the message would go out twice.
    if (taken && more(what)) await later(tell(r, what, now)).catch(e => console.error('No second message:', e.message));
    return done(text ? what : 'nothing');
  }

  let recent = [];
  async function add(body) {
    let x;
    try { x = JSON.parse(body); } catch { return bad('Not readable'); }
    const ask = read(x), now = Date.now();
    if (!ask) return bad('Not a reminder this feed can send');
    recent = recent.filter(t => now - t < 60e3);
    if (recent.length >= MOST) return { code: 429, body: { error: 'Too many reminders right now' } };
    recent.push(now);
    const id = c.randomBytes(16).toString('hex'); // whoever has it can cancel the reminder, and nobody can guess it
    await wait(id, 0, ask.sub, ask.r);
    return { code: 201, body: { id } };
  }
  async function cancel(id) {
    if (!/^[0-9a-f]{32}$/.test(id)) return bad('Not a reminder');
    const now = Date.now();
    for (const [k, t] of dropped) if (now - t > 600e3) dropped.delete(k);
    dropped.set(id, now);
    await tasks.drop(id);
    return { code: 200, body: { canceled: true } };
  }

  // Answers { code, body }, or null if the address is not about reminders. `body` is what was sent, as text.
  async function handle(method, address, body) {
    if (address === '/push-key' && method === 'GET') return { code: 200, body: { key: push.publicKey } };
    if (address === '/reminders' && method === 'POST') return add(body);
    if (address === '/remind' && method === 'POST') return run(body);
    const m = /^\/reminders\/(\w+)$/.exec(address);
    return m && method === 'DELETE' ? cancel(m[1]) : null;
  }
  return { handle, run };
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
