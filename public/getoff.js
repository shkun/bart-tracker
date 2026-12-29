// The Ride back reminder: tells you to get off one stop before your change. No DOM here, so tests can load it in Node.
//
// It follows two trains, the one you ride back on and your train home, and takes it that you boarded the first. When the
// change stops working out, it moves to a nearer station, never to a farther one. At most two messages: one if the plan
// changes early on, and one to get off.
(function (root) {
  const LEAD = 120e3;  // tell at least this long before the train gets there, where stops are close together
  const ACT = 60e3;    // time you need to act on a new place to get off
  const SURE = 45e3;   // a change that BART's times make tight, but not impossible, has to stay so this long
  const SAME = 300e3, GONE = 60e3; // as in leave.js

  // R: the trains that rideback.js follows from one answer to the next.
  function create(S, model, R) {
    const index = model.pathIndex, mid = w => (w[0] + w[1]) / 2, pair = a => [a.lo, a.hi];
    const endOf = t => (t.stops[1] > t.stops[0] ? 1 : 0);
    const who = t => ({ key: t.key, color: t.color, end: endOf(t), dest: t.dest, destName: t.destName });
    const before = (back, off) => S.lines[back.color][index[back.color][off] + (back.end ? -1 : 1)]; // the stop before you get off
    // When to tell: as the train nears the stop before, but not before you board.
    const dueAt = r => Math.max(r.board[0], Math.min(r.near[0], r.at[0] - LEAD));

    // A way back from rideback.js: `back` is the train, and `change` where you get off and what you take there.
    // Plain data, so that it can be saved, with the trains' numbers apart because they don't last.
    function remind({ back, board, change }, station) {
      const r = { kind: 'ride', station, back: who(back), train: who(change.train), backId: back.id, trainId: change.train.id, board: pair(board), told: null, sent: 0, said: change.station, missing: null, away: null, tight: null, lost: false, gone: false, alone: false };
      return getOff(r, change);
    }
    function getOff(r, c) {
      const near = R.arrival(c.back, before(r.back, c.station));
      const next = { ...r, off: c.station, at: pair(c.off), on: pair(c.on), near: near ? pair(near) : r.near || r.board, safe: c.worst >= 0, cross: c.cross, risk: c.usual < 0, tight: null };
      return { ...next, due: dueAt(next) };
    }

    function find(id, t, station, window) {
      const same = R.tracks().filter(x => R.listed(x) && x.key === t.key);
      const far = x => { const a = R.arrival(x, station); return a ? Math.abs(a.mid - mid(window)) : Infinity; };
      return same.find(x => x.id === id) || same.filter(x => far(x) < SAME).sort((a, b) => far(a) - far(b))[0] || null;
    }
    // Your next chance to get home from where you get off.
    function after(r) {
      const ok = R.comingHome(r.train, r.off).find(t => t.id !== r.trainId && R.arrival(t, r.off).mid > Math.max(mid(r.on), mid(r.at) + R.need(r.off)));
      return ok ? { train: ok, at: R.arrival(ok, r.off) } : null;
    }

    // Take in BART's latest answer. Returns the reminder with new times, or null once your train home has left.
    function follow(old, now) {
      if (old.gone) return old;
      let r = { ...old };
      const there = now > r.at[1]; // you are at the station where you change
      const back = there ? null : find(r.backId, r.back, r.off, r.at), at = back && R.arrival(back, r.off);
      if (at) {
        const board = R.arrival(back, r.station), near = R.arrival(back, before(r.back, r.off));
        Object.assign(r, { backId: back.id, at: pair(at), board: board ? pair(board) : r.board, near: near ? pair(near) : r.near, missing: null, lost: false });
      } else if (!there && now < r.at[0] - 60e3) {
        // BART can leave a train out of one answer. If it stays away, it may be canceled, unless you are on it.
        r.missing ??= now;
        if (now - r.missing >= GONE) { if (now < r.board[0]) return { ...r, gone: true }; r.lost = true; }
      }
      r.due = dueAt(r);

      let home = find(r.trainId, r.train, r.off, r.on), on = home && R.arrival(home, r.off);
      if (on) Object.assign(r, { trainId: home.id, on: pair(on), away: null, alone: false });
      else {
        const left = home || now > r.on[0] - 60e3; // it has been there, or was about to come
        if (left && there) return null;
        r.away ??= now;
        if (left || now - r.away >= GONE) { // you can't take that one any more
          const next = after(r);
          if (next) { home = next.train; on = next.at; Object.assign(r, { train: who(home), trainId: home.id, on: pair(on), away: null, alone: false, moved: true }); } else r.alone = true;
        }
      }
      if (!at || !on) return r;
      const c = R.change(back, home, r.off);
      r.cross = c.cross; r.risk = c.usual < 0;
      if (r.told || !(r.risk || (r.safe && c.worst < 0))) { r.tight = null; return r; }
      r.tight ??= now;
      if (!r.risk && now - r.tight < SURE) return r;
      const stops = R.behind(r.train, r.station);
      const nearer = stops.slice(stops.indexOf(r.off) + 1).map(s => R.change(back, home, s)).filter(x => x && x.off.lo - now >= ACT);
      const pick = nearer.find(x => x.worst >= 0) || (r.risk && nearer.find(x => x.usual >= 0));
      return pick ? getOff(r, pick) : r;
    }
    const over = (r, now) => now > r.on[1] + 60e3;

    // What to tell the rider now, if anything: 'off' to get off at the next stop, 'change' if the plan changes well before
    // that, and 'gone' if the train back disappears before they can have boarded it. Nothing follows 'off' or 'gone'.
    function news(r, now) {
      if (r.told || now > r.at[1]) return null;
      if (r.gone) return 'gone';
      if (now >= r.due) return 'off';
      if (r.off === r.said) return null;
      return r.due - now < 90e3 ? 'off' : r.sent ? null : 'change';
    }
    const tell = (r, what) => ({ ...r, told: what === 'change' ? null : what, sent: r.sent + 1, said: r.off, was: r.off === r.said ? r.was : r.said });

    // When the feed should look again. It looks often enough to notice a change of plan in time.
    function lookAt(r, now) {
      const left = r.due - now, wait = r.missing || r.away || r.tight ? 35e3 : now < r.board[0] - 600e3 ? 300e3 : 60e3;
      return Math.max(now + 5e3, left <= wait + 15e3 ? r.due : now + wait);
    }

    const clock = ms => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
    // names: { station(id), train(t) }. live: whether BART's times are recent. next: from `after`.
    function message(r, what, live, names, next) {
      const off = names.station(r.off), train = names.train(r.train), then = next ? ` The next one comes at about ${clock(next.at.mid)}.` : '';
      if (what === 'gone') return { title: 'Check your ride back', body: `BART no longer lists your ${names.train(r.back)} train at ${names.station(r.station)}. It may be canceled. Open the map to choose another.` };
      const gap = Math.max(1, Math.round((mid(r.on) - mid(r.at)) / 60e3));
      const meet = r.alone ? `BART lists no ${train} train there right now.` : r.risk ? `Your ${train} train may leave before you get there.${then}` : `Your ${train} train gets there about ${gap} min after you.${r.cross ? ' It may use another platform.' : ''}`;
      const moved = r.off !== r.said, tight = `${names.station(r.said)} is too tight now.`, title = `${moved ? 'Change of plan: get' : 'Get'} off at ${off}`;
      if (what === 'change') return { title, body: `${tight} ${meet} You'll be told again one stop before.` };
      const doubt = !live ? " BART's live times are unavailable, so this is from its last ones." : r.lost ? " BART no longer lists the train you're on, so this is from its last times." : '';
      return { title, body: `It's the stop after ${names.station(before(r.back, r.off))}. ${moved ? tight + ' ' : ''}${meet}${doubt}` };
    }
    return { remind, follow, over, news, tell, after, lookAt, message, before, dueAt };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api; else root.GetOff = api;
})(typeof window !== 'undefined' ? window : globalThis);
