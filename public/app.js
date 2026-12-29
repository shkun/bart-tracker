// Fetches live departures, runs the animation and handles the panel.
(function () {
  const M = window.BartMap, S = window.SCHEDULE, model = window.Trains.create(S), R = window.RideBack.create(S, model);
  const $ = id => document.getElementById(id);
  const NAMES = { YELLOW: 'Yellow', ORANGE: 'Orange', GREEN: 'Green', RED: 'Red', BLUE: 'Blue', GREY: 'Airport connector' };
  // The public site is on https and reads the shared feed in config.js. Run locally, server.js answers.
  // Never ask BART from here: that would be one request per visitor.
  const FEED = location.protocol === 'https:' && window.BART_FEED || 'api/etd';
  const POLL = 20e3, STALE = 180e3;
  const LAG = 60e3; // BART's answers are normally under half a minute old when they reach the feed
  // Where each line's trains are headed, towards the start (solid) and the end (white center) of the line.
  const ENDS = { RED: ['Richmond', 'Millbrae'], YELLOW: ['Antioch', 'SFO / Millbrae'], ORANGE: ['Richmond', 'Berryessa'], GREEN: ['Berryessa', 'Daly City'], BLUE: ['Dublin', 'Daly City'], GREY: ['Coliseum', 'OAK Airport'] };
  const CAR = 21.3; // metres
  const label = id => M.SHORT[id] || (S.stations[id] || [id])[0];
  const clock = ms => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

  let hidden = new Set(), trains = [], boards = null, liveAt = 0, tried = false;
  const pick = { train: null, station: null };
  const TABS = { board: 'tabBoard', ride: 'tabRide', leave: 'tabLeave' }; // the station card's sections and their buttons
  let tab = 'board', view, ride, leave; // the open one, and what shows Ride back, its reminder and Time to leave
  try { const t = localStorage.getItem('tab'); if (t in TABS) tab = t; } catch { /* no storage */ }
  let shown = [];
  try { hidden = new Set(JSON.parse(localStorage.getItem('hiddenLines')) || []); } catch { /* no storage */ }
  M.setHidden(hidden);

  // ---- data
  async function get(url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(12e3), cache: 'no-store' });
    if (!r.ok) throw new Error(url.split('?')[0] + ' answered ' + r.status);
    const j = await r.json();
    if (!j.root || !j.root.station) throw new Error('No departures in the answer');
    return j;
  }
  async function poll() {
    try {
      const j = await get(FEED);
      const now = Date.now(), said = model.saidAt(j);
      let t = now - (j.ageMs || 0);
      // After the last train BART keeps repeating its last answer. Count such an answer from the time BART wrote on
      // it, and only once, so that its trains don't stay on the map as live.
      if (said && t - said > LAG) {
        if (liveAt >= said) throw new Error('BART has sent nothing new since ' + clock(said));
        t = said;
      }
      boards = model.parseEtd(j);
      R.update(boards, t);
      leave.update(t); ride.update(t);
      const was = isLive() ? trains.filter(x => x.source === 'live') : [];
      liveAt = t;
      trains = model.merge(was, model.fromBoards(boards, t), now);
    } catch (e) { console.warn('Live departures are unavailable:', e.message || e); }
    tried = true;
    panel();
  }
  const isLive = () => Date.now() - liveAt < STALE;

  function current(now) {
    if (isLive()) return trains.filter(t => (now - (t.show ?? t.T)) / 1000 <= t.arr[t.arr.length - 1] + 20).concat(model.timetable(now, 'GREY'));
    return tried ? model.timetable(now) : [];
  }

  // ---- animation
  // Draw only as often as something moves: seen from far away, a train takes seconds to move one pixel.
  let last = 0, marked = '';
  function frame(ts) {
    requestAnimationFrame(frame);
    const mark = pick.train + ' ' + pick.station;
    if (M.waits() || !(M.changed() || mark !== marked || ts - last >= M.pause())) return;
    marked = mark;
    draw(ts);
  }
  function draw(ts) {
    const dt = Math.max(0, Math.min(1, (ts - last) / 1000)), now = Date.now();
    last = ts;
    for (const t of trains) if (t.show != null) model.correct(t, dt, now);
    M.begin();
    shown = current(now).filter(t => !hidden.has(t.color)).map(t => {
      const l = model.locate(t, now);
      // Standing at the end of the line: face the way it came in.
      const end = l.a === l.b, n = t.stops.length;
      const p = M.beside(end ? M.place(t.color, t.stops[n - 2], l.a, 1) : M.place(t.color, l.a, l.b, l.f));
      return { ...p, id: t.id, color: t.color, metres: (t.length || (t.color === 'GREY' ? 2 : 8)) * CAR, t };
    });
    M.drawTrains(shown, pick.train, pick.station);
  }
  M.onMoved(() => draw(performance.now()));

  // ---- panel
  const el = (tag, text, attrs = {}) => { const e = document.createElement(tag); if (text != null) e.textContent = text; for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const ways = {}, rows = {}; // for each line, its two direction bubbles and its buttons
  const only = c => !hidden.has(c) && hidden.size === Object.keys(S.lines).length - 1;
  function setLines(next) {
    hidden = next;
    try { localStorage.setItem('hiddenLines', JSON.stringify([...hidden])); } catch { /* no storage */ }
    M.setHidden(hidden);
    if (pick.train) { const t = shown.find(x => x.id === pick.train); if (!t || hidden.has(t.color)) pick.train = null; }
    lineButtons(); panel();
  }
  function lineButtons() {
    for (const c in rows) {
      const { row, toggle, solo } = rows[c], on = only(c);
      row.classList.toggle('off', hidden.has(c));
      toggle.setAttribute('aria-pressed', !hidden.has(c));
      solo.setAttribute('aria-pressed', on);
      solo.textContent = on ? 'Show all' : 'Only';
      solo.setAttribute('aria-label', on ? 'Show all lines' : `Show only ${NAMES[c]}`);
    }
  }
  for (const c in S.lines) {
    const row = el('div', null, { class: 'line', 'data-c': c });
    const toggle = el('button', null, { class: 'toggle', 'data-line': c, title: 'Show or hide this line' });
    toggle.append(el('i'), el('span', NAMES[c]));
    toggle.onclick = () => { const next = new Set(hidden); if (!next.delete(c)) next.add(c); setLines(next); };
    const solo = el('button', 'Only', { class: 'solo', 'data-only': c });
    solo.onclick = () => setLines(new Set(only(c) ? [] : Object.keys(S.lines).filter(x => x !== c)));
    ways[c] = ['solid', 'open'].map(look => el('span', null, { class: 'way ' + look, role: 'img' }));
    row.append(toggle, solo, ...ways[c]);
    const key = el('div', null, { 'data-c': c });
    ENDS[c].forEach((name, end) => { const s = el('span'); s.append(el('i', null, { class: end ? 'open' : 'solid' }), name); key.append(s); });
    $('key').append(key);
    rows[c] = { row, toggle, solo };
    $('lines').append(row);
  }
  lineButtons();

  // Each section folds away to one line of the same width, for a clear view of the map.
  // The lines start folded, the station open. After that, each opens the way it was left.
  const FOLDS = { linesFolded: ['fold', 'the lines', true], stopFolded: ['foldStop', 'the station', false] };
  const isFolded = key => $('side').classList.contains(key);
  function fold(key, on) {
    const [id, what] = FOLDS[key];
    $('side').classList.toggle(key, on);
    $(id).setAttribute('aria-expanded', !on);
    $(id).title = (on ? 'Show ' : 'Hide ') + what;
    $(id).setAttribute('aria-label', $(id).title);
  }
  for (const key in FOLDS) {
    let saved = null;
    try { saved = localStorage.getItem(key); } catch { /* no storage */ }
    fold(key, saved ? saved === '1' : FOLDS[key][2]);
    $(FOLDS[key][0]).onclick = () => {
      keepFold(key, !isFolded(key)); panel(); lower();
    };
  }
  function keepFold(key, on) {
    fold(key, on);
    try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* no storage */ }
  }

  for (const id of Object.keys(S.stations).sort((a, b) => label(a).localeCompare(label(b), 'en', { numeric: true }))) $('station').append(el('option', label(id), { value: id }));
  // The station is remembered on this device, and the map moves to it.
  try { const id = localStorage.getItem('station'); if (id in S.stations) pick.station = id; } catch { /* no storage */ }
  function setStation(id) {
    pick.station = id;
    try { localStorage.setItem('station', id || ''); } catch { /* no storage */ }
    panel();
    if (id) M.goTo(id);
  }
  $('station').onchange = e => { where(''); setStation(e.target.value || null); };
  $('clear').onclick = () => { where(''); setStation(null); $('station').focus(); };

  // ---- location: only used here in the page, to pick the nearest station
  function where(text) { $('where').textContent = text; $('where').hidden = !text; }
  $('locate').hidden = !window.isSecureContext || !navigator.geolocation; // browsers share it only with https pages and localhost
  $('locate').onclick = () => {
    where('Finding your station');
    navigator.geolocation.getCurrentPosition(p => {
      const { longitude, latitude, accuracy } = p.coords, n = M.nearest(longitude, latitude), miles = n.metres / 1609.34;
      if (miles > 60) return where('You seem to be far from BART. Choose a station from the list.');
      where(`${label(n.id)} looks nearest, ${miles < 0.1 ? 'right where you are' : 'about ' + miles.toFixed(1) + ' miles away'}. ${accuracy > 400 ? 'Your location is rough here, so check' : 'Change it'} if that's wrong.`);
      setStation(n.id);
    }, e => where(e.code === 1 ? 'Location is turned off for this page. Choose your station from the list.' : "Couldn't find your location. Choose your station from the list."), { enableHighAccuracy: true, timeout: 12e3, maximumAge: 60e3 });
  };
  function setTab(next, focus) {
    tab = next;
    try { localStorage.setItem('tab', tab); } catch { /* no storage */ }
    panel();
    if (focus) $(TABS[tab]).focus();
  }
  for (const t in TABS) $(TABS[t]).onclick = () => setTab(t);
  $('tabs').onkeydown = e => { const all = Object.keys(TABS), by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) setTab(all[(all.indexOf(tab) + by + all.length) % all.length], true); };

  // Estimated speed now: how far the train moves in the next second.
  function speed(t, now) {
    const at = l => M.distance(t.color, l.a, l.b, l.f);
    return Math.round(Math.abs(at(model.locate(t, now + 1000 * (t.pace ?? 1))) - at(model.locate(t, now))) * 2.23694 / 5) * 5;
  }
  const cars = n => n + (n === 1 ? ' car' : ' cars');
  const mins = ms => { const m = Math.max(0, Math.round((ms - Date.now()) / 60e3)); return m ? m + ' min' : 'now'; };
  function panel() {
    const now = Date.now(), list = current(now), live = isLive();
    for (const c in S.lines) ways[c].forEach((b, end) => {
      const n = list.filter(t => t.color === c && (t.stops[1] > t.stops[0] ? 1 : 0) === end).length;
      if (b.textContent === String(n)) return;
      b.textContent = n;
      b.classList.toggle('none', !n);
      b.title = `${n} ${n === 1 ? 'train' : 'trains'} to ${ENDS[c][end]}`;
      b.setAttribute('aria-label', b.title);
    });
    $('dot').className = live ? 'live' : tried ? 'timetable' : '';
    const n = list.length, next = n ? null : model.nextStart(now);
    let text = 'Connecting to BART';
    if (live || tried) text = n ? `${n} ${n === 1 ? 'train' : 'trains'}, ${live ? 'live from BART at ' + clock(liveAt) : 'from the timetable. ' + (navigator.onLine === false ? "You're offline" : 'Live data is unavailable')}` : 'No trains are running' + (next ? `. The first leaves at ${clock(next)}` : '');
    if (!live && tried && now > Date.UTC(model.lastDate.slice(0, 4), model.lastDate.slice(4, 6) - 1, +model.lastDate.slice(6) + 2)) text += '. The saved timetable has expired';
    if ($('statusText').textContent !== text) $('statusText').textContent = text;
    trainCard(list, now);
    stationCard(now, live, n);
    $('side').classList.toggle('hasTrain', !!pick.train);
    $('side').classList.toggle('hasStation', !!pick.station);
  }
  // The same bubble as in the legend: solid towards the start of the line, white in the middle towards the end.
  const bubble = (color, end) => el('i', null, { class: 'dot ' + (end ? 'open' : 'solid'), 'data-c': color });
  const row = (what, when) => { const li = el('li'), a = el('span'); a.append(...what); li.append(a, el('span', when)); return li; };

  let carded = '';
  function trainCard(list, now) {
    const box = $('train'), t = list.find(x => x.id === pick.train);
    if (!t) { pick.train = null; box.hidden = true; carded = $('trainSaid').textContent = ''; return; }
    const head = el('header'), close = el('button', '×', { id: 'close', 'aria-label': 'Close' }), h2 = el('h2'), ol = el('ol');
    close.onclick = () => { pick.train = null; panel(); };
    h2.append(bubble(t.color, t.stops[1] > t.stops[0]), 'To ' + (t.destName || label(t.dest)));
    const bits = [NAMES[t.color] + (t.color === 'GREY' ? '' : ' line')];
    if (t.length) bits.push(cars(t.length));
    if (t.source === 'live') bits.push(t.delay >= 60 ? Math.round(t.delay / 60) + ' min late' : 'on time'); else bits.push('timetable position');
    const l = model.locate(t, now), mph = speed(t, now), name = i => label(S.lines[t.color][i]);
    head.append(h2, close, el('p', bits.join(', ')), el('p', l.stopped ? (l.a === l.b ? 'Arrived at ' : 'Stopped at ') + name(l.a) : `About ${mph} mph, ${name(l.a)} to ${name(l.b)}`, { class: 'speed' }));
    for (const s of model.ahead(t, now)) ol.append(row([label(s.station)], mins(s.due)));
    // Screen readers hear which train it is, not its speed and minutes each time they change.
    const said = `${h2.textContent}, ${bits.join(', ')}`;
    if ($('trainSaid').textContent !== said) $('trainSaid').textContent = said;
    box.hidden = false;
    // Only redraw when something changed.
    const next = el('div'); next.append(head, ol);
    if (next.innerHTML === carded) return;
    carded = next.innerHTML;
    const refocus = document.activeElement && document.activeElement.id === 'close';
    box.replaceChildren(head, ol);
    if (refocus) close.focus();
  }

  // ---- departures to one destination, on any line, remembered like the way home
  let towards = null, drawn = '';
  try { towards = localStorage.getItem('departuresTo') || null; } catch { /* no storage */ }
  function setTowards(dest) {
    towards = dest;
    try { localStorage.setItem('departuresTo', dest || ''); } catch { /* no storage */ }
    panel();
  }

  function stationCard(now, live, running) {
    const id = pick.station;
    $('station').value = id || '';
    $('clear').hidden = !id;
    ride.draw(now, live);
    leave.draw(id, id && tab === 'leave', now, live);
    $('stopName').textContent = isFolded('stopFolded') && (ride.headline() || leave.headline() || (id && label(id))) || 'Station';
    $('hint').hidden = !!id;
    // The line that says whether times are live is often out of view on a phone. No trains at night is not a fault.
    const stale = id && tried && !live && running ? "BART's live times aren't coming in." + (tab === 'board' ? " These are from the timetable, so delays don't show." : '') : '';
    if ($('stale').textContent !== stale) $('stale').textContent = stale;
    $('stale').hidden = !stale;
    $('tabs').hidden = !id;
    for (const t in TABS) { const on = t === tab, b = $(TABS[t]); $(t).hidden = !id || !on; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; }
    if (!$('ride').hidden) view.draw(id, now, live);
    if ($('board').hidden) return;
    const onBoard = live && boards[id] && boards[id].length;
    const all = onBoard ? boards[id].map(e => ({ ...e, minutes: e.leaving ? 0 : Math.max(0, Math.round(e.minutes - (now - liveAt) / 60e3)) })) : model.timetableBoard(id, now, 200);
    // One destination, if asked for and if it has trains now. Otherwise all, and the choice is kept for when it has some.
    const one = towards && all.some(e => e.dest === towards) ? towards : null;
    const endOf = e => { const at = model.pathIndex[e.color] || {}; return at[e.dest] > at[id] ? 1 : 0; };
    const list = one ? all.filter(e => e.dest === one) : all;
    const ol = el('ol'), seen = new Set();
    for (const e of list.slice(0, 12)) {
      const name = e.destName || label(e.dest), what = [bubble(e.color, endOf(e)), name];
      if (e.length) what.push(el('small', ' ' + cars(e.length)));
      const li = row(what, e.minutes ? e.minutes + ' min' : 'now');
      if (!one && !seen.has(e.dest)) { // the first train to each destination has the button
        seen.add(e.dest);
        const b = el('button', 'Only', { class: 'solo', type: 'button', 'aria-label': `Show only trains to ${name}` });
        b.onclick = () => setTowards(e.dest);
        li.lastChild.before(b);
      }
      ol.append(li);
    }
    const head = el('div', null, { class: 'boardHead' }), kind = onBoard ? 'Live departures' : 'Timetabled departures';
    if (one) {
      const b = el('button', 'Show all', { class: 'solo', type: 'button', 'aria-pressed': 'true' });
      b.onclick = () => setTowards(null);
      head.append(el('p', `${kind} to ${list[0].destName || label(one)}`), b);
    } else if (towards && list.length && model.timetableBoard(id, now, 200).some(e => e.dest === towards)) head.append(el('p', `No trains to ${label(towards)} listed right now, so these are all departures`));
    else head.append(el('p', list.length ? kind : 'No departures in the next 90 minutes'));
    // Only redraw when something changed, so a button isn't replaced while it is being pressed.
    const next = el('div'); next.append(head, ol);
    if (next.innerHTML === drawn) return;
    const held = $('board').contains(document.activeElement);
    drawn = next.innerHTML;
    $('board').replaceChildren(head, ol);
    if (held) { const b = $('board').querySelector('button'); if (b) b.focus({ preventScroll: true }); }
  }

  // ---- map
  M.onClick((x, y) => {
    const t = nearest(x, y), s = !t && M.stationAt(x, y);
    pick.train = t ? t.id : null;
    glide(rest(), () => setTall(false)); // whoever taps the map wants to see it
    if (s) { where(''); fold('stopFolded', false); return setStation(s); }
    panel();
    // On a phone the card opens over the lower part of the map. Keep what was tapped in view.
    const top = Math.max($('side').getBoundingClientRect().top, innerHeight * (1 - HALF));
    if (t && innerWidth <= 700 && y > top - 30) M.map.panBy([0, y - top / 2]);
  });
  M.onHover((x, y) => !!(nearest(x, y) || M.stationAt(x, y)));
  const nearest = (x, y) => {
    let best = null, bd = 17;
    for (const t of shown) { const d = Math.hypot(t.x - x, t.y - y); if (d < bd) { bd = d; best = t; } }
    return best;
  };
  addEventListener('keydown', e => { if (e.key === 'Escape') { if (pick.train) { pick.train = null; panel(); } else setStation(null); } });

  // ---- on a phone, a bar on top of the panel makes it larger or smaller, one step at a time:
  // both sections folded, then the station, up to HALF of the screen, then all there is, up to nearly the whole screen
  const HALF = 0.46; // as in style.css and map.js
  const side = $('side'), pull = $('pull');
  let from = null, pulled = false; // where a finger took hold of the bar, and whether it moved
  function setTall(on) { side.classList.toggle('tall', on); nameBar(); }
  const lower = () => { if (side.classList.contains('tall') && side.scrollHeight <= innerHeight * HALF) setTall(false); }; // a tall panel with nothing more to show
  const fitsNow = () => side.scrollHeight <= side.clientHeight + 1; // 1 for rounding
  // What the next step up or down does, or null if there is none.
  function step(up) {
    if (up) {
      if (!pick.train && isFolded('stopFolded')) return () => keepFold('stopFolded', false);
      if (!side.classList.contains('tall') && !fitsNow()) return () => setTall(true);
      return isFolded('linesFolded') ? () => { keepFold('linesFolded', false); setTall(true); } : null;
    }
    if (side.classList.contains('tall')) return () => setTall(false);
    if (pick.train) return () => { pick.train = null; };
    return isFolded('stopFolded') && isFolded('linesFolded') ? null : () => { keepFold('stopFolded', true); keepFold('linesFolded', true); };
  }
  // A tap makes a tall panel smaller and any other larger, if it can.
  const byTap = () => { const up = !side.classList.contains('tall') && step(true); return { up: !!up, go: up || step(false) }; };
  function nameBar() {
    const { up } = byTap(), name = up ? 'Show more of the panel' : 'Show less of the panel';
    if (pull.title === name) return;
    pull.title = name; pull.setAttribute('aria-label', name); pull.setAttribute('aria-expanded', !up);
  }
  // The height now, also halfway through a glide, which ends here.
  function rest() { const h = side.offsetHeight; for (const a of side.getAnimations()) a.cancel(); return h; }
  // Glide from one height to the next.
  function glide(start, change) {
    if (change) { change(); panel(); }
    nameBar();
    const end = side.offsetHeight;
    if (start !== end && innerWidth <= 700 && !matchMedia('(prefers-reduced-motion: reduce)').matches) side.animate([{ height: start + 'px', maxHeight: 'none' }, { height: end + 'px', maxHeight: 'none' }], { duration: 250, easing: 'ease-out' });
  }
  pull.onpointerdown = e => { from = { y: e.clientY, height: rest() }; side.style.height = from.height + 'px'; side.classList.add('pulling'); pulled = false; pull.setPointerCapture(e.pointerId); };
  pull.onpointermove = e => {
    if (!from) return;
    const up = from.y - e.clientY;
    if (!pulled && Math.abs(up) < 6) return;
    pulled = true;
    side.style.height = Math.max(80, from.height + up) + 'px';
  };
  const letGo = e => {
    if (!from) return;
    const up = from.y - e.clientY, start = side.offsetHeight;
    from = null;
    side.classList.remove('pulling'); side.style.height = '';
    if (pulled) glide(start, e.type === 'pointerup' && Math.abs(up) > 30 && step(up > 0));
  };
  pull.onpointerup = pull.onpointercancel = letGo;
  pull.onclick = () => { if (!pulled) { const start = rest(); glide(start, byTap().go); } pulled = false; };
  nameBar();

  // Whether the whole panel fits, with nothing to scroll. style.css then keeps a swipe on it from moving the page.
  // In the next frame, because an observer may not resize what it watches.
  const fits = new ResizeObserver(() => requestAnimationFrame(() => {
    if (from) return;
    side.classList.toggle('fits', fitsNow());
    lower();
    nameBar();
  }));
  for (const e of [$('side'), ...$('side').children]) fits.observe(e);

  // ---- credits: on a small screen they fold into a button after 5 seconds, or once the map is touched, as OpenStreetMap allows
  function setCredit(open) { $('credit').classList.toggle('small', !open); $('creditOpen').setAttribute('aria-expanded', open); }
  setCredit(true);
  const folding = setTimeout(() => setCredit(false), 5e3);
  $('creditOpen').onclick = () => { clearTimeout(folding); setCredit($('credit').classList.contains('small')); };
  M.map.on('click', () => setCredit(false));
  M.map.on('movestart', e => { if (e.originalEvent) setCredit(false); }); // by a finger, not by the page

  // ---- how it works
  const help = $('help');
  for (const id of ['helpOpen', 'helpLink']) $(id).onclick = () => { help.showModal(); $('helpText').scrollTop = 0; $('helpText').focus({ preventScroll: true }); };
  $('helpClose').onclick = () => help.close();
  help.onclick = e => { if (e.target === help) help.close(); }; // outside the text
  help.onkeydown = e => { if (e.key === 'Escape') e.stopPropagation(); }; // closes the guide, and leaves the station alone

  const tools = { el, bubble, label, clock, NAMES, ENDS, base: FEED.replace(/etd$/, ''), messages: window.Messages.create() };
  leave = window.LeaveView.create(S, model, R, tools);
  ride = window.GetOffView.create(S, model, R, { ...tools, arrived: leave.arrived });
  view = window.RideView.create(S, R, { ...tools, reminder: ride });
  view.onChange(panel); leave.onChange(panel); ride.onChange(panel);
  panel();
  if (pick.station) M.goTo(pick.station, { animate: false });
  else if (isFolded('linesFolded')) M.fit({ animate: false }); // there is more room for the map
  requestAnimationFrame(frame);
  // A page nobody is looking at doesn't ask, unless a reminder is waiting.
  poll(); setInterval(() => { if (!document.hidden || leave.waiting() || ride.waiting()) poll(); }, POLL);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  setInterval(panel, 2000);
})();
