// The "Ride back" section of the station card: the choices, the advice, and the ride itself.
(function () {
  // tools: el, bubble, label, NAMES, ENDS, clock (from app.js)
  function create(S, model, tools) {
    const { el, bubble, label, NAMES, ENDS, clock } = tools;
    const $ = id => document.getElementById(id);
    const R = window.RideBack.create(S, model);
    const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
    const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* no storage */ } };

    let home = read('wayHome'), ride = read('ride'), station = null, dataAt = 0, onChange = () => {};
    if (ride && !(Date.now() - ride.began < 3 * 3600e3)) ride = null;
    if (home && !(home.color in S.lines && (home.end === 0 || home.end === 1))) home = null;

    const inMin = ms => { const m = Math.round((ms - Date.now()) / 60e3); return m >= 1 ? `in ${m} min` : 'now'; };
    const about = ms => { const m = Math.max(1, Math.round(ms / 60e3)); return `${m} min`; };
    const name = t => t.destName || label(t.dest);
    const train = t => { const s = el('span', null, { class: 'train' }); s.append(bubble(t.color, t.stops[1] > t.stops[0]), name(t)); return s; };
    const strong = text => el('b', text);
    const step = (what, when) => { const li = el('li'), a = el('span'); a.append(...what); li.append(a, el('span', when)); return li; };
    const button = (text, fn, cls) => { const b = el('button', text, { class: cls || 'go', type: 'button' }); b.onclick = fn; return b; };
    const chip = c => el('span', c.worst >= 0 ? 'Safe' : 'Tight', { class: c.worst >= 0 ? 'chip safe' : 'chip tight' });

    // ---- the way home
    const select = $('home');
    function fillHomes() {
      const list = R.homes(station), key = station + (home ? home.color + home.end : '');
      if (select.dataset.key === key) return list;
      select.dataset.key = key;
      select.replaceChildren(el('option', 'Choose your line home', { value: '' }));
      for (const h of list) select.append(el('option', `${NAMES[h.color]} to ${ENDS[h.color][h.end]}`, { value: h.color + h.end }));
      select.value = home && list.some(h => h.color === home.color && h.end === home.end) ? home.color + home.end : '';
      return list;
    }
    select.onchange = () => {
      home = select.value ? { color: select.value.slice(0, -1), end: +select.value.slice(-1) } : null;
      write('wayHome', home); select.dataset.key = ''; onChange();
      $('advice').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    function start(c) {
      ride = { ...R.begin(home, station, c), began: Date.now() };
      write('ride', ride); onChange(true, station, c.station);
    }
    const stop = () => { ride = null; write('ride', null); onChange(true); };

    function option({ back, change: c, tight }) {
      const box = el('div', null, { class: 'option' }), head = el('h3', `Ride back to ${label(c.station)}`), ol = el('ol');
      head.append(chip(c));
      ol.append(
        step(['Take ', train(back)], inMin(R.arrival(back, station).mid)),
        step(['Get off at ', strong(label(c.station))], inMin(c.off.mid)),
        step(['Board ', train(c.train)], inMin(c.on.mid)));
      box.append(head, ol, el('p', `${about(c.gap)} to change trains${c.cross ? ', on another platform' : ''}. ${c.worst >= 0 ? 'You get home at the same time.' : 'You could miss your train.'}`), button('Start this ride', () => start(c)));
      if (tight) {
        const p = el('p', `You might make it to ${label(tight.station)}, but with only about ${about(tight.gap)} to change trains. `, { class: 'risk' });
        p.append(button('Try it', () => start(tight), 'link')); box.append(p);
      }
      return box;
    }

    // The rest of the trains going the other way, also the ones that don't work, with the reason.
    function other({ back, board, here, change: c, near }) {
      const row = el('div', null, { class: 'other' }), p = el('p');
      p.append(train(back), here ? ' here now' : ' ' + inMin(board.mid), el('br'));
      if (c) {
        const b = button('Start', () => start(c), 'plain');
        b.setAttribute('aria-label', `Start with the ${name(back)} train, get off at ${label(c.station)}`);
        p.append('Get off at ', strong(label(c.station)), `, ${about(c.gap)} to change${c.cross ? ' platforms' : ''}${c.worst < 0 ? ', which is tight' : ''}`);
        row.append(p, b);
      } else {
        p.append(near.gap === null ? `Too late to meet your train at ${label(near.station)}` : near.gap > 0 ? `Too close: about ${about(near.gap)} to change at ${label(near.station)}` : `Your train leaves ${label(near.station)} before this one gets there`);
        row.append(p);
      }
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
      else out.push(el('p', p.first.here ? "It's here, so there is no time to ride back for it." : "There isn't a safe way to ride back and still catch it, so stay here.", { class: 'stay' }));
      const rest = p.ways.filter(w => w !== p.best);
      if (rest.length) {
        const box = el('div', null, { class: 'option' });
        box.append(el('h4', p.best ? 'Other trains going the other way' : 'Trains going the other way'), ...rest.map(other)); out.push(box);
      }
      return out;
    }

    function riding(now) {
      const v = R.follow(ride, now), out = [], to = strong(label(v.target)), big = (...x) => { const h = el('h3', null, { class: 'big' }); h.append(...x); return h; };
      write('ride', ride);
      const yours = v.train ? train(v.train) : 'Your train';
      const extras = t => [t.length ? t.length + (t.length === 1 ? ' car' : ' cars') : '', t.platform ? 'platform ' + t.platform : ''].filter(Boolean).join(', ');
      if (v.note === 'sooner' && v.phase === 'ride') out.push(el('p', `The timing slipped. Get off sooner, at ${label(v.target)}.`, { class: 'alert', role: 'alert' }));
      if (v.note === 'missed' && v.phase !== 'done') out.push(el('p', 'Your train has already gone by. This is the one after it.', { class: 'alert', role: 'alert' }));
      if (v.phase === 'board' && v.board) {
        out.push(big('Take ', train(v.back)), el('p', [v.board.here ? "It's at the platform now" : 'It arrives ' + inMin(v.board.mid), extras(v.back)].filter(Boolean).join(', ') + `. Get off at ${label(v.target)}.`));
      } else if (v.phase === 'board' || v.phase === 'ride') {
        const c = v.change;
        out.push(big('Get off at ', to), el('p', c ? `You arrive ${inMin(c.off.mid)}. Your train comes about ${about(c.gap)} after you.` : 'BART is not listing one of your trains right now.'));
      } else if (v.phase === 'wait') {
        out.push(big('Wait at ', to), (() => { const p = el('p'); p.append(yours, v.on && v.on.lo !== undefined ? (v.on.here ? ' is here. Get on.' : ' arrives ' + inMin(v.on.mid)) : ''); if (v.train && extras(v.train) && v.on && !v.on.here) p.append(', ' + extras(v.train)); return p; })());
      } else out.push(big('Your train has left ', to), el('p', 'If you are on it, enjoy the ride home.'));
      if (v.change && v.phase !== 'done') { const p = el('p'); p.append(chip(v.change), v.change.cross ? 'You change platforms there.' : 'You stay on the same platform.'); out.push(p); }
      if (now - dataAt > 75e3) out.push(el('p', `No new data from BART since ${clock(dataAt)}.`, { class: 'alert' }));
      const row = el('div', null, { class: 'buttons' });
      if (v.phase === 'ride') row.append(button("I'm off the train", () => { R.off(ride); onChange(true); }));
      if (v.phase === 'done') row.append(button('Done', stop), button('I missed it', () => { if (!R.missed(ride)) stop(); else onChange(true); }, 'plain'));
      else row.append(button('Stop', stop, 'plain'));
      out.push(row);
      return { out, target: v.phase === 'done' ? null : v.target };
    }

    // Draws into the box, but only when something changed, so that buttons keep the focus.
    let drawn = '';
    function put(box, nodes) {
      const next = document.createElement('div'); next.append(...nodes);
      if (next.innerHTML === drawn && box.childNodes.length) return;
      const i = [...box.querySelectorAll('button')].indexOf(document.activeElement);
      drawn = next.innerHTML; box.replaceChildren(...nodes);
      if (i >= 0) { const b = box.querySelectorAll('button')[i]; if (b) b.focus(); }
    }

    return {
      update(boards, t) { R.update(boards, t); dataAt = t; },
      get active() { return !!ride; },
      onChange(fn) { onChange = fn; },
      // Returns the station to get off at, for the map.
      draw(id, now, live) {
        station = id;
        $('wayhome').hidden = !!ride || !live;
        if (ride) { const r = riding(now); put($('advice'), r.out); return r.target; }
        const nodes = advice(now, live);
        $('wayhome').hidden = !live || !R.homes(id).length;
        put($('advice'), nodes);
        return null;
      },
    };
  }
  window.RideView = { create };
})();
