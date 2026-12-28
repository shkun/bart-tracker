// "Ride back": how far can you ride away from home and still catch your train home,
// before it fills up? No DOM here, so tests can load it in Node.
//
// BART gives whole minutes, so every arrival is a window (earliest, latest). Each new answer from
// BART narrows the windows. A change is safe when even the latest arrival of the train out leaves
// the needed time before the earliest arrival of the train home, and tight when it only works on average.
(function (root) {
  const CHANGE = 60e3; // time to step off, plus BART's own delay in reporting
  const CROSS = 60e3;  // more where the other direction is on another platform
  // Both directions share one platform here, from Wikipedia and nycsubway.org. Trains that end at Daly City stop at a side platform.
  const SHARED = new Set('LAKE COLS BAYF FRMT CAST DUBL ASHB NBRK RICH ROCK ORIN LAFY CONC NCON PITT EMBR MONT POWL CIVC 16TH 24TH GLEN BALB SSAN SBRN'.split(' '));

  function create(S, model) {
    const index = model.pathIndex;
    let tracks = [], seq = 0, at = 0;

    // Take in one answer from BART, following each train from one answer to the next.
    function update(boards, tMs) {
      if (tMs <= at) return;
      at = tMs;
      const next = model.fromBoards(boards, tMs, true), pairs = [], usedA = new Set(), usedB = new Set();
      tracks.forEach((a, i) => next.forEach((b, j) => { const d = Math.abs(a.T - b.T); if (a.key === b.key && d < 240e3) pairs.push([d, i, j]); }));
      const out = [];
      for (const [, i, j] of pairs.sort((x, y) => x[0] - y[0])) {
        if (usedA.has(i) || usedB.has(j)) continue;
        usedA.add(i); usedB.add(j);
        const a = tracks[i], b = next[j], win = {};
        for (const x in b.win) {
          const p = a.win[x], q = b.win[x];
          const lo = p ? Math.max(p[0], q[0]) : q[0], hi = p ? Math.min(p[1], q[1]) : q[1];
          win[x] = lo <= hi ? [lo, hi] : q; // no overlap: the estimate changed, so start again
        }
        out.push({ ...b, win, id: a.id, seen: tMs });
      }
      next.forEach((b, j) => { if (!usedB.has(j)) out.push({ ...b, id: 'R' + ++seq, seen: tMs }); });
      // A train on its last hop is no longer listed. Keep what was known about it for a while.
      tracks.forEach((a, i) => { if (!usedA.has(i) && tMs - a.seen < 600e3) out.push(a); });
      tracks = out;
    }

    // When a train reaches a station: {lo, hi, mid}, or null if it has been there or does not stop there.
    function arrival(t, station) {
      const x = index[t.color][station], k = t.stops.indexOf(x);
      if (k < 0 || k < t.next) return null;
      let w = t.win[x];
      if (!w) {
        // The last stop is not on BART's boards, so add the running time from the last listed one.
        let j = k - 1;
        while (j >= t.next && !t.win[t.stops[j]]) j--;
        if (j < t.next) return null;
        const run = (t.arr[k] - t.arr[j]) * 1000, p = t.win[t.stops[j]];
        w = [p[0] + run - 30e3, p[1] + run + 30e3];
      }
      return { lo: w[0], hi: w[1], mid: (w[0] + w[1]) / 2 };
    }
    const here = (t, station) => !!t.leaving && t.seen === at && t.stops[t.next] === index[t.color][station];
    const listed = t => t.seen === at;
    const need = station => CHANGE + (SHARED.has(station) ? 0 : CROSS);

    // The ways home from a station: every line and direction that has stations behind it to ride back to.
    function homes(station) {
      const out = [];
      for (const c in S.lines) {
        const i = index[c][station];
        if (c === 'GREY' || i === undefined) continue;
        for (const end of [0, 1]) if (behind({ color: c, end }, station).length && i !== (end ? S.lines[c].length - 1 : 0)) out.push({ color: c, end });
      }
      return out;
    }
    // Stations your train passes before it gets to you, farthest first.
    function behind(home, station) {
      const l = S.lines[home.color], i = index[home.color][station];
      if (i === undefined) return [];
      return home.end ? l.slice(0, i) : l.slice(i + 1).reverse();
    }
    const goes = (t, home) => t.color === home.color && (t.stops[1] > t.stops[0] ? 1 : 0) === home.end;

    // Trains home that still have to come to this station, soonest first.
    function comingHome(home, station) {
      const x = index[home.color][station];
      return tracks.filter(t => listed(t) && goes(t, home) && t.stops[t.stops.length - 1] !== x && arrival(t, station))
        .sort((a, b) => arrival(a, station).mid - arrival(b, station).mid);
    }
    function change(back, train, station) {
      const b = arrival(back, station), h = arrival(train, station);
      if (!b || !h) return null;
      const n = need(station);
      return { station, back, train, off: b, on: h, gap: h.mid - b.mid, worst: h.lo - b.hi - n, usual: h.mid - b.mid - n, cross: !SHARED.has(station) };
    }

    // Every train going the other way that gets here before your train home, soonest first, whatever its line.
    // None is left out: `change` is where to get off (the farthest safe station, or failing that the farthest
    // tight one), `tight` is a tight station beyond a safe one, and `near` is the first stop back, which
    // tells why a train without a change doesn't work: too little time there, or null when your train has been there.
    function waysBack(home, station, train, nowMs) {
      const order = behind(home, station), leaves = arrival(train, station), out = [];
      for (const back of tracks) {
        const board = listed(back) && back.color !== 'GREY' && arrival(back, station);
        if (!board || board.mid >= leaves.mid) continue;
        const from = back.stops.indexOf(index[back.color][station]);
        const shared = order.filter(s => back.stops.indexOf(index[back.color][s] ?? -1) > from);
        if (!shared.length) continue; // goes somewhere your train doesn't come from
        const all = shared.map(s => change(back, train, s)).filter(Boolean), first = shared[shared.length - 1];
        const safe = all.find(c => c.worst >= 0), tight = all.find(c => c.usual >= 0);
        out.push({ back, board, here: here(back, station) || board.hi < nowMs + 20e3, change: safe || tight || null, tight: safe && tight !== safe ? tight : null, near: { station: first, gap: (all.find(c => c.station === first) || { gap: null }).gap } });
      }
      return out.sort((x, y) => x.board.mid - y.board.mid);
    }

    // What to suggest to someone standing at a station: the next train the other way, and where to get off.
    // One that is in the station already, or that can't make the change, is passed over but stays in `ways`.
    function plan(home, station, nowMs) {
      const [first] = comingHome(home, station);
      if (!first) return { first: null, best: null, ways: [] };
      const ways = waysBack(home, station, first, nowMs), open = ways.filter(w => !w.here && w.change);
      return {
        first: { train: first, ...arrival(first, station), here: here(first, station) },
        best: open.find(w => w.change.worst >= 0) || open[0] || null,
        ways,
      };
    }

    // ---- once you are on your way
    const find = id => tracks.find(t => t.id === id);
    const mark = t => ({ id: t.id, key: t.key, T: t.T });
    // After a reload the ids are new, so look for the train by its time.
    function again(m) {
      const t = find(m.id);
      if (t && t.key === m.key) return t;
      const near = tracks.filter(x => x.key === m.key && Math.abs(x.T - m.T) < 300e3).sort((a, b) => Math.abs(a.T - m.T) - Math.abs(b.T - m.T));
      return near[0] || null;
    }
    const begin = (home, from, c) => ({ home, from, target: c.station, back: mark(c.back), train: mark(c.train), phase: 'board', note: '' });

    // Moves a ride on and says what to do now. The ride itself is plain data, so it can be saved.
    function follow(ride, nowMs) {
      const back = again(ride.back);
      let train = again(ride.train);
      if (back) ride.back = mark(back);
      if (train) ride.train = mark(train);
      const passed = (t, s) => { const a = t && arrival(t, s); return !a || (!listed(t) && nowMs > a.hi + 45e3); };

      if (ride.phase === 'board' && back && passed(back, ride.from)) ride.phase = 'ride';
      if (ride.phase === 'ride' && back) {
        if (passed(back, ride.target)) ride.phase = 'wait';
        else {
          const order = behind(ride.home, ride.from);
          const ahead = order.slice(order.indexOf(ride.target)).filter(s => !passed(back, s)); // farthest first, never beyond the target
          let all = ahead.map(s => train && change(back, train, s)).filter(Boolean);
          if (!all.length) {
            // Your train has gone by every station you could still get off at. Aim for the one after it.
            const next = comingHome(ride.home, ride.target).find(t => !train || t.id !== train.id);
            if (next) { train = next; ride.train = mark(next); ride.note = 'missed'; all = ahead.map(s => change(back, next, s)).filter(Boolean); }
          }
          const now = all.find(c => c.station === ride.target);
          let pick = now;
          if (!now || now.worst < 0) pick = all.find(c => c.worst >= 0) || (now && now.usual >= 0 ? now : all.reduce((m, c) => (!m || c.worst > m.worst ? c : m), null));
          if (pick && pick.station !== ride.target) { ride.target = pick.station; if (ride.note !== 'missed') ride.note = 'sooner'; }
        }
      }
      if (ride.phase === 'wait' && train && passed(train, ride.target)) ride.phase = 'done';
      return {
        phase: ride.phase, target: ride.target, note: ride.note, back, train,
        board: back && ride.phase === 'board' ? { ...arrival(back, ride.from), here: here(back, ride.from) } : null,
        change: back && train && ride.phase !== 'wait' && ride.phase !== 'done' ? change(back, train, ride.target) : null,
        on: train ? { ...arrival(train, ride.target), here: here(train, ride.target) } : null,
      };
    }
    const off = ride => { ride.phase = 'wait'; };
    // You did not get on: wait for the next one where you are.
    function missed(ride) {
      const next = comingHome(ride.home, ride.target).find(t => t.id !== ride.train.id);
      if (next) { ride.train = mark(next); ride.phase = 'wait'; ride.note = ''; }
      return !!next;
    }

    return { update, plan, homes, behind, begin, follow, off, missed, arrival, tracks: () => tracks };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api; else root.RideBack = api;
})(typeof window !== 'undefined' ? window : globalThis);
