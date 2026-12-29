// Works out where each train is. No DOM here, so tests can load it in Node.
//
// BART does not publish train GPS. A train is placed from time alone: we know how long
// each hop between stations takes (timetable) and how many minutes away the train is
// from its next station (BART's live departure estimates).
(function (root) {
  const DWELL = 20; // seconds shown stopped at a station when the timetable has no dwell

  function pacific(ms) {
    const p = {};
    for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms)) p[x.type] = x.value;
    return { date: p.year + p.month + p.day, secs: p.hour * 3600 + p.minute * 60 + +p.second, noon: Date.UTC(p.year, p.month - 1, p.day, 12) };
  }

  function create(S, nowMs = Date.now()) {
    const pathIndex = {};
    for (const c in S.lines) pathIndex[c] = Object.fromEntries(S.lines[c].map((s, i) => [s, i]));

    // Timetable patterns, with station names turned into positions along the line.
    const patterns = S.patterns.map(([color, dir, stops, t]) => {
      const arr = [], dep = [];
      stops.forEach((_, i) => {
        dep.push(t[2 * i + 1]);
        arr.push(i && i < stops.length - 1 ? Math.min(t[2 * i], t[2 * i + 1] - DWELL) : t[2 * i]);
      });
      return { color, dir, stops: stops.map(s => pathIndex[color][s]), arr, dep };
    });
    const lastDate = S.services.reduce((m, s) => (s.end > m ? s.end : m), '');
    // The longest trip each way gives the running time between every pair of stations. The file can hold the
    // next timetable too, so trips of the one in use today come first.
    const today = pacific(nowMs).date, current = new Set();
    for (const s of S.services) if (s.start <= today && (s.end >= today || s.end === lastDate)) for (const [p] of s.trips) current.add(p);
    const profile = {};
    for (const p of [...patterns.filter((_, i) => current.has(i)), ...patterns]) {
      const k = p.color + (p.stops[1] > p.stops[0] ? '+' : '-');
      if (!profile[k] || p.stops.length > profile[k].stops.length) profile[k] = p;
    }

    function servicesOn(date, noon) {
      const day = new Date(noon).getUTCDay();
      // Past the end of the timetable, keep using the normal pattern for that weekday.
      const live = S.services.filter(s => s.add.includes(date) || (!s.drop.includes(date) && s.days[day] === '1' && s.start <= date && s.end >= date));
      if (live.length || date <= lastDate) return live;
      const usual = S.services.filter(s => s.days[day] === '1').sort((a, b) => (a.end < b.end ? 1 : -1));
      return usual.filter(s => s.end >= usual[0].end.slice(0, 6));
    }
    let cache = {};
    function day(nowMs) {
      const p = pacific(nowMs);
      if (cache.date !== p.date) {
        cache = { date: p.date, today: servicesOn(p.date, p.noon) };
        const y = new Date(p.noon - 864e5);
        cache.yesterday = servicesOn(y.toISOString().slice(0, 10).replace(/-/g, ''), +y);
      }
      return { p, sets: [[cache.today, nowMs - p.secs * 1000, 't'], [cache.yesterday, nowMs - (p.secs + 86400) * 1000, 'y']] };
    }
    // Calls fn(pattern, startMs, id) for each timetabled trip of today and last night.
    function eachTrip(nowMs, fn) {
      for (const [services, midnight, tag] of day(nowMs).sets)
        services.forEach((s, si) => s.trips.forEach(([p, t0], i) => fn(patterns[p], midnight + t0 * 1000, tag + si + '-' + i)));
    }

    function timetable(nowMs, only) {
      const out = [];
      eachTrip(nowMs, (p, start, id) => {
        if (only && p.color !== only) return;
        const rel = (nowMs - start) / 1000;
        if (rel < -30 || rel > p.arr[p.arr.length - 1] + 20) return;
        out.push({ id, color: p.color, stops: p.stops, arr: p.arr, dep: p.dep, T: start, dest: S.lines[p.color][p.stops[p.stops.length - 1]], source: 'timetable' });
      });
      return out;
    }

    function nextStart(nowMs) {
      let best = Infinity;
      eachTrip(nowMs, (p, start) => { if (p.color !== 'GREY' && start > nowMs && start < best) best = start; });
      return best === Infinity ? null : best;
    }

    // Is a timetabled trip due to begin at this station about now?
    function startsHere(color, idx, dirSign, depMs, nowMs) {
      let hit = false;
      eachTrip(nowMs, (p, start) => {
        if (p.color === color && p.stops[0] === idx && Math.sign(p.stops[1] - p.stops[0]) === dirSign && Math.abs(start - depMs) < 150e3) hit = true;
      });
      return hit;
    }

    // When BART wrote its answer, from "12/28/2026" and "02:02:17 AM PST". Null if it doesn't say.
    function saidAt(json) {
      const { date, time } = (json && json.root) || {};
      const m = /^(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) ([AP])M P([SD])T$/.exec(date + ' ' + time);
      return m && Date.UTC(m[3], m[1] - 1, m[2], (m[4] % 12) + (m[7] === 'P' ? 12 : 0) + (m[8] === 'D' ? 7 : 8), m[5], m[6]);
    }

    // One live board per station: [{color, dest, minutes, length, delay, platform}]
    // BART calls one station "SF Airport" here and "SFO" elsewhere. The map uses one name for it.
    const NAMED = { 'SF Airport': 'SFO Airport' };
    function parseEtd(json) {
      const list = x => (x == null ? [] : [].concat(x));
      const boards = {};
      for (const st of list(json && json.root && json.root.station)) {
        const b = (boards[String(st.abbr).toUpperCase()] = []);
        for (const e of list(st.etd)) for (const m of list(e.estimate)) {
          if (m.cancelflag === '1') continue;
          const min = /leaving/i.test(m.minutes) ? 0 : parseInt(m.minutes, 10);
          if (!(min >= 0)) continue;
          b.push({ color: String(m.color || '').toUpperCase(), dest: String(e.abbreviation || '').toUpperCase(), destName: NAMED[e.destination] || String(e.destination || ''), minutes: min, leaving: /leaving/i.test(m.minutes), length: parseInt(m.length, 10) || 0, delay: parseInt(m.delay, 10) || 0, platform: String(m.platform || '') });
        }
        b.sort((x, y) => x.minutes - y.minutes);
      }
      return boards;
    }

    // Join up the estimates that belong to one train. The same train shows as "3 min" at one
    // station and "6 min" at the next; subtracting the running time gives the same start time.
    // With all set, trains that have not set off yet are kept too.
    function fromBoards(boards, tMs, all) {
      const groups = {};
      for (const s in boards) for (const e of boards[s]) {
        const ix = pathIndex[e.color];
        if (!ix || e.color === 'GREY' || !(s in ix) || !(e.dest in ix) || ix[s] === ix[e.dest]) continue;
        const sign = Math.sign(ix[e.dest] - ix[s]);
        const key = e.color + (sign > 0 ? '+' : '-');
        const p = profile[key], i = p.stops.indexOf(ix[s]);
        if (i < 0) continue;
        // BART counts whole minutes until the train is at the platform, rounded up, so "5 min" is 4 to 5
        // minutes away. It then shows "Leaving" for up to a minute, until the train has gone.
        const late = tMs + (e.leaving ? 30e3 : Math.max(1, e.minutes) * 60e3), early = e.leaving ? tMs : late - 60e3;
        const due = (early + late) / 2;
        (groups[key + e.dest] ||= { key, dest: e.dest, sign, at: [] }).at.push({ i, due, T: due - (i && !e.leaving ? p.arr[i] : p.dep[i]) * 1000, spread: (late - early) / 2, e, win: e.leaving ? [tMs - 60e3, tMs] : [early, late] });
      }
      const trains = [];
      for (const g of Object.values(groups)) {
        const p = profile[g.key], found = [];
        g.at.sort((a, b) => a.i - b.i || a.due - b.due);
        for (const x of g.at) {
          let best = null;
          for (const c of found) {
            const d = Math.abs(c.lastT - x.T);
            if (c.lastI < x.i && d < 240e3 && (!best || d < Math.abs(best.lastT - x.T))) best = c;
          }
          if (!best) found.push((best = { first: x, due: {}, win: {} }));
          best.lastT = x.T; best.lastI = x.i; best.due[p.stops[x.i]] = x.due; best.win[p.stops[x.i]] = x.win;
        }
        const end = p.stops.indexOf(pathIndex[p.color][g.dest]);
        for (const c of found) {
          const { i, due, e, T, spread } = c.first;
          let from = 0;
          if (all) {
            // keep
          } else if (i === 0) {
            if (due - tMs > 60e3) continue;                         // has not set off yet
          } else {
            const hop = (p.dep[i] - p.dep[i - 1]) * 1000;
            if (due - tMs > hop + 180e3) continue;                  // starts here later, or unknown
            if (startsHere(p.color, p.stops[i], g.sign, due - e.delay * 1000, tMs)) {
              if (due - tMs > 60e3) continue;
              from = i;
            }
          }
          const cut = a => a.slice(from, end + 1);
          trains.push({ key: g.key + g.dest, color: p.color, stops: cut(p.stops), arr: cut(p.arr), dep: cut(p.dep), T, spread, next: i - from, leaving: e.leaving, dest: g.dest, destName: e.destName, length: e.length, delay: e.delay, due: c.due, win: c.win, platform: e.platform, source: 'live' });
        }
      }
      return trains;
    }

    // Keep the same identity for a train between updates, so that it glides and does not jump.
    let seq = 0;
    function merge(prev, next, nowMs) {
      const pairs = [], usedP = new Set(), usedN = new Set();
      prev.forEach((a, i) => next.forEach((b, j) => {
        const d = Math.abs(a.T - b.T);
        if (a.key === b.key && d < 300e3) pairs.push([d, i, j]);
      }));
      const out = [];
      for (const [, i, j] of pairs.sort((x, y) => x[0] - y[0])) {
        if (usedP.has(i) || usedN.has(j)) continue;
        usedP.add(i); usedN.add(j);
        const a = prev[i], b = next[j];
        // Keep the earlier estimate for as long as it agrees with BART's whole minutes. Taking the middle of
        // the minute afresh each time would push the train back until the minute changes, and stall it.
        const T = Math.max(b.T - b.spread, Math.min(b.T + b.spread, a.T));
        out.push({ ...b, T, id: a.id, show: a.show ?? place(b, nowMs), seen: nowMs });
      }
      next.forEach((b, j) => { if (!usedN.has(j)) out.push({ ...b, id: 'L' + ++seq, show: place(b, nowMs), seen: nowMs }); });
      prev.forEach((a, i) => {
        if (usedP.has(i)) return;
        const n = a.arr.length, rel = (nowMs - (a.show ?? a.T)) / 1000;
        // BART lists departures only, so a train on its last hop drops off the boards. Let it finish.
        const lastHop = rel >= a.dep[n - 2] - 60 && rel <= a.arr[n - 1] + 20;
        if (lastHop) out.push({ ...a, next: n - 1 });
        else if (nowMs - a.seen < 60e3) out.push(a);
      });
      return out;
    }

    // Where to draw a train that has just come into view: between the last station it left and the next one.
    function place(t, nowMs) {
      const k = t.next, from = k ? t.dep[k - 1] : t.arr[0];
      return nowMs - Math.max(from, t.leaving ? t.arr[k] : 0, Math.min(t.arr[k], (nowMs - t.T) / 1000)) * 1000;
    }

    // Move the drawn train on by real time dt (seconds), at the pace that brings it to its next station
    // when BART says. It waits at that station until BART lists it as gone, and never stands still
    // between stations or runs backwards.
    function correct(t, dt, nowMs) {
      const k = t.next;
      let rel = (nowMs - t.show) / 1000 - dt; // seconds into the trip, before this step
      // BART has it on the way to station k, so if it is still drawn waiting at the one before, it leaves now.
      if (k && rel >= t.arr[k - 1] && rel < t.dep[k - 1]) { rel = t.dep[k - 1]; t.show = nowMs - (rel + dt) * 1000; }
      let pace = 1;
      if (nowMs - t.seen < 45e3) {
        const left = t.arr[k] - rel, time = (t.T - nowMs) / 1000 + t.arr[k];
        if (rel > t.dep[k] + 0.5) pace = 0.2; // already past where BART has it
        else if (left > 0) pace = time > 0 ? Math.max(0.35, Math.min(1.4, left / time)) : 1.4;
        else if (rel + dt >= t.dep[k]) { t.pace = 0; t.show = nowMs - Math.max(rel, t.dep[k]) * 1000; return; } // waiting to leave
        if (Math.abs(t.T - t.show) > 240e3 && Math.abs(left - time) > 240) { t.show = place(t, nowMs); return; }
      }
      t.pace = pace;
      t.show += (1 - pace) * dt * 1000;
    }

    // Where a train is: between stations a and b of its line, f of the way (0 to 1).
    function locate(t, nowMs) {
      const rel = (nowMs - (t.show ?? t.T)) / 1000, n = t.stops.length;
      let i = 0;
      while (i < n - 1 && rel >= t.arr[i + 1]) i++;
      if (i === n - 1 || rel <= t.dep[i] + 0.5) return { a: t.stops[i], b: t.stops[Math.min(i + 1, n - 1)], f: 0, stopped: true, k: i };
      const hop = t.arr[i + 1] - t.dep[i], u = (rel - t.dep[i]) / hop;
      const r = Math.min(0.12, 20 / hop); // speed up and slow down over about 20 seconds
      const v = 1 / (1 - r);
      const f = u < r ? (v * u * u) / (2 * r) : u > 1 - r ? 1 - (v * (1 - u) ** 2) / (2 * r) : v * (u - r / 2);
      return { a: t.stops[i], b: t.stops[i + 1], f, stopped: false, k: i };
    }

    // Stations still ahead, with the time the train is due at each.
    function ahead(t, nowMs) {
      const at = locate(t, nowMs), T = t.show ?? t.T, out = [];
      for (let k = at.stopped ? at.k : at.k + 1; k < t.stops.length; k++)
        out.push({ station: S.lines[t.color][t.stops[k]], due: at.stopped && k === at.k ? nowMs : (t.due && t.due[t.stops[k]]) || T + t.arr[k] * 1000 });
      return out;
    }

    function timetableBoard(station, nowMs, count) {
      const out = [];
      eachTrip(nowMs, (p, start) => {
        const i = p.stops.indexOf(pathIndex[p.color][station] ?? -1);
        if (i < 0 || i === p.stops.length - 1) return;
        const m = Math.floor((start + p.dep[i] * 1000 - nowMs) / 60e3);
        if (m >= 0 && m < 90) out.push({ color: p.color, dest: S.lines[p.color][p.stops[p.stops.length - 1]], minutes: m });
      });
      return out.sort((a, b) => a.minutes - b.minutes).slice(0, count);
    }

    return { timetable, nextStart, saidAt, parseEtd, fromBoards, merge, correct, locate, ahead, timetableBoard, lastDate, pathIndex, profile };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api; else root.Trains = api;
})(typeof window !== 'undefined' ? window : globalThis);
