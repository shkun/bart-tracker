// The map: streets, water and hills from MapLibre, with BART's lines, stations and trains drawn on top.
// Line geometry is in metres from the middle of the Bay, x east and y south.
(function () {
  // Colors and side-by-side order follow BART's system map. Each line has a darker edge.
  const COLORS = { YELLOW: '#fee702', ORANGE: '#f89c0e', GREEN: '#4dbd38', RED: '#ed1c24', BLUE: '#039adc', GREY: '#b0bec6' };
  const EDGES = { YELLOW: '#b3a200', ORANGE: '#a86400', GREEN: '#2b7a1d', RED: '#9c0f15', BLUE: '#025f88', GREY: '#6f7d85' };
  const S = window.SCHEDULE;
  const K = Math.cos((37.78 * Math.PI) / 180), R = 6371008.8, mid = Math.log(Math.tan(Math.PI / 4 + (37.78 * Math.PI) / 360));
  const lngLat = (x, y) => [-122.2 + (x / (R * K)) * 180 / Math.PI, (2 * Math.atan(Math.exp(mid - y / (R * K))) - Math.PI / 2) * 180 / Math.PI];

  // Side-by-side order where lines share track, from the right-hand side of a train going a to b.
  const ORDER = [
    [['RICH', 'DELN', 'PLZA', 'NBRK', 'DBRK', 'ASHB', 'MCAR'], ['RED', 'ORANGE']],
    [['MCAR', '19TH', '12TH'], ['RED', 'ORANGE', 'YELLOW']],
    [['12TH', 'WOAK'], ['RED', 'YELLOW']],
    [['BERY', 'MLPT', 'WARM', 'FRMT', 'UCTY', 'SHAY', 'HAYW', 'BAYF'], ['ORANGE', 'GREEN']],
    [['BAYF', 'SANL', 'COLS', 'FTVL', 'LAKE'], ['BLUE', 'ORANGE', 'GREEN']],
    [['LAKE', 'WOAK'], ['BLUE', 'GREEN']],
    [['WOAK', 'EMBR', 'MONT', 'POWL', 'CIVC', '16TH', '24TH', 'GLEN', 'BALB', 'DALY'], ['RED', 'YELLOW', 'BLUE', 'GREEN']],
    [['DALY', 'COLM', 'SSAN', 'SBRN', 'SFIA', 'MLBR'], ['RED', 'YELLOW']],
  ];
  const lane = {};
  for (const [seq, cs] of ORDER) for (let i = 1; i < seq.length; i++) cs.forEach((c, k) => {
    const o = (cs.length - 1) / 2 - k; // positive is to the right of travel
    lane[c + seq[i - 1] + seq[i]] = o;
    lane[c + seq[i] + seq[i - 1]] = -o;
  });

  // One continuous path per line: points with distance along it and lane offset.
  const paths = {};
  for (const c in S.lines) {
    const seq = S.lines[c], pts = [], at = [0];
    let d = 0;
    const lanes = seq.slice(1).map((s, i) => lane[c + seq[i] + s] || 0);
    seq.slice(1).forEach((s, i) => {
      const a = seq[i], k = [a, s].sort().join('-');
      const raw = k.startsWith(a + '-') ? S.edges[k] : [...S.edges[k]].reverse();
      // Add points on long straights so that lane changes stay gentle.
      const e = [raw[0]];
      for (let j = 1; j < raw.length; j++) {
        const [x0, y0] = raw[j - 1], [x1, y1] = raw[j], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 250);
        for (let q = 1; q <= n; q++) e.push([x0 + ((x1 - x0) * q) / n, y0 + ((y1 - y0) * q) / n]);
      }
      let len = 0;
      const ds = e.map((p, j) => (len += j ? Math.hypot(p[0] - e[j - 1][0], p[1] - e[j - 1][1]) : 0));
      const before = ((lanes[i - 1] ?? lanes[i]) + lanes[i]) / 2, after = ((lanes[i + 1] ?? lanes[i]) + lanes[i]) / 2;
      const ease = Math.min(500, len / 2);
      e.forEach((p, j) => {
        if (i && !j) return;
        const u = ds[j];
        const o = u < ease ? before + ((lanes[i] - before) * u) / ease : u > len - ease ? after + ((lanes[i] - after) * (len - u)) / ease : lanes[i];
        pts.push({ x: p[0], y: p[1], d: d + u, o });
      });
      at.push((d += len));
    });
    for (const p of pts) p.ll = lngLat(p.x, p.y);
    paths[c] = { pts, at };
  }


  // ---- MapLibre base map
  const PAL = {
    light: { land: '#e7eae3', water: '#b4cdd4', park: '#cfe0c3', wood: '#c5d8ba', beach: '#ede4c6', wet: '#c9dbd2', misc: '#dde2da', hwy: '#e9d9b4', hwyc: '#c9b58a', major: '#ffffff', majorc: '#cbd2cc', minor: '#f8faf6', road: '#5e6e70', parkText: '#3f7446', halo: '#eef1eb', shade: '#3c4f4a', light: '#ffffff', town: '#40545a', sea: '#4c7f90', ink: '#11252a', gap: '#ffffff' },
    dark: { land: '#131f21', water: '#081114', park: '#182b23', wood: '#162720', beach: '#2b2a20', wet: '#12242a', misc: '#172426', hwy: '#4a4230', hwyc: '#0b1517', major: '#33474b', majorc: '#0b1517', minor: '#223135', road: '#8fa3a4', parkText: '#74b07b', halo: '#0b1517', shade: '#000000', light: '#6e8e8c', town: '#a9bab8', sea: '#5e97a8', ink: '#eef4f2', gap: '#0b1517' },
  };
  const night = matchMedia('(prefers-color-scheme: dark)');
  const pal = () => PAL[night.matches ? 'dark' : 'light'];

  const box = (w, s, e, n) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]];
  function style() {
    const p = pal(), z = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
    const line = (id, minzoom, filter, color, width) => ({ id, type: 'line', source: 'bay', 'source-layer': 'roads', minzoom, filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width } });
    const is = (...c) => ['in', ['get', 'c'], ['literal', c]], link = f => ['all', f, ['has', 'l']], main = f => ['all', f, ['!', ['has', 'l']]];
    const big = is('trunk', 'primary', 'secondary', 'tertiary'), hwy = is('motorway');
    const root = new URL('.', location.href).href;
    return {
      version: 8,
      sources: {
        bay: { type: 'vector', url: `pmtiles://${root}data/bay.pmtiles` },
        dem: { type: 'raster-dem', tiles: [`patient://${root}data/dem/{z}/{x}/{y}.png`], tileSize: 256, minzoom: 7, maxzoom: 10, encoding: 'terrarium', bounds: [-123.75, 36.35, -120.55, 38.95] },
        demNear: { type: 'raster-dem', tiles: [`patient://${root}data/dem/{z}/{x}/{y}.png`], tileSize: 256, minzoom: 7, maxzoom: 11, encoding: 'terrarium', bounds: [-122.85, 37.15, -121.45, 38.25] },
        // Open ocean beyond the edge of the street map.
        sea: { type: 'geojson', data: { type: 'MultiPolygon', coordinates: [box(-128, 34, -123.749, 40), box(-128, 34, -122, 36.351)] } },
      },
      layers: [
        { id: 'land', type: 'background', paint: { 'background-color': p.land } },
        { id: 'sea', type: 'fill', source: 'sea', paint: { 'fill-color': p.water } },
        { id: 'green', type: 'fill', source: 'bay', 'source-layer': 'green', paint: { 'fill-color': ['match', ['get', 'k'], 'wood', p.wood, 'beach', p.beach, 'wet', p.wet, 'misc', p.misc, p.park], 'fill-opacity': 0.8 } },
        { id: 'hills', type: 'hillshade', source: 'dem', maxzoom: 10, paint: { 'hillshade-shadow-color': p.shade, 'hillshade-highlight-color': p.light, 'hillshade-accent-color': p.shade, 'hillshade-exaggeration': z(8, night.matches ? 0.6 : 0.45, 14, 0.25), 'hillshade-illumination-direction': 315 } },
        { id: 'hillsNear', type: 'hillshade', source: 'demNear', minzoom: 10, paint: { 'hillshade-shadow-color': p.shade, 'hillshade-highlight-color': p.light, 'hillshade-accent-color': p.shade, 'hillshade-exaggeration': z(8, night.matches ? 0.6 : 0.45, 14, 0.25), 'hillshade-illumination-direction': 315 } },
        { id: 'water', type: 'fill', source: 'bay', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': p.water } },
        { id: 'river', type: 'line', source: 'bay', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': p.water, 'line-width': z(9, 0.6, 14, 2.2) } },
        line('minor', 12, is('minor'), p.minor, z(12, 0.6, 14, 2.4, 16, 8, 18, 20)),
        line('major-c', 10, big, p.majorc, z(10, 1, 12, 2.6, 14, 5.4, 16, 12, 18, 28)),
        line('major', 8, big, p.major, z(8, 0.3, 10, 0.6, 12, 1.7, 14, 4, 16, 10, 18, 25)),
        line('ramp', 11, link(hwy), p.hwy, z(11, 0.6, 14, 2.6, 16, 7, 18, 16)),
        line('hwy-c', 8, main(hwy), p.hwyc, z(8, 1.5, 12, 3.6, 14, 7, 16, 14, 18, 30)),
        line('hwy', 5, main(hwy), p.hwy, z(5, 0.6, 8, 1, 12, 2.5, 14, 5, 16, 11, 18, 26)),
        { id: 'road-t', type: 'symbol', source: 'bay', 'source-layer': 'roads', minzoom: 12.5, filter: ['all', ['has', 'n'], ['!', ['has', 'l']]], layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Barlow Semi Condensed'], 'text-size': 12, 'symbol-spacing': 380, 'text-max-angle': 35 }, paint: { 'text-color': p.road, 'text-halo-color': p.halo, 'text-halo-width': 1.4 } },
        { id: 'park-t', type: 'symbol', source: 'bay', 'source-layer': 'green', minzoom: 11, filter: ['has', 'n'], layout: { 'text-field': ['get', 'n'], 'text-font': ['Barlow'], 'text-size': 12, 'text-max-width': 7 }, paint: { 'text-color': p.parkText, 'text-halo-color': p.halo, 'text-halo-width': 1.3 } },
      ],
    };
  }

  const live = document.getElementById('live'), h = live.getContext('2d');
  const still = document.createElement('canvas'), g = still.getContext('2d'); // lines and labels, redrawn only when the map moves
  let W = innerWidth, H = innerHeight, dpr = 1, hidden = new Set(), dirty = true;
  let moved = false, wait = false; // the map has moved since it was last drawn; the next animation frame has nothing to draw

  // Keep the whole system clear of the panel and the credit line.
  const FULL = [[-122.53, 37.35], [-121.74, 38.045]];
  const side = document.getElementById('side'), folded = () => side.classList.contains('linesFolded') && side.classList.contains('stopFolded');
  const inset = edge => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--' + edge)) || 0;
  const room = () => {
    const r = clear();
    for (const edge of ['top', 'left', 'right']) r[edge] += inset(edge);
    if (innerWidth > 700 || folded()) r.bottom += inset('bottom'); // otherwise the panel's height has it
    return r;
  };
  const clear = () => folded() ? { left: innerWidth > 700 ? 60 : 44, right: innerWidth > 700 ? 72 : 66, top: innerWidth > 700 ? 24 : 72, bottom: innerWidth > 700 ? 44 : 132 } : innerWidth > 700 ? { left: 396, right: 72, top: 24, bottom: innerHeight > 500 ? 44 : 72 } : { left: 44, right: 66, top: 80, bottom: (side.classList.contains('linesFolded') && !side.classList.contains('hasStation') ? side.offsetHeight : Math.round(innerHeight * 0.46)) + 22 };

  // ---- streets and hills are asked for until they come. MapLibre asks only once, so a short loss of signal left holes
  // until the page was reloaded, or no streets at all if it came at the start. Here a request that fails, or that gets
  // nowhere, is made again after a while, and at once when the signal comes back.
  const hurry = new Set(); // what to do when it does
  addEventListener('online', () => hurry.forEach(go => go()));
  async function untilItComes(ask, signal) {
    for (let n = 1; ; n++) {
      if (signal) signal.throwIfAborted();
      const one = new AbortController(), stop = () => one.abort(), late = setTimeout(stop, Math.min(60, 15 * n) * 1000);
      if (signal) signal.addEventListener('abort', stop);
      hurry.add(stop);
      try { return await ask(one.signal); } catch (e) {
        // The rest won't get better by asking again: a file that isn't there, or one that pmtiles has to read afresh.
        if (e instanceof pmtiles.EtagMismatch || /response code: 4(?!08|29)/.test(e.message)) throw e;
        if (n === 1 && !(signal && signal.aborted)) console.warn('Map: asking again for a part that did not come:', e.message || e);
      } finally {
        clearTimeout(late); hurry.delete(stop);
        if (signal) signal.removeEventListener('abort', stop);
      }
      await new Promise(done => {
        const go = () => { clearTimeout(wait); hurry.delete(go); if (signal) signal.removeEventListener('abort', go); done(); };
        const wait = setTimeout(go, Math.min(30, 2 ** (n - 1)) * 1000);
        hurry.add(go);
        if (signal) signal.addEventListener('abort', go);
      });
    }
  }
  const streets = new pmtiles.FetchSource(new URL('data/bay.pmtiles', location.href).href), protocol = new pmtiles.Protocol();
  protocol.add(new pmtiles.PMTiles({
    getKey: () => streets.getKey(),
    getBytes: (from, length, signal, etag) => untilItComes(s => streets.getBytes(from, length, s, etag), signal),
  }));
  maplibregl.addProtocol('pmtiles', protocol.tile);
  maplibregl.addProtocol('patient', ({ url }, stop) => untilItComes(async signal => {
    const r = await fetch(url.slice('patient://'.length), { signal });
    if (!r.ok) throw new Error('Bad response code: ' + r.status);
    return { data: await r.arrayBuffer() };
  }, stop.signal));
  const map = new maplibregl.Map({
    container: 'map', style: style(), bounds: FULL, fitBoundsOptions: { padding: room() }, minZoom: 7, maxZoom: 17,
    maxBounds: [[-126, 36.38], [-120.56, 38.93]], attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, fadeDuration: 150,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.on('error', e => console.warn('Map:', e.error && e.error.message));
  map.on('move', () => { dirty = moved = wait = true; });
  night.addEventListener('change', () => { map.setStyle(style()); dirty = true; });
  // Text drawn before the fonts arrive has to be drawn again.
  Promise.all(['500 12px "Barlow Semi Condensed"', '600 12px "Barlow Semi Condensed"', '500 12px Barlow'].map(f => document.fonts.load(f)))
    .then(() => { map.setStyle(style(), { diff: false }); dirty = true; }).catch(() => {});

  function resize() {
    dpr = Math.min(3, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    for (const c of [live, still]) { c.width = W * dpr; c.height = H * dpr; }
    dirty = true; wait = false; // the canvas is now empty, so draw at once
  }
  addEventListener('resize', resize);
  resize();

  // ---- lines and labels
  const stationLL = {};
  for (const id in S.stations) stationLL[id] = lngLat(S.stations[id][1], S.stations[id][2]);
  let at = {}; // station positions on screen
  let width = 3, pxPerMetre = 0.01;

  function project() {
    width = Math.max(4.4, Math.min(10, 4.4 + (map.getZoom() - 9) * 1.1));
    pxPerMetre = (512 * 2 ** map.getZoom()) / (2 * Math.PI * R * K);
    const alone = Object.keys(paths).filter(c => !hidden.has(c)).length === 1; // a line on its own runs down the middle of the track
    for (const c in paths) {
      const { pts } = paths[c];
      for (const p of pts) { const q = map.project(p.ll); p.px = q.x; p.py = q.y; }
      pts.forEach((p, i) => {
        // Direction over a few pixels, so that tiny bends do not make the offset lines jagged.
        let a = i, b = i;
        while (a > 0 && Math.hypot(p.px - pts[a].px, p.py - pts[a].py) < 5) a--;
        while (b < pts.length - 1 && Math.hypot(p.px - pts[b].px, p.py - pts[b].py) < 5) b++;
        const dx = pts[b].px - pts[a].px, dy = pts[b].py - pts[a].py, l = Math.hypot(dx, dy) || 1, o = alone ? 0 : p.o * (width + 1.2);
        p.sx = p.px - (dy / l) * o; p.sy = p.py + (dx / l) * o;
      });
    }
    at = {};
    for (const id in stationLL) {
      const q = map.project(stationLL[id]), on = [];
      for (const c in S.lines) { if (hidden.has(c)) continue; const i = S.lines[c].indexOf(id); if (i >= 0) on.push(place(c, i, i, 0)); }
      if (!on.length) continue; // only stations on the lines shown
      let ends = [on[0], on[0]], far = -1;
      for (const a of on) for (const b of on) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d > far) { far = d; ends = [a, b]; } }
      at[id] = { x: q.x, y: q.y, ends };
    }
  }

  function drawStill() {
    project();
    const p = pal(), w = width;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineJoin = g.lineCap = 'round';
    const pass = (extra, color) => {
      for (const c in paths) {
        if (hidden.has(c)) continue;
        g.beginPath();
        paths[c].pts.forEach((q, i) => g[i ? 'lineTo' : 'moveTo'](q.sx, q.sy));
        g.strokeStyle = color[c] || color; g.lineWidth = w + extra; g.stroke();
      }
    };
    // Hollow lines, so that the solid trains stand out on them.
    pass(3.4, p.gap); pass(0.8, EDGES); pass(0, COLORS); pass(-w * 0.3 - 1.4, p.gap);

    // A white bar across every line that stops there, as on BART's map.
    const r = Math.max(4.2, w * 0.95);
    for (const [extra, color] of [[2.6, '#22333a'], [0, '#ffffff']]) for (const id in at) {
      const [a, b] = at[id].ends;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x + 0.01, b.y); g.lineWidth = r + extra; g.strokeStyle = color; g.stroke();
    }
    labels(p, w, r);
    dirty = false;
  }

  const MOVED = { 'San Francisco': [-122.485, 37.757], Oakland: [-122.212, 37.807], Berkeley: [-122.243, 37.885], Richmond: [-122.327, 37.965], 'San Jose': [-121.89, 37.325], Concord: [-121.985, 37.962], Fremont: [-122.01, 37.53], Antioch: [-121.8, 37.975], 'Walnut Creek': [-122.03, 37.888], Hayward: [-122.11, 37.652], 'Daly City': [-122.49, 37.688], Pleasanton: [-121.872, 37.662] };
  const TOWNS = window.PLACES.map(([n, x, y, z]) => ({ n, z, ll: MOVED[n] && z < 12 ? MOVED[n] : [x, y] }));
  const SEA = [['San Francisco Bay', -122.29, 37.68], ['San Pablo Bay', -122.4, 38.055], ['Pacific Ocean', -122.64, 37.7]];
  // Ends and junctions first, so that they win when space is short.
  const FIRST = ['SFIA', 'RICH', 'ANTC', 'BERY', 'DUBL', 'MLBR', 'EMBR', 'OAKL', 'DALY', 'MCAR', 'BAYF', 'WOAK', 'COLS', 'CONC', 'FRMT'];
  const REST = ['19TH', '12TH'];
  const ORDERED = [...FIRST, ...REST, ...Object.keys(S.stations).filter(s => !FIRST.includes(s) && !REST.includes(s))];

  // A name keeps its place beside the station while the map moves, unless another place is this much better: 4 is 16 pixels of track.
  const STAY = 4;
  let kept = {};

  function labels(p, w, r) {
    const boxes = [], hits = (x, y, bw, bh) => boxes.some(b => x < b[2] && x + bw > b[0] && y < b[3] && y + bh > b[1]);
    // Labels keep off the tracks where they can. This measures the track under a label by its length, which changes
    // smoothly. Counting squares of the screen that hold track made names jump from side to side as the map moved.
    const tracks = Object.keys(paths).filter(c => !hidden.has(c)).map(c => paths[c].pts);
    // The stretches of track in or around a box, to measure several places near one station.
    const tracksIn = (x, y, x2, y2) => {
      const found = [];
      for (const pts of tracks) for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        if ((a.sx > x || b.sx > x) && (a.sx < x2 || b.sx < x2) && (a.sy > y || b.sy > y) && (a.sy < y2 || b.sy < y2)) found.push([a.sx, a.sy, b.sx - a.sx, b.sy - a.sy]);
      }
      return found;
    };
    const onTrack = (near, x, y, bw, bh) => {
      let sum = 0;
      for (const [ax, ay, dx, dy] of near) {
        let from = 0, to = 1; // the part of the stretch inside the box
        for (const [d, low, high] of [[dx, x - ax, x + bw - ax], [dy, y - ay, y + bh - ay]]) {
          if (d) { from = Math.max(from, Math.min(low / d, high / d)); to = Math.min(to, Math.max(low / d, high / d)); } else if (low > 0 || high < 0) to = 0;
        }
        if (to > from) sum += (to - from) * Math.hypot(dx, dy);
      }
      return sum;
    };
    for (const id in at) for (const e of at[id].ends) boxes.push([e.x - r / 2 - 1, e.y - r / 2 - 1, e.x + r / 2 + 1, e.y + r / 2 + 1]);
    const fit = document.getElementById('fit').parentElement.getBoundingClientRect();
    boxes.push([fit.left - 4, fit.top - 4, fit.right + 4, fit.bottom + 4]);
    const zoom = map.getZoom();
    g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.font = `600 ${zoom > 11 ? 15 : 14}px "Barlow Semi Condensed",sans-serif`;
    for (const id of ORDERED) {
      const first = FIRST.includes(id);
      if (zoom < 8.8 && !first) continue;
      const s = at[id];
      if (!s) continue;
      const t = SHORT[id] || S.stations[id][0], tw = g.measureText(t).width;
      const x0 = Math.min(s.ends[0].x, s.ends[1].x), x1 = Math.max(s.ends[0].x, s.ends[1].x), y0 = Math.min(s.ends[0].y, s.ends[1].y), y1 = Math.max(s.ends[0].y, s.ends[1].y), o = r / 2 + 5, my = (y0 + y1) / 2 - 8;
      const near = tracksIn(x0 - o - tw, y0 - o - 18, x1 + o + tw, y1 + o + 18);
      // Stations off the screen get a place too, so that names on it don't move over when they come into view.
      // Just off the screen a name stays put, because part of it can still be seen.
      const inside = s.x > 0 && s.x < W, stay = !inside && s.x > -100 && s.x < W + 100 ? 99 : STAY;
      let best = null, bc = 9, old = null, oc = 9 + stay;
      for (const [i, [k, lx, ly]] of [[0, x1 + o, my], [0.5, x0 - o - tw, my], [1, x1 + o, y1 + 2], [1, x1 + o, y0 - 18], [1, x0 - o - tw, y1 + 2], [1, x0 - o - tw, y0 - 18], [1.5, (x0 + x1 - tw) / 2, y0 - o - 16], [1.5, (x0 + x1 - tw) / 2, y1 + o]].entries()) {
        const edge = Math.min(lx, W - lx - tw); // room left between the name and the side of the screen
        if (hits(lx, ly, tw, 16) || (inside && edge < 4)) continue;
        // Near the edge, go straight to the side with room, not by way of a place that is soon cut off too.
        const cost = k + onTrack(near, lx, ly + 2, tw, 12) / 4 + (inside && edge < tw && i !== kept[id] ? 6 : 0);
        if (cost < bc) { bc = cost; best = [lx, ly, i]; }
        if (i === kept[id] && cost < oc) { oc = cost; old = [lx, ly, i]; }
      }
      if (old && oc <= bc + stay) best = old;
      if (!best) continue;
      kept[id] = best[2];
      boxes.push([best[0] - 3, best[1], best[0] + tw + 3, best[1] + 16]);
      g.lineWidth = 4; g.strokeStyle = p.gap; g.strokeText(t, best[0], best[1] + 8);
      g.fillStyle = p.ink; g.fillText(t, best[0], best[1] + 8);
    }
    g.textAlign = 'center';
    const text = (t, ll, color, halo) => {
      const q = map.project(ll), tw = g.measureText(t).width;
      if (q.x < -40 || q.x > W + 40 || q.y < -10 || q.y > H + 10 || hits(q.x - tw / 2 - 4, q.y - 9, tw + 8, 18) || tracksIn(q.x - tw / 2, q.y - 8, q.x + tw / 2, q.y + 8).length) return;
      boxes.push([q.x - tw / 2 - 8, q.y - 11, q.x + tw / 2 + 8, q.y + 11]);
      if (halo) { g.lineWidth = 3; g.strokeStyle = p.halo; g.strokeText(t, q.x, q.y); }
      g.fillStyle = color; g.fillText(t, q.x, q.y);
    };
    g.font = 'italic 500 16px Barlow,sans-serif';
    if (zoom < 12) for (const s of SEA) text(s[0], [s[1], s[2]], p.sea);
    for (const t of TOWNS) {
      if (zoom < t.z + (t.z > 8 ? 1 : 0)) continue;
      g.font = `500 ${t.z <= 6 ? 17 : t.z <= 9 ? 14 : 13}px Barlow,sans-serif`;
      text(t.n, t.ll, p.town, true);
    }
    g.textAlign = 'left';
  }

  // ---- trains
  // Screen position and heading between stations a and b (positions along the line), f of the way.
  const distance = (color, a, b, f) => { const { at: d } = paths[color]; return d[a] + (d[b] - d[a]) * f; };
  const place = (color, a, b, f) => along(color, distance(color, a, b, f), b < a);
  function along(color, d, back) {
    const { pts } = paths[color];
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const q = (lo + hi) >> 1; if (pts[q].d <= d) lo = q; else hi = q; }
    const p = pts[lo], q = pts[hi], u = (d - p.d) / (q.d - p.d || 1);
    // Heading over a short stretch of track, so that trains turn smoothly.
    const i = Math.max(0, lo - 1), j = Math.min(pts.length - 1, hi + 1);
    return { d, back, x: p.sx + (q.sx - p.sx) * u, y: p.sy + (q.sy - p.sy) * u, angle: Math.atan2(pts[j].sy - pts[i].sy, pts[j].sx - pts[i].sx) + (back ? Math.PI : 0) };
  }

  function begin() { if (dirty) drawStill(); }
  function drawTrains(list, selected, station) {
    h.setTransform(1, 0, 0, 1, 0, 0);
    h.clearRect(0, 0, live.width, live.height);
    h.drawImage(still, 0, 0);
    h.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ink = pal().ink;
    if (station && at[station]) { const [a, b] = at[station].ends; h.beginPath(); h.arc((a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(a.x - b.x, a.y - b.y) / 2 + width + 8, 0, 7); h.lineWidth = 3; h.strokeStyle = ink; h.stroke(); }
    // Zoomed out, a train is a small dart. Zoomed in, it is drawn along the track at its real length.
    const z = size();
    for (const t of list) {
      if (t.x < -200 || t.x > W + 200 || t.y < -200 || t.y > H + 200) continue;
      const long = t.metres * pxPerMetre;
      if (t.id === selected) { h.beginPath(); h.arc(t.x, t.y, 7 * z + 7, 0, 7); h.globalAlpha = 0.18; h.fillStyle = ink; h.fill(); h.globalAlpha = 1; h.lineWidth = 2; h.strokeStyle = ink; h.stroke(); }
      h.lineJoin = 'round'; h.lineCap = 'butt';
      h.beginPath();
      // Solid towards the start of the line, white in the middle towards the end, as in the legend.
      const body = long > 13 * z, edge = 1.3 * z;
      if (body) outline(t, long, 3.6 * z); else shape(t, z, t.back ? SOLID : OPEN);
      h.lineWidth = 4; h.strokeStyle = '#fff'; h.stroke();
      h.lineWidth = 2.2; h.strokeStyle = '#11252a'; h.stroke();
      h.fillStyle = COLORS[t.color]; h.fill();
      if (t.back) continue;
      h.beginPath();
      if (body) outline(t, long - 3 * edge, 3.6 * z - edge); else shape(t, z, CENTER);
      h.fillStyle = '#fff'; h.fill();
    }
  }
  const size = () => { const zoom = map.getZoom(); return zoom < 8.6 ? Math.max(0.8, 1 - (8.6 - zoom) * 0.25) : Math.max(1, Math.min(1.7, 1 + (zoom - 9.8) * 0.28)); };
  // Trains keep to the right of their line, so two that pass each other can both be seen.
  const beside = p => { const o = 3.8 * size(); return { ...p, x: p.x - Math.sin(p.angle) * o, y: p.y + Math.cos(p.angle) * o }; };
  // Arrows, pointing right. The white center is the open arrow drawn in by the width of its colored edge.
  const SOLID = [[7, 0], [-5, 4.2], [-2.8, 0], [-5, -4.2]];
  const OPEN = [[7.8, 0], [-5, 5.1], [-5, -5.1]], CENTER = OPEN.map(([x, y]) => [-1.5 + (x + 1.5) * 0.62, y * 0.62]);
  function shape(t, z, points) {
    const c = Math.cos(t.angle) * z, s = Math.sin(t.angle) * z;
    points.forEach(([x, y], i) => h[i ? 'lineTo' : 'moveTo'](t.x + x * c - y * s, t.y + x * s + y * c));
    h.closePath();
  }
  // Both sides of the train, following the curve of the track, with a pointed front.
  function outline(t, long, half) {
    const nose = half * 2, metres = long / pxPerMetre, end = paths[t.color].pts.at(-1).d;
    const mid = Math.max(metres / 2, Math.min(end - metres / 2, t.d)), way = t.back ? -1 : 1;
    const left = [], right = [], n = Math.max(2, Math.ceil(long / 8));
    for (let i = 0; i <= n; i++) {
      const p = beside(along(t.color, mid + way * (-metres / 2 + ((metres - nose / pxPerMetre) * i) / n), t.back));
      const x = -Math.sin(p.angle) * half, y = Math.cos(p.angle) * half;
      left.push([p.x + x, p.y + y]); right.push([p.x - x, p.y - y]);
    }
    const tip = beside(along(t.color, mid + (way * metres) / 2, t.back));
    [...left, [tip.x, tip.y], ...right.reverse()].forEach(([x, y], i) => h[i ? 'lineTo' : 'moveTo'](x, y));
    h.closePath();
  }

  document.getElementById('in').onclick = () => map.zoomIn();
  document.getElementById('out').onclick = () => map.zoomOut();
  document.getElementById('fit').onclick = () => window.BartMap.fit();

  const SHORT = { SFIA: 'SFO Airport', OAKL: 'OAK Airport', BERY: 'Berryessa', '12TH': '12th St', '19TH': '19th St', '16TH': '16th St Mission', '24TH': '24th St Mission', CIVC: 'Civic Center', PHIL: 'Pleasant Hill', NCON: 'North Concord', PITT: 'Pittsburg/Bay Point', DUBL: 'Dublin/Pleasanton', WDUB: 'West Dublin', WARM: 'Warm Springs', MONT: 'Montgomery', POWL: 'Powell', SSAN: 'South SF', DBRK: 'Downtown Berkeley', DELN: 'El Cerrito del Norte' };

  const STATION_ZOOM = 12; // how close the map gets to a chosen station: 1 more is twice as close

  window.BartMap = {
    SHORT, map, begin,
    // Draw right after the streets while the map moves, so that both reach the screen together. An animation frame
    // alone runs before MapLibre moves the map, which leaves the lines one step behind.
    onMoved: fn => map.on('render', () => { if (moved) { moved = false; wait = true; fn(); } }),
    // Whether this animation frame should leave the drawing to onMoved. Never twice in a row without a move.
    waits: () => { const w = wait; wait = false; return w; },
    // Whether the lines have to be drawn again, and otherwise how long (ms) the trains can wait: until the fastest
    // (80 mph, 36 metres a second) has moved a quarter of a pixel, but at most a quarter of a second.
    changed: () => dirty,
    pause: () => Math.max(15, Math.min(250, 250 / (36 * pxPerMetre))),
    fit: options => map.fitBounds(FULL, { padding: room(), ...options }), drawTrains, place, beside, distance,
    setHidden: s => { hidden = s; kept = {}; dirty = true; },
    onClick: fn => map.on('click', e => fn(e.point.x, e.point.y)),
    onHover: fn => map.on('mousemove', e => { map.getCanvas().style.cursor = fn(e.point.x, e.point.y) ? 'pointer' : ''; }),
    // Bring a station into the clear part of the map, with the stops around it.
    goTo(id, options) {
      const [x, y] = stationLL[id], d = 1e-5;
      map.fitBounds([[x - d, y - d], [x + d, y + d]], { padding: room(), maxZoom: Math.max(STATION_ZOOM, map.getZoom()), duration: 1200, ...options });
    },
    // The station nearest to a place, with the distance in metres.
    nearest(lng, lat) {
      let best = null;
      for (const id in stationLL) {
        const [x, y] = stationLL[id], d = Math.hypot((x - lng) * Math.cos((lat * Math.PI) / 180), y - lat) * 111320;
        if (!best || d < best.metres) best = { id, metres: d };
      }
      return best;
    },
    stationAt(x, y) {
      let best = null, bd = 15;
      for (const id in at) for (const e of at[id].ends) { const d = Math.hypot(e.x - x, e.y - y); if (d < bd) { bd = d; best = id; } }
      return best;
    },
  };
})();
