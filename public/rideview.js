// The "Ride back" section of the station card: the choices and the advice.
(function () {
  // R: RideBack, kept up to date by app.js. tools: el, bubble, label, NAMES, ENDS (from app.js), reminder (getoffview.js)
  function create(S, R, tools) {
    const { el, bubble, label, NAMES, ENDS, reminder } = tools;
    const $ = id => document.getElementById(id);
    const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
    const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* no storage */ } };

    // The way home last chosen at each station, and the last one chosen anywhere for a station that is new.
    let last = read('wayHome'), home = null, station = null, onChange = () => {};
    const homes = read('wayHomes') || {};

    const inMin = ms => { const m = Math.round((ms - Date.now()) / 60e3); return m >= 1 ? `in ${m} min` : 'now'; };
    const about = ms => { const m = Math.max(1, Math.round(ms / 60e3)); return `${m} min`; };
    const name = t => t.destName || label(t.dest);
    const train = t => { const s = el('span', null, { class: 'train' }); s.append(bubble(t.color, t.stops[1] > t.stops[0]), name(t)); return s; };
    const strong = text => el('b', text);
    const step = (what, when) => { const li = el('li'), a = el('span'); a.append(...what); li.append(a, el('span', when)); return li; };
    const chip = c => el('span', c.worst >= 0 ? 'Safe' : 'Tight', { class: c.worst >= 0 ? 'chip safe' : 'chip tight' });

    // ---- the way home
    const select = $('home');
    function fillHomes() {
      const list = R.homes(station);
      home = [homes[station], last].map(w => w && list.find(h => h.color === w.color && h.end === w.end)).find(Boolean) || null;
      const key = station + (home ? home.color + home.end : '');
      if (select.dataset.key === key) return list;
      select.dataset.key = key;
      select.replaceChildren(el('option', 'Choose your line home', { value: '' }));
      for (const h of list) select.append(el('option', `${NAMES[h.color]} to ${ENDS[h.color][h.end]}`, { value: h.color + h.end }));
      select.value = home ? home.color + home.end : '';
      return list;
    }
    select.onchange = () => {
      last = homes[station] = select.value ? { color: select.value.slice(0, -1), end: +select.value.slice(-1) } : null;
      write('wayHome', last); write('wayHomes', homes); select.dataset.key = ''; onChange();
      $('advice').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    // Reminds you to get off, for this train back. `big` is the one for the suggestion.
    function remind(way, big) {
      const mine = reminder.isMine(way.back), b = el('button', mine ? 'Reminder set' : 'Remind me', { class: big ? 'main' : 'solo', type: 'button', 'data-train': way.back.id, 'aria-pressed': mine, 'aria-label': mine ? 'Cancel the reminder to get off' : `Remind me to get off at ${label(way.change.station)}, on the ${name(way.back)} train` });
      b.onclick = () => (mine ? reminder.cancel() : reminder.set(way, station));
      return b;
    }
    function option(way) {
      const { back, change: c, tight } = way;
      const box = el('div', null, { class: 'option' }), head = el('h3', `Ride back to ${label(c.station)}`), ol = el('ol');
      head.append(chip(c));
      ol.append(
        step(['Take ', train(back)], inMin(R.arrival(back, station).mid)),
        step(['Get off at ', strong(label(c.station))], inMin(c.off.mid)),
        step(['Board ', train(c.train)], inMin(c.on.mid)));
      box.append(head, ol, el('p', `${about(c.gap)} to change trains${c.cross ? ', on another platform' : ''}. ${c.worst >= 0 ? 'You get home at the same time.' : 'You could miss your train.'}`));
      if (tight) box.append(el('p', `You might make it to ${label(tight.station)}, but with only about ${about(tight.gap)} to change trains.`, { class: 'risk' }));
      box.append(remind(way, true), el('p', 'Press it as you board. You get a message one stop before you get off.', { class: 'keep' }));
      return box;
    }

    // The rest of the trains going the other way, also the ones that don't work, with the reason.
    function other(way) {
      const { back, board, here, change: c, near } = way;
      const row = el('div', null, { class: 'other' }), p = el('p');
      p.append(train(back), here ? ' here now' : ' ' + inMin(board.mid), el('br'));
      if (c) {
        p.append('Get off at ', strong(label(c.station)), `, ${about(c.gap)} to change${c.cross ? ' platforms' : ''}${c.worst < 0 ? ', which is tight' : ''}`);
      } else {
        p.append(near.gap === null ? `Too late to meet your train at ${label(near.station)}` : near.gap > 0 ? `Too close: about ${about(near.gap)} to change at ${label(near.station)}` : `Your train leaves ${label(near.station)} before this one gets there`);
      }
      row.append(p);
      if (c) row.append(remind(way));
      return row;
    }

    function advice(now, live) {
      const out = [];
      if (!live) return [el('p', "This needs live data from BART, which isn't available right now.")];
      const list = fillHomes();
      if (!list.length) return [el('p', `There is no station to ride back to from ${label(station)}.`)];
      if (!select.value) return [el('p', 'Ride away from home for a few stops, then board your train home there. Choose your line home to see how far you can go.')];
      const p = R.plan(home, station, now);
      if (!p.first) return [el('p', `BART lists no ${NAMES[home.color]} trains to ${ENDS[home.color][home.end]} here right now.`)];
      const mine = el('p', null, { class: 'mine' });
      mine.append('Your next train: ', train(p.first.train), ' ', strong(p.first.here ? 'here now' : inMin(p.first.mid)));
      out.push(mine);
      if (p.best) out.push(option(p.best));
      else {
        // `plan` never suggests a train that is in the station already, but whoever can still board it may use it.
        const now1 = p.ways.find(w => w.here && w.change);
        out.push(el('p', p.first.here ? "It's here, so there is no time to ride back for it."
          : now1 ? `You can only ride back on a train that's here now${now1.change.worst < 0 ? ', and the change is tight' : ''}. If you can't board it right away, stay here.`
          : "There isn't a safe way to ride back and still catch it, so stay here.", { class: 'stay' }));
      }
      const rest = p.ways.filter(w => w !== p.best);
      if (rest.length) {
        const box = el('div', null, { class: 'option' });
        box.append(el('h4', p.best ? 'Other trains going the other way' : 'Trains going the other way'), ...rest.map(other)); out.push(box);
      }
      return out;
    }

    let drawn = '';
    return {
      onChange(fn) { onChange = fn; },
      draw(id, now, live) {
        station = id;
        const nodes = advice(now, live), next = document.createElement('div');
        $('wayhome').hidden = !live || !R.homes(id).length;
        next.append(...nodes);
        if (next.innerHTML === drawn) return; // only redraw when something changed
        const held = $('advice').contains(document.activeElement) ? document.activeElement.dataset.train : null;
        drawn = next.innerHTML; $('advice').replaceChildren(...nodes);
        if (held) { const b = $('advice').querySelector(`[data-train="${held}"]`); if (b) b.focus({ preventScroll: true }); }
      },
    };
  }
  window.RideView = { create };
})();
