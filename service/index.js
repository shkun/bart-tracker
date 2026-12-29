// The live feed for the public map. It asks BART at most once every 20 seconds, only when a map is open, a
// reminder is waiting or Google checks /health, and shares each answer with everyone. It also sends the reminders'
// messages. Runs on Google Cloud Run.
const http = require('http');
const zlib = require('zlib');

const KEY = (process.env.BART_API_KEY || '').trim();
const ETD = process.env.BART_ETD_URL || 'https://api.bart.gov/api/etd.aspx?cmd=etd&orig=ALL&json=y';
const SITE = process.env.ALLOW_ORIGIN || '*'; // the only website whose pages may read the feed
const EVERY = 20e3, TOO_OLD = 180e3; // after 3 minutes the map uses the timetable instead
const STUCK = 600e3; // BART's own time on its answer is normally seconds old

if (!KEY && require.main === module) { console.error('BART_API_KEY is not set'); process.exit(1); }

let last = null, triedAt = -Infinity, pending = null;
let noTrainsAt = -Infinity, problem = ''; // for /health: when BART last answered without any trains, and what went wrong last
const list = x => (x == null ? [] : [].concat(x));
const hasTrains = root => list(root.station).some(s => list(s.etd).some(e => list(e.estimate).length));
async function ask() {
  try {
    const url = new URL(ETD);
    url.searchParams.set('key', KEY);
    problem = 'BART can\'t be reached';
    const r = await fetch(url, { signal: AbortSignal.timeout(8e3) });
    const text = await r.text();
    if (/"error"[^}]*invalid key/i.test(text)) { problem = 'BART refuses the key'; throw new Error(problem); }
    if (!r.ok) { problem = 'BART answered with error ' + r.status; throw new Error(problem); }
    problem = 'BART\'s answer can\'t be read';
    const { root } = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (root && !(root.message && root.message.error) && !hasTrains(root)) { noTrainsAt = Date.now(); problem = 'BART lists no trains, but should be running'; }
    if (!root || !root.station) throw new Error('No departures in the answer: ' + JSON.stringify(root && root.message).replaceAll(KEY, '(key)'));
    last = { at: Date.now(), root };
  } catch (e) {
    console.error('Could not get departures:', e.message, (e.cause && e.cause.code) || '');
  }
}
// Failed tries count too, so an outage at BART doesn't lead to more requests.
async function departures() {
  if (!pending && Date.now() - triedAt >= EVERY) {
    triedAt = Date.now();
    pending = ask().finally(() => { pending = null; });
  }
  await pending;
  return last && Date.now() - last.at < TOO_OLD ? last : null;
}

// Should trains be running? BART's first trains leave about 4:30 AM on weekdays, 5:30 on Saturdays and 7:30 on Sundays
// and holidays, and the last ones finish before 2 AM. This leaves an hour's slack in the morning and says no from midnight.
function trainsExpected(ms) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', weekday: 'short', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms)) p[x.type] = x.value;
  const day = +p.day, week = Math.ceil(day / 7), on = p.month + ' ' + p.weekday;
  const holiday = ['1/1', '7/4', '12/25'].includes(p.month + '/' + day) || (on === '1 Mon' && week === 3) || (on === '2 Mon' && week === 3) ||
    (on === '5 Mon' && day > 24) || (on === '9 Mon' && week === 1) || (on === '11 Thu' && week === 4);
  const from = holiday || p.weekday === 'Sun' ? 8.5 : p.weekday === 'Sat' ? 6.5 : 5.5;
  return +p.hour + p.minute / 60 >= from;
}
// For the alert: is the feed working, reminders included? It also says which version runs (pack.sh). After the last train BART keeps repeating its last answer, with the old time on it.
// That, or listing no trains, is only a problem when trains should be running.
async function health() {
  const h = await live(), trouble = h.ok && reminders ? await reminders.trouble() : '';
  return { ...h, ...(trouble && { ok: false, state: 'Reminders: ' + trouble }), version: process.env.VERSION };
}
async function live() {
  const d = await departures(), now = Date.now();
  const stuck = d && now - Date.parse(d.root.date + ' ' + d.root.time) > STUCK;
  if (d && hasTrains(d.root) && !stuck) return { ok: true, state: 'Live departures are coming in' };
  if ((stuck || now - noTrainsAt < TOO_OLD) && !trainsExpected(now)) return { ok: true, state: 'BART is closed' };
  return { ok: false, state: stuck ? 'BART has not updated its departures since ' + d.root.time : problem };
}

// The reminders' messages need a key to send them with and a queue to wait in. Without those the feed does the rest.
const { PUSH_KEY, TASKS_QUEUE } = process.env;
const Reminders = PUSH_KEY && TASKS_QUEUE && require('./reminders.js');
// Google adds the address a request came from at the end of this header. What is before it can be made up.
const caller = req => String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
let self = ''; // the feed's own address, as Google passes it on
const reminders = Reminders && Reminders.create({
  departures, push: require('./push.js').create(PUSH_KEY, process.env.CONTACT || SITE), also: process.env.PUSH_ALSO,
  tasks: require('./tasks.js').create(TASKS_QUEUE, () => self),
});

const server = http.createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, {
      'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': SITE, 'X-Content-Type-Options': 'nosniff',
    });
    res.end(zlib.gzipSync(JSON.stringify(body)));
  };
  const path = req.url.split('?')[0];
  if (reminders && /^\/(push-key$|reminders\b|remind$)/.test(path)) {
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': SITE, 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }); return res.end(); }
    if (path !== '/remind' && req.method !== 'GET' && SITE !== '*' && req.headers.origin !== SITE) return send(403, { error: 'Not from the map' });
    try {
      self = process.env.SELF || 'https://' + req.headers.host;
      const a = await reminders.handle(req.method, path, await Reminders.sent(req), caller(req));
      return a ? send(a.code, a.body) : send(404, { error: 'Not found' });
    } catch (e) { console.error('A reminder failed:', e.message); return send(500, { error: 'Try again' }); } // Google tries again too
  }
  if (req.method !== 'GET') return send(405, { error: 'Only GET works here' });
  if (path === '/health') { const h = await health(); return send(h.ok ? 200 : 503, h); }
  if (path !== '/etd') return send(404, { error: 'Not found' });
  const d = await departures();
  if (!d) return send(503, { error: 'No live departures right now' });
  send(200, { ageMs: Date.now() - d.at, root: d.root });
});
if (require.main === module) {
  server.listen(process.env.PORT || 8080, () => console.log('Feed is running on port', server.address().port));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
module.exports = { trainsExpected };
