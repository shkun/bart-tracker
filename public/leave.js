// "Time to leave": when to set off on foot to catch a train. No DOM here, so tests can load it in Node.
//
// It counts from the earliest the train can reach the station, given that BART rounds to whole minutes, and
// leaves a minute to spare. A reminder is for one train. It follows that train as BART's times change.
(function (root) {
  const SPARE = 60e3;
  const SAME = 300e3;  // after a reload: a train this close to the expected time, on the same route, is the same one
  const GONE = 60e3;   // BART can leave a train out of one answer, so wait this long before calling it gone

  // R: the trains that rideback.js follows from one answer to the next.
  function create(S, model, R) {
    const index = model.pathIndex;

    // Stations you can get to from here without changing trains.
    function reach(station) {
      const out = new Set();
      for (const c in S.lines) if (c !== 'GREY' && index[c][station] !== undefined) S.lines[c].forEach(s => out.add(s));
      out.delete(station);
      return [...out];
    }
    const leaveAt = (lo, walk) => lo - walk * 60e3 - SPARE;

    // Trains that go straight there, soonest first. `can` is 'wait' when there is time for a reminder, 'now' when you
    // could still make it by leaving right away, and 'no' when it goes before you can get there.
    function trains(station, to, walk, nowMs) {
      const out = [];
      for (const t of R.tracks()) {
        const at = R.listed(t) && t.color !== 'GREY' && R.arrival(t, station);
        if (!at || t.stops.indexOf(index[t.color][to] ?? -1) <= t.stops.indexOf(index[t.color][station])) continue;
        const leave = leaveAt(at.lo, walk);
        out.push({ train: t, at, leave, can: leave > nowMs + 30e3 ? 'wait' : at.hi - walk * 60e3 >= nowMs ? 'now' : 'no' });
      }
      return out.sort((a, b) => a.at.mid - b.at.mid);
    }

    // A reminder is plain data, so that it can be saved.
    function remind(option, station, to, walk) {
      const { train: t, at, leave } = option;
      return { station, to, walk, id: t.id, key: t.key, color: t.color, end: t.stops[1] > t.stops[0] ? 1 : 0, dest: t.dest, destName: t.destName, lo: at.lo, hi: at.hi, mid: at.mid, leave, told: false, missing: null, gone: false };
    }
    const walking = (r, walk) => ({ ...r, walk, leave: leaveAt(r.lo, walk) });

    // Take in BART's latest answer. Returns the reminder with new times, or null once the train has been there.
    function follow(r, nowMs) {
      if (r.gone) return r;
      const same = R.tracks().filter(t => R.listed(t) && t.key === r.key);
      const near = t => { const a = R.arrival(t, r.station); return a ? Math.abs(a.mid - r.mid) : Infinity; };
      const t = same.find(x => x.id === r.id) || same.filter(x => near(x) < SAME).sort((a, b) => near(a) - near(b))[0];
      if (t) {
        const at = R.arrival(t, r.station);
        return at && { ...r, id: t.id, lo: at.lo, hi: at.hi, mid: at.mid, leave: leaveAt(at.lo, r.walk), missing: null };
      }
      if (nowMs > r.lo - 60e3) return r; // about to be there, so it may just have gone
      const missing = r.missing ?? nowMs;
      return { ...r, missing, gone: nowMs - missing >= GONE };
    }
    const over = (r, nowMs) => nowMs > r.hi + 60e3;

    // What to tell the rider now, if anything: 'leave' once, and 'gone' once if BART stops listing the train.
    const news = (r, nowMs) => (r.gone ? (r.told === 'gone' ? null : 'gone') : !r.told && nowMs >= r.leave ? 'leave' : null);

    // names: { station, train }. live: whether BART's times are recent.
    function message(r, what, nowMs, live, names) {
      if (what === 'gone') return { title: `Check your train to ${names.train}`, body: `BART no longer lists the one you chose at ${names.station}. It may be canceled.` };
      const m = Math.max(1, Math.round((r.mid - nowMs) / 60e3));
      return {
        title: `Leave now for ${names.station}`,
        body: `Your ${names.train} train gets there in about ${m} min. Your walk is ${r.walk} min.` + (live ? '' : " BART's live times are unavailable, so this is from its last ones."),
      };
    }
    return { reach, trains, remind, walking, follow, over, news, message };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api; else root.Leave = api;
})(typeof window !== 'undefined' ? window : globalThis);
