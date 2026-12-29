// Serves the map and passes BART's live departures to it. Needs Node 18 or later, no packages.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Push = require('./service/push.js'), Reminders = require('./service/reminders.js');

const PORT = process.env.PORT || 5173;
// Only this computer can open the map, unless it is started with --phone.
const PHONE = process.argv.includes('--phone');
// The public key BART prints on https://www.bart.gov/schedules/developers/api
const KEY = process.env.BART_API_KEY || 'MW9S-E7SL-26DU-VV8V';
const ETD = process.env.BART_ETD_URL || `https://api.bart.gov/api/etd.aspx?cmd=etd&orig=ALL&json=y&key=${encodeURIComponent(KEY)}`;
const ROOT = path.resolve(process.env.MAP_DIR || path.join(__dirname, 'public')); // the tests use another copy
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

let last = null, pending = null; // one request to BART serves every open tab for 15 seconds
async function departures() {
  if (last && Date.now() - last.at < 15e3) return last;
  pending ||= (async () => {
    const r = await fetch(ETD, { signal: AbortSignal.timeout(10e3) });
    if (!r.ok) throw new Error('BART answered ' + r.status);
    last = { at: Date.now(), data: JSON.parse((await r.text()).replace(/^\uFEFF/, '')) };
    return last;
  })().finally(() => { pending = null; });
  return pending;
}

// Time to leave messages, as the public feed sends them. Here they wait in this process, so they stop when it does.
const reminders = Reminders.create({
  departures: () => departures().then(d => ({ at: d.at, root: d.data.root }), () => null),
  push: Push.create(Push.newKey(), 'https://github.com/shkun/bart-tracker'), tasks: Reminders.timers(body => reminders.run(body)),
});

http.createServer(async (req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(body); };
  let name;
  try { name = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(400, 'text/plain', 'Bad request'); }
  if (name === '/api/etd') {
    try {
      const d = await departures();
      return send(200, 'application/json', JSON.stringify({ ageMs: Date.now() - d.at, root: d.data.root }));
    } catch (e) {
      console.error('Could not get live departures:', e.message, e.cause ? `(${e.cause.code || e.cause.message})` : '');
      return send(502, 'application/json', JSON.stringify({ error: e.message }));
    }
  }
  if (/^\/api\/(push-key$|reminders\b)/.test(name)) {
    let a = null;
    try { a = await reminders.handle(req.method, name.slice(4), await Reminders.sent(req)); } catch (e) { console.error('A reminder failed:', e.message); a = { code: 500, body: { error: 'Try again' } }; }
    if (a) return send(a.code, 'application/json', JSON.stringify(a.body));
  }
  const file = path.join(ROOT, name === '/' ? 'index.html' : name);
  if (!file.startsWith(ROOT + path.sep)) return send(403, 'text/plain', 'Forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(404, 'text/plain', 'Not found');
    const head = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Accept-Ranges': 'bytes' };
    // The street map is one file that the page reads in pieces.
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const from = m ? +m[1] : 0, to = m && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
    if (m && from > to) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    if (m) head['Content-Range'] = `bytes ${from}-${to}/${st.size}`;
    head['Content-Length'] = st.size ? to - from + 1 : 0;
    res.writeHead(m ? 206 : 200, head);
    if (!st.size || req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
  });
}).listen(PORT, PHONE ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`BART map: http://localhost:${PORT}  (Ctrl+C to stop)`);
  if (!PHONE) return;
  const home = Object.values(os.networkInterfaces()).flat().filter(a => (a.family === 'IPv4' || a.family === 4) && !a.internal && /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)).map(a => a.address);
  if (!home.length) return console.log('No Wi-Fi or local network address found, so a phone cannot reach this computer.');
  console.log('On a phone on the same Wi-Fi, open:');
  for (const a of home) console.log(`  http://${a}:${PORT}`);
  console.log('Anyone on this network can open the map while it runs this way.');
});
