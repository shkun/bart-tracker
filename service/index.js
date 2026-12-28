// The live feed for the public map. It asks BART at most once every 20 seconds, only when
// a map is open, and shares each answer with everyone. Runs on Google Cloud Run.
const http = require('http');
const zlib = require('zlib');

const KEY = (process.env.BART_API_KEY || '').trim();
const ETD = process.env.BART_ETD_URL || 'https://api.bart.gov/api/etd.aspx?cmd=etd&orig=ALL&json=y';
const SITE = process.env.ALLOW_ORIGIN || '*'; // the only website whose pages may read the feed
const EVERY = 20e3, TOO_OLD = 180e3; // after 3 minutes the map uses the timetable instead

if (!KEY) { console.error('BART_API_KEY is not set'); process.exit(1); }

let last = null, triedAt = -Infinity, pending = null;
async function ask() {
  try {
    const url = new URL(ETD);
    url.searchParams.set('key', KEY);
    const r = await fetch(url, { signal: AbortSignal.timeout(8e3) });
    if (!r.ok) throw new Error('BART answered ' + r.status);
    const { root } = JSON.parse((await r.text()).replace(/^\uFEFF/, ''));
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

const server = http.createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, {
      'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': SITE, 'X-Content-Type-Options': 'nosniff',
    });
    res.end(zlib.gzipSync(JSON.stringify(body)));
  };
  if (req.method !== 'GET') return send(405, { error: 'Only GET works here' });
  if (req.url.split('?')[0] !== '/etd') return send(404, { error: 'Not found' });
  const d = await departures();
  if (!d) return send(503, { error: 'No live departures right now' });
  send(200, { ageMs: Date.now() - d.at, root: d.root });
});
server.listen(process.env.PORT || 8080, () => console.log('Feed is running on port', server.address().port));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
