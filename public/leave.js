// "Time to leave": when to set off on foot to catch a train. No DOM here, so tests can load it in Node.
//
// It counts from the earliest the train can reach the station, given that BART rounds to whole minutes, and
// leaves a minute to spare. A reminder follows its train as BART's times change. One for the next train you can catch
// (`next`) also moves on to another train when that is no longer the one.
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
    const tooLate = (hi, walk, nowMs) => hi - walk * 60e3 < nowMs;

    // Trains that go straight there, soonest first. `can` is 'wait' when there is time for a reminder, 'now' when you
    // could still make it by leaving right away, and 'no' when it goes before you can get there.
    function trains(station, to, walk, nowMs) {
      const out = [];
      for (const t of R.tracks()) {
        const at = R.listed(t) && t.color !== 'GREY' && R.arrival(t, station);
        if (!at || t.stops.indexOf(index[t.color][to] ?? -1) <= t.stops.indexOf(index[t.color][station])) continue;
        const leave = leaveAt(at.lo, walk);
        out.push({ train: t, at, leave, can: leave > nowMs + 30e3 ? 'wait' : tooLate(at.hi, walk, nowMs) ? 'no' : 'now' });
      }
      return out.sort((a, b) => a.at.mid - b.at.mid);
    }

    // A reminder is plain data, so that it can be saved.
    function remind(option, station, to, walk, next = false) {
      const { train: t, at, leave } = option;
      return { station, to, walk, next, id: t.id, key: t.key, color: t.color, end: t.stops[1] > t.stops[0] ? 1 : 0, dest: t.dest, destName: t.destName, lo: at.lo, hi: at.hi, mid: at.mid, leave, told: false, missing: null, gone: false };
    }
    const walking = (r, walk) => ({ ...r, walk, leave: leaveAt(r.lo, walk) });

    // Take in BART's latest answer. Returns the reminder with new times, or null once the train has been there.
    function follow(r, nowMs) {
      if (r.gone) return r;
      const same = R.tracks().filter(t => R.listed(t) && t.key === r.key);
      const near = t => { const a = R.arrival(t, r.station); return a ? Math.abs(a.mid - r.mid) : Infinity; };
      const t = same.find(x => x.id === r.id) || same.filter(x => near(x) < SAME).sort((a, b) => near(a) - near(b))[0];
      const at = t && R.arrival(t, r.station);
      if (at) return { ...r, id: t.id, lo: at.lo, hi: at.hi, mid: at.mid, leave: leaveAt(at.lo, r.walk), missing: null };
      if (nowMs > r.lo - 60e3) return t || nowMs > r.hi ? null : r; // it has left, or it was about to arrive and may just have left
      const missing = r.missing ?? nowMs;
      return { ...r, missing, gone: nowMs - missing >= GONE };
    }
    // For the next train you can catch: is it still this one? `moved` says why it isn't: the train is gone, you can no
    // longer catch it, or a sooner one is late enough to catch. Once you have been told to leave, it stays.
    function advance(r, nowMs) {
      if (!r.next || r.told) return r;
      const lost = r.gone ? 'gone' : tooLate(r.hi, r.walk, nowMs) ? 'missed' : null;
      const o = trains(r.station, r.to, r.walk, nowMs).find(x => x.can === 'wait' && x.train.id !== r.id && (lost || x.at.mid < r.mid));
      return o ? { ...remind(o, r.station, r.to, r.walk, true), moved: lost || 'sooner' } : r;
    }
    const over = (r, nowMs) => nowMs > r.hi + 60e3;

    // What to tell the rider now, if anything. First 'leave', or 'late' if it is too late for that (the page was closed, or
    // the train sped up), or 'gone' if BART stops listing the train. After 'leave' there is one more at most: 'again' once
    // someone who hasn't left can't catch the train any more, or 'gone'.
    const againAt = r => Math.max(r.hi - r.walk * 60e3, r.toldAt + 60e3);
    const tell = (r, what, nowMs) => ({ ...r, told: what, toldAt: nowMs });
    function news(r, nowMs, live) {
      if (r.told === 'leave') return r.gone ? 'gone' : nowMs >= againAt(r) ? 'again' : null;
      if (r.told) return null;
      if (r.gone) return 'gone';
      if (nowMs < r.leave) return null;
      return !tooLate(r.hi, r.walk, nowMs) ? 'leave' : live ? 'late' : null; // without live times there may be a newer one
    }

    // The train after this one that there is still time for.
    const after = (r, nowMs) => trains(r.station, r.to, r.walk, nowMs).find(o => o.can === 'wait' && o.train.id !== r.id && o.at.mid > r.mid) || null;
    const clock = ms => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

    // names: { station, train }. live: whether BART's times are recent. other: from `after`. Null if there is nothing to say.
    function message(r, what, nowMs, live, names, other) {
      const next = other ? `The next train gets to ${names.station} at about ${clock(other.at.mid)}. Leave at ${clock(other.leave)}.` : '';
      if (what === 'again') return other && live ? { title: "Haven't left yet?", body: next } : null;
      if (what === 'gone') return { title: `Check your train to ${names.train}`, body: `BART no longer lists your train at ${names.station}. It may be canceled. ${next}`.trim() };
      if (what === 'late') return { title: `Too late for your ${names.train} train`, body: `It gets to ${names.station} before you can walk there. Open the map to choose another.` };
      const m = Math.max(1, Math.round((r.mid - nowMs) / 60e3));
      return {
        title: `Leave now for ${names.station}`,
        body: `Your ${names.train} train gets there in about ${m} min. Your walk is ${r.walk} min.` + (live ? '' : " BART's live times are unavailable, so this is from its last ones."),
      };
    }
    return { reach, trains, remind, walking, follow, advance, over, news, tell, againAt, after, message };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api; else root.Leave = api;
})(typeof window !== 'undefined' ? window : globalThis);
