// The reminder to get off when you ride back: setting it, the box that shows it, and the message.
// The page tells you while it is open, and the feed does when it is closed (pushes.js), where the browser can.
(function () {
  // tools: el, bubble, label, clock, base (from app.js), messages (messages.js), arrived(station): from leaveview.js
  function create(S, model, R, tools) {
    const { el, bubble, label, clock, base, messages, arrived } = tools;
    const $ = id => document.getElementById(id), box = $('rideReminder');
    const G = window.GetOff.create(S, model, R), KEY = 'rideReminder';
    const mid = w => (w[0] + w[1]) / 2;
    const trainName = t => t.destName || label(t.dest);
    const names = { station: label, train: trainName };
    const inMin = ms => { const m = Math.round((ms - Date.now()) / 60e3); return m >= 1 ? `in ${m} min` : 'now'; };

    let onChange = () => {}, reminder = null;
    try { reminder = JSON.parse(localStorage.getItem(KEY)); } catch { /* no storage */ }
    if (reminder && !(reminder.off in S.stations && reminder.station in S.stations && reminder.on)) reminder = null;
    // Trains are numbered afresh each time the page opens, so their numbers aren't saved.
    const plain = r => { const { backId, trainId, ...rest } = r; return rest; };
    function setReminder(r) {
      reminder = r;
      try { r ? localStorage.setItem(KEY, JSON.stringify(plain(r))) : localStorage.removeItem(KEY); } catch { /* no storage */ }
    }
    const pushes = window.Pushes.create(base, 'ridePushed', () => onChange());
    function clear() { setReminder(null); pushes.set(null); messages.hide('ride'); }

    async function set(way, station) {
      setReminder(G.remind(way, station));
      arrived(station);
      onChange();
      box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); // on a phone it can be out of view
      await messages.allow();
      if (reminder) pushes.set(plain(reminder));
      onChange();
    }

    const there = () => Date.now() > mid(reminder.at);
    const headline = () => (reminder.gone ? 'Your ride back is no longer listed' : there() ? `Board your train ${inMin(mid(reminder.on))}` : `Get off at ${label(reminder.off)}`);
    const train = t => { const s = el('span', null, { class: 'train' }); s.append(bubble(t.color, t.end), trainName(t)); return s; };
    function nodes(live) {
      const r = reminder, head = el('h3', headline()), done = r.gone || r.told || there(), out = [head];
      const b = el('button', done ? 'Done' : 'Cancel', { class: 'solo', type: 'button', 'aria-label': done ? 'Clear the reminder' : 'Cancel the reminder to get off' });
      b.onclick = () => { clear(); onChange(); };
      head.append(b);
      const add = (...what) => { const p = el('p'); p.append(...what); out.push(p); };
      if (r.gone) { add(train(r.back), ` may be canceled. Choose another train at ${label(r.station)}.`); return out; }
      if (!there()) add(train(r.back), Date.now() < r.board[1] ? ` leaves ${label(r.station)} ${inMin(mid(r.board))}, gets there ${inMin(mid(r.at))}` : ` gets there ${inMin(mid(r.at))}`);
      const gap = Math.max(1, Math.round((mid(r.on) - mid(r.at)) / 60e3));
      if (r.alone) add(`BART lists no ${trainName(r.train)} train at ${label(r.off)} right now.`);
      else add(train(r.train), there() ? ` reaches ${label(r.off)} at about ${clock(mid(r.on))}` : r.risk ? ' may leave before you get there' : ` comes about ${gap} min after you${r.cross ? ', maybe on another platform' : ''}`);
      if (r.off !== r.said) add(`${label(r.said)} is too tight now.`); else if (r.was) add(`${label(r.was)} became too tight.`);
      if (r.moved) add('This is the train after the one you had.');
      if (!live) add("BART's live times are unavailable, so this uses its last ones.");
      else if (r.lost && !there()) add("BART no longer lists the train you're on, so this uses its last times.");
      if (!done) out.push(el('p', 'You get a message one stop before. ' + messages.keep(pushes.on()), { class: 'keep' }));
      return out;
    }

    let drawn = '';
    return {
      onChange(fn) { onChange = fn; },
      set,
      cancel() { clear(); onChange(); },
      isMine: back => !!reminder && !reminder.gone && reminder.backId === back.id,
      waiting: () => !!reminder,
      headline: () => (reminder ? headline() : ''),
      // After each new answer from BART, with the time it is from.
      update(at) {
        if (!reminder) return;
        const r = G.follow(reminder, at); // null once your train home has left
        if (r) setReminder(r); else clear();
      },
      draw(now, live) {
        if (reminder && G.over(reminder, now)) clear();
        const what = reminder && G.news(reminder, now);
        if (what) {
          const m = G.message(reminder, what, live, names, live ? G.after(reminder) : null);
          messages.show('ride', m);
          if (!pushes.on()) messages.notify('ride', m); // or else the feed does
          setReminder(G.tell(reminder, what));
        }
        box.hidden = !reminder;
        // Only redraw when something changed, so the button isn't replaced while it is being pressed.
        const list = reminder ? nodes(live) : [], next = el('div');
        next.append(...list);
        if (next.innerHTML === drawn) return;
        const held = box.contains(document.activeElement);
        drawn = next.innerHTML; box.replaceChildren(...list);
        if (held && list.length) box.querySelector('button').focus({ preventScroll: true });
      },
    };
  }
  window.GetOffView = { create };
})();
