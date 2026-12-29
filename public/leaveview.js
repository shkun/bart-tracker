// The "Time to leave" section of the station card, the reminder that is waiting, and the message when it is time.
// The page tells you while it is open, and the feed does when it is closed (pushes.js), where the browser can.
(function () {
  // tools: el, bubble, label, clock, base (from app.js)
  function create(S, model, R, tools) {
    const { el, bubble, label, clock, base } = tools;
    const $ = id => document.getElementById(id);
    const L = window.Leave.create(S, model, R);
    const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
    const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* no storage */ } };

    // Where you go from each station and how long your walk to it is, as last chosen there.
    const saved = read('leave') || {}, going = saved.to || {}, walks = saved.walk || {};
    let station = null, onChange = () => {};
    let reminder = read('reminder');
    if (reminder && !(reminder.station in S.stations && reminder.lo > 0)) reminder = null;
    if (reminder) delete reminder.id; // trains are numbered afresh each time the page opens

    const walk = () => walks[station] || 10;
    const minutes = ms => Math.max(0, Math.round((ms - Date.now()) / 60e3));
    const inMin = ms => (minutes(ms) ? `in ${minutes(ms)} min` : 'now');
    const trainName = t => t.destName || label(t.dest);
    const setReminder = r => { reminder = r; const { id, ...rest } = r || {}; write('reminder', r && rest); };

    const pushes = window.Pushes.create(base, () => onChange());
    // The rider set, changed or ended the reminder, so the feed has to know too.
    const change = r => { setReminder(r); pushes.set(r); if (!r) $('notice').hidden = true; };

    // ---- choices
    for (const m of [...Array(30).keys()].map(i => i + 1).concat(35, 40, 45, 50, 55, 60)) $('walk').append(el('option', m + ' min', { value: m }));
    const saveTrip = () => { write('leave', { to: going, walk: walks }); onChange(); };
    $('leaveTo').onchange = e => { going[station] = e.target.value; saveTrip(); };
    $('walk').onchange = e => {
      walks[station] = +e.target.value;
      if (reminder && !reminder.told && reminder.station === station) change(L.advance(L.walking(reminder, walk()), Date.now()));
      saveTrip();
    };
    function fill() {
      const select = $('leaveTo');
      if (select.dataset.station !== station) {
        select.dataset.station = station;
        select.replaceChildren(el('option', 'Choose a station', { value: '' }), ...L.reach(station).sort((a, b) => label(a).localeCompare(label(b), 'en', { numeric: true })).map(id => el('option', label(id), { value: id })));
      }
      select.value = going[station] || '';
      $('walk').value = walk();
    }

    // ---- the trains to choose from
    async function choose(option, next) {
      setReminder(L.remind(option, station, going[station], walk(), next));
      onChange();
      // On a phone the box is above the part of the card that is in view.
      $('reminder').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      // Browsers only ask when a button was pressed. Not every browser can, and the answer may be no.
      try { if (Notification.permission === 'default') await Notification.requestPermission(); } catch { /* the message still shows on the page */ }
      if (reminder) pushes.set(reminder);
      onChange();
    }
    const isMine = o => reminder && reminder.station === station && reminder.id === o.train.id;
    // The one most people want, with the only big button.
    function nextTrain(o) {
      const box = el('div', null, { class: 'option next' }), t = o.train, p = el('p'), name = el('span', null, { class: 'train' });
      name.append(bubble(t.color, t.stops[1] > t.stops[0]), trainName(t));
      p.append(name, ` reaches ${label(station)} ${inMin(o.at.mid)}`);
      const b = el('button', 'Remind me', { class: 'main', type: 'button', 'data-train': 'next', 'aria-label': 'Remind me when to leave for the next train I can catch' });
      b.onclick = () => choose(o, true);
      box.append(el('h4', 'Next train you can catch'), el('h3', `Leave ${inMin(o.leave)}`), p, b, el('p', "If it's canceled or you can't catch it any more, the reminder moves to the next one.", { class: 'keep' }));
      return box;
    }
    // The last one that is out of reach even if you leave now, so that nobody wonders where it is.
    function missedTrain(o) {
      const ol = el('ol', null, { class: 'missed' }), li = el('li'), what = el('span'), t = o.train;
      what.append(bubble(t.color, t.stops[1] > t.stops[0]), trainName(t), el('br'), el('small', `Train ${inMin(o.at.mid)}, ${walk()} min walk`));
      li.append(what, el('span', "You'd miss it", { class: 'chip' })); ol.append(li);
      return ol;
    }
    function trainRow(o) {
      const li = el('li'), what = el('span'), t = o.train;
      what.append(bubble(t.color, t.stops[1] > t.stops[0]), trainName(t), el('br'), el('small', o.can === 'wait' ? `Leave ${inMin(o.leave)}, train ${inMin(o.at.mid)}` : `Leave now to catch it, train ${inMin(o.at.mid)}`));
      li.append(what);
      if (o.can === 'wait' || isMine(o)) {
        const mine = isMine(o), b = el('button', mine ? 'Reminder set' : 'Remind me', { class: 'solo', type: 'button', 'data-train': t.id, 'aria-pressed': mine, 'aria-label': `${mine ? 'Cancel the reminder' : 'Remind me'} for the ${trainName(t)} train ${inMin(o.at.mid)}` });
        b.onclick = () => { if (mine) { change(null); onChange(); } else choose(o); };
        li.append(b);
      }
      return li;
    }
    function trains(now, live) {
      if (!live) return [el('p', "This needs live data from BART, which isn't available right now.")];
      const to = going[station];
      if (!to) return [el('p', "Choose where you're going and how long your walk is. You'll be told when to leave to catch the train you pick."), example()];
      const all = L.trains(station, to, walk(), now), open = all.filter(o => o.can !== 'no' || isMine(o)), missed = all.filter(o => !open.includes(o)).pop();
      if (!all.length) return [el('p', `BART lists no direct trains to ${label(to)} right now. If you change trains on the way, choose the station where you change.`)];
      const out = [];
      if (missed) out.push(missedTrain(missed));
      // With a reminder set for this trip, that is shown above, so here is only the list.
      const set = reminder && reminder.station === station && reminder.to === to, first = open.find(o => o.can === 'wait');
      const list = set ? open : open.filter(o => o !== first && o.can === 'wait'), now1 = !set && open.find(o => o.can === 'now');
      if (now1) out.push(el('p', `Leave now and you can still catch the one ${inMin(now1.at.mid)}.`));
      if (!set && first) out.push(nextTrain(first));
      if (list.length) { const ol = el('ol'); ol.append(...list.slice(0, 6).map(trainRow)); out.push(el('h4', set ? 'Trains you can catch' : 'Or choose a later one'), ol); }
      if (!open.some(o => o.can === 'wait')) out.push(el('p', "BART doesn't list a later one yet."));
      out.push(example());
      return out;
    }

    // ---- the message
    function notice({ title, body }, tag) {
      $('noticeTag').textContent = tag || 'BART map';
      $('noticeTitle').textContent = title; $('noticeBody').textContent = body;
      $('notice').hidden = false;
    }
    $('noticeClose').onclick = () => { $('notice').hidden = true; };
    function example() {
      const p = el('p'), b = el('button', 'See an example', { class: 'link', type: 'button', 'data-train': 'example' });
      b.onclick = () => { const now = Date.now(); notice(L.message({ mid: now + (walk() + 2) * 60e3, walk: walk() }, 'leave', now, true, { station: label(station), train: label('DUBL') }), 'Example'); };
      p.append(b);
      return p;
    }
    function tell(what, now, live) {
      const m = L.message(reminder, what, now, live, { station: label(reminder.station), train: trainName(reminder) }, L.after(reminder, now));
      if (!m) return;
      notice(m);
      // Also through the computer's own notifications, for when another tab or app is in front. The feed's message does that too.
      if (!pushes.on()) try { if (Notification.permission === 'granted') { const n = new Notification(m.title, { body: m.body, icon: 'icons/icon-192.png', tag: 'leave' }); n.onclick = () => { window.focus(); n.close(); }; } } catch { /* phones allow this only from a service worker */ }
    }
    const permission = () => { try { return Notification.permission; } catch { return null; } };
    function keep() {
      if (pushes.on()) return "You'll get a notification, even with the map closed.";
      if (navigator.standalone === false) return 'Keep this page open and on the screen. To be told with the map closed, first add it to your Home Screen.';
      return permission() === 'granted' ? 'Keep this page open. On a phone, keep it on the screen.' : (permission() === 'denied' ? 'Notifications are turned off for the map. ' : '') + 'Keep this page open and on the screen.';
    }

    // ---- the reminder that is waiting, shown whichever station or section is open
    const headline = () => (reminder.gone ? 'Your train is no longer listed' : reminder.told === 'late' ? 'Too late for this train' : reminder.told === 'leave' ? 'Leave now' : reminder.told ? `Your train comes ${inMin(reminder.mid)}` : `Leave ${inMin(reminder.leave)}`);
    function waiting(live) {
      if (!reminder) return [];
      const r = reminder, head = el('h3', headline()), p = el('p'), b = el('button', r.told === 'leave' && !r.gone ? "I've left" : r.gone || r.told ? 'Done' : 'Cancel', { class: 'solo', type: 'button', 'aria-label': r.told === 'leave' && !r.gone ? "I've left, so don't remind me again" : r.gone || r.told ? 'Clear the reminder' : 'Cancel the reminder' });
      // Someone on the way still wants to see when the train comes, but no second message.
      b.onclick = () => { if (r.told === 'leave' && !r.gone) { setReminder(L.tell(r, 'again', Date.now())); pushes.set(null); $('notice').hidden = true; } else change(null); onChange(); };
      head.append(b);
      const t = el('span', null, { class: 'train' }); t.append(bubble(r.color, r.end), trainName(r));
      p.append(t, r.gone ? ` may be canceled. Choose another train at ${label(r.station)}.` : ` reaches ${label(r.station)} at about ${clock(r.mid)}, ${r.walk} min walk`);
      const out = [head, p];
      const why = { gone: 'The one before may be canceled, so this is now the next train.', missed: "You can't catch the one before any more, so this is now the next train.", sooner: 'A sooner train is running late, so you can catch that one.' }[r.moved];
      if (why && !r.gone && !r.told) out.push(el('p', why));
      if (!r.gone && !live) out.push(el('p', "BART's live times are unavailable, so this uses its last ones."));
      if (!r.gone && !r.told) out.push(el('p', keep(), { class: 'keep' }));
      return out;
    }

    // Only redraw when something changed, so a button isn't replaced while it is being pressed.
    const drawn = {};
    function show(id, nodes) {
      const next = el('div'); next.append(...nodes);
      if (next.innerHTML === drawn[id]) return;
      const held = $(id).contains(document.activeElement) ? document.activeElement.dataset.train || '' : null;
      drawn[id] = next.innerHTML; $(id).replaceChildren(...nodes);
      if (held !== null) { const b = $(id).querySelector(held ? `[data-train="${held}"]` : 'button'); if (b) b.focus({ preventScroll: true }); }
    }

    return {
      onChange(fn) { onChange = fn; },
      // After each new answer from BART, with the time it is from. app.js leaves out old answers that BART repeats.
      update(at) {
        if (!reminder) return;
        const r = L.follow(reminder, at); // null once the train has left
        if (r) setReminder(L.advance(r, at)); else change(null);
      },
      waiting: () => !!reminder,
      headline: () => (reminder ? headline() : ''),
      draw(id, open, now, live) {
        if (reminder && L.over(reminder, now)) change(null);
        const what = reminder && L.news(reminder, now, live);
        if (what) { tell(what, now, live); setReminder(L.tell(reminder, what, now)); }
        $('reminder').hidden = !reminder;
        show('reminder', waiting(live));
        station = id;
        if (!open) return;
        fill();
        show('leaveTrains', trains(now, live));
      },
    };
  }
  window.LeaveView = { create };
})();
