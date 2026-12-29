// Runs in the browser beside the map, also when the map is closed. It does two things:
//   1. Shows a reminder's message that the feed sends.
//   2. Keeps the map's files on the device, so that the map opens without a signal. Only on the public site, where
//      tools/stamp.js fills in SET. Without it, as on your computer, nothing is kept and anything kept before is removed.
const SET = null; // { version, data, files: { path: SHA-256 } }

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch { /* a message has to be shown anyway */ }
  e.waitUntil(self.registration.showNotification(m.title || 'BART map', { body: m.body || 'Open the map to see your train.', icon: 'icons/icon-192.png', tag: m.tag || 'leave', renotify: true }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(all => {
    const open = all.find(w => w.url.startsWith(self.registration.scope));
    return open ? open.focus() : self.clients.openWindow('./');
  }));
});

// ---- the files, kept as one set for each version of the map. The page asks for its scripts with its own version in the
// address, so a page never gets scripts of another version, even while a new one is coming in.
const SETS = 'map-', DATA = 'data-', at = path => new URL(path, self.registration.scope).href;
const setOf = version => SETS + version;
const kept = (path, version) => caches.match(at(path), { cacheName: setOf(version) });
const hash = async body => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', body)), b => b.toString(16).padStart(2, '0')).join('');

// Saves the whole set or nothing. The page itself (path '') goes in last, so if it is there, so is the rest.
async function save() {
  if (await kept('', SET.version)) return;
  const older = (await caches.keys()).filter(k => k.startsWith(SETS)), got = {};
  await Promise.all(Object.entries(SET.files).map(async ([path, want]) => {
    // Most files stay the same from one version to the next, so take those from the device.
    for (const cacheName of older) {
      const old = await caches.match(at(path), { cacheName });
      if (old && await hash(await old.clone().arrayBuffer()) === want) { got[path] = old; return; }
    }
    const r = await fetch(at(path) + '?v=' + SET.version);
    if (!r.ok) throw new Error(path + ' answered ' + r.status);
    const body = await r.arrayBuffer();
    // Right after an update the site can still give out an old file. Then try again the next time the map opens.
    if (await hash(body) !== want) throw new Error(path + ' is from another version');
    got[path] = new Response(body, { headers: { 'Content-Type': r.headers.get('Content-Type') || '' } });
  }));
  const cache = await caches.open(setOf(SET.version));
  await Promise.all(Object.keys(got).filter(Boolean).map(path => cache.put(at(path), got[path])));
  await cache.put(at(''), got['']);
}
self.addEventListener('install', e => {
  self.skipWaiting();
  // An update that can't be saved is dropped, and the version on the device stays. The first one goes on without the files,
  // because messages need it. The saved files tell which it is: another worker being active doesn't mean that it has any.
  if (SET) e.waitUntil(save().catch(async err => { if ((await caches.keys()).some(k => k.startsWith(SETS) && k !== setOf(SET.version))) throw err; }));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  const all = (await caches.keys()).filter(k => k.startsWith(SETS) || k.startsWith(DATA));
  // Keep the version before this one too, for a page that is still open.
  const before = SET && all.filter(k => k.startsWith(SETS) && k !== setOf(SET.version)).pop();
  const keep = SET ? [setOf(SET.version), DATA + SET.data, before] : [];
  await Promise.all(all.filter(k => !keep.includes(k)).map(k => caches.delete(k)));
  await self.clients.claim();
})()));

// Streets and hills are 20 MB, so only the parts that were looked at are kept.
async function mapData(request, path) {
  const range = request.headers.get('Range'), key = at(path) + (range ? '?' + range.replace('=', '-') : '');
  const answer = r => {
    if (!range) return r;
    const headers = new Headers(r.headers);
    headers.delete('ETag'); // a new one with every publish, which would make the map throw away the streets it has
    return new Response(r.body, { status: 206, headers });
  };
  const old = await caches.match(key, { cacheName: DATA + SET.data });
  if (old) return answer(old);
  const r = await fetch(request);
  if (r.status !== (range ? 206 : 200)) return r;
  const body = await r.arrayBuffer(), headers = {};
  for (const h of ['Content-Type', 'Content-Range']) if (r.headers.get(h)) headers[h] = r.headers.get(h);
  headers['Content-Length'] = String(body.byteLength);
  const copy = () => new Response(body, { headers }); // a cache takes no partial answers, so it is saved as a whole one
  try { await (await caches.open(DATA + SET.data)).put(key, copy()); } catch { /* the device is full */ }
  return answer(copy());
}
if (SET) self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), scope = new URL(self.registration.scope);
  if (e.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  let path = url.pathname.slice(scope.pathname.length);
  if (path === 'data/bay.pmtiles' || path.startsWith('data/dem/')) return e.respondWith(mapData(e.request, path));
  if (path === 'index.html') path = '';
  if (!(path in SET.files)) return;
  e.respondWith(kept(path, url.searchParams.get('v') || SET.version).then(r => r || fetch(e.request)));
  if (path === '') e.waitUntil(save().catch(() => {})); // if the first try failed
});
