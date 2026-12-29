// Makes fake live boards from the timetable, then checks that trains are found where they really are.
const test = require('node:test');
const assert = require('node:assert');
const { S, lastDate, last, later, at } = require('./days.js');
const { create } = require('../public/trains.js');

const [SUN, MON, TUE] = [0, 1, 2].map(last);
function fakeEtd(model, now) {
  const station = Object.keys(S.stations).map(abbr => {
    const est = [];
    for (const e of model.timetableBoard(abbr, now, 999)) {
      if (e.color === 'GREY') continue;
      if (est.filter(x => x.k === e.color + e.dest).length >= 3) continue; // BART lists about three per destination
      est.push({ k: e.color + e.dest, abbreviation: e.dest, destination: e.dest, estimate: [{ minutes: e.minutes ? String(e.minutes) : 'Leaving', color: e.color, length: '8', delay: '0', cancelflag: '0' }] });
    }
    return { abbr, etd: est };
  });
  return { root: { station } };
}

// The last one is after the timetable has ended.
for (const [name, date, time] of [['Monday', MON, '08:10:00'], ['Monday', MON, '17:33:20'], ['Sunday', SUN, '11:05:00'], ['Tuesday', TUE, '00:20:00'], ['later Wednesday', later(last(3), 35), '09:00:00']]) {
  const when = `${name} ${date} ${time}`;
  test('finds the trains on ' + when, () => {
    const now = at(date, time), model = create(S, now);
    const real = model.timetable(now).filter(t => t.color !== 'GREY');
    const got = model.fromBoards(model.parseEtd(fakeEtd(model, now)), now);
    const x = t => { const l = model.locate(t, now); return l.a + (l.b - l.a) * l.f; };
    const left = [...got]; let miss = 0, worst = 0;
    for (const r of real) {
      const i = left.map((g, i) => [Math.abs(x(g) - x(r)), i]).filter(([, i]) => left[i].color === r.color && left[i].dest === r.dest).sort((a, b) => a[0] - b[0])[0];
      if (!i || i[0] > 1.5) { const l = model.locate(r, now); if (l.b !== r.stops.at(-1) && l.k) miss++; continue; }
      worst = Math.max(worst, i[0]); left.splice(i[1], 1);
    }
    console.log(when, { real: real.length, got: got.length, miss, phantom: left.length, worst: +worst.toFixed(2) });
    assert.ok(real.length > 0);
    assert.ok(miss <= 1, 'missed ' + miss);
    assert.ok(left.length <= 2, 'phantoms ' + left.length);
  });
}

test("reads BART's own time on its answer", () => {
  const model = create(S), said = (date, time) => model.saidAt({ root: { date, time } });
  assert.strictEqual(said('12/28/2026', '02:02:17 AM PST'), Date.parse('2026-12-28T02:02:17-08:00'));
  assert.strictEqual(said('12/28/2026', '12:05:00 AM PST'), Date.parse('2026-12-28T00:05:00-08:00'));
  assert.strictEqual(said('07/04/2027', '12:30:00 PM PDT'), Date.parse('2027-07-04T12:30:00-07:00'));
  assert.strictEqual(said('07/04/2027', '11:59:59 PM PDT'), Date.parse('2027-07-04T23:59:59-07:00'));
  for (const root of [undefined, {}, { date: '', time: '' }]) assert.strictEqual(model.saidAt({ root }), null);
});

test('a train keeps its identity and finishes its last hop', () => {
  const model = create(S, at(MON, '08:00:00')); let trains = [], jumps = 0;
  const pos = new Map();
  for (let now = at(MON, '08:00:00'), end = now + 40 * 60e3; now < end; now += 20e3) {
    trains = model.merge(trains, model.fromBoards(model.parseEtd(fakeEtd(model, now)), now), now);
    for (const t of trains) { t.show = t.T; const l = model.locate(t, now), x = l.a + (l.b - l.a) * l.f; if (pos.has(t.id) && Math.abs(pos.get(t.id) - x) > 1.6) jumps++; pos.set(t.id, x); }
  }
  console.log({ ids: pos.size, jumps });
  assert.ok(jumps < 5);
});

test('trains keep moving between stations, never backwards, and stay close to the timetable', () => {
  const model = create(S, at(MON, '08:00:00')); let trains = [], still = 0, back = 0, seen = 0;
  const off = []; // distance from the real train, in stations
  const last = new Map(), start = at(MON, '08:00:00');
  for (let now = start; now < start + 20 * 60e3; now += 1000) {
    // BART's whole minutes stay the same for a few updates in a row.
    if ((now - start) % 20e3 === 0) trains = model.merge(trains, model.fromBoards(model.parseEtd(fakeEtd(model, now)), now), now);
    for (const t of trains) {
      model.correct(t, 1, now);
      const l = model.locate(t, now), x = (l.a + (l.b - l.a) * l.f) * Math.sign(t.stops[1] - t.stops[0]), p = last.get(t.id) || { x, n: 0 };
      if (x < p.x - 1e-6) back++;
      const n = !l.stopped && l.f > 0.02 && l.f < 0.98 && x - p.x < 1e-4 ? p.n + 1 : 0;
      still = Math.max(still, n); last.set(t.id, { x, n });
      if (now > start + 5 * 60e3 && now % 10e3 === 0) {
        const real = model.timetable(now, t.color).filter(r => r.dest === t.dest).map(r => { const q = model.locate(r, now); return Math.abs((q.a + (q.b - q.a) * q.f) * Math.sign(t.stops[1] - t.stops[0]) - x); });
        if (real.length && t.next && t.next < t.stops.length - 1) { seen++; off.push(Math.min(...real)); }
      }
    }
  }
  console.log({ still, back, median: off.sort((a, b) => a - b)[off.length >> 1].toFixed(2), worst: off.at(-1).toFixed(2) });
  assert.ok(seen > 0);
  assert.ok(still <= 3, 'stood still for ' + still + ' s');
  assert.strictEqual(back, 0);
  assert.ok(off.at(-1) < 1, 'off by ' + off.at(-1) + ' stations');
});

test('every day has trains, holidays and the days after the timetable ends too', () => {
  const start = S.services.reduce((m, s) => (s.start < m ? s.start : m), lastDate);
  const model = create(S, at(start, '12:00:00'));
  for (let d = start; d <= later(lastDate, 14); d = later(d, 1)) assert.ok(model.timetable(at(d, '12:00:00')).length > 0, d);
  assert.strictEqual(model.timetable(at(MON, '03:20:00')).length, 0);
  assert.ok(model.nextStart(at(MON, '03:20:00')) > 0);
});

test('running times come from the timetable in use that day', () => {
  const trip = secs => ['BLUE', 'S', ['A', 'B'], [0, 0, secs, secs]];
  const service = (start, end, p) => ({ days: '1111111', start, end, add: [], drop: [], trips: [[p, 36000]] });
  const two = { lines: { BLUE: ['A', 'B'] }, patterns: [trip(100), trip(200)], services: [service('20270101', '20270110', 0), service('20270111', '20270808', 1)] };
  const time = date => create(two, at(date, '12:00:00')).profile['BLUE+'].arr[1];
  assert.deepStrictEqual(['20270110', '20270111', '20271001'].map(time), [100, 200, 200]);
});

test('calls the San Francisco airport by one name', () => {
  const now = at(MON, '08:10:00'), model = create(S, now), etd = (destination, abbreviation) => ({ destination, abbreviation, estimate: [{ minutes: '5', color: 'YELLOW' }] });
  const names = model.parseEtd({ root: { station: [{ abbr: 'EMBR', etd: [etd('SF Airport', 'SFIA'), etd('SFO/Millbrae', 'MLBR'), etd('Antioch', 'ANTC')] }] } }).EMBR.map(e => e.destName);
  assert.deepStrictEqual(names, ['SFO Airport', 'SFO/Millbrae', 'Antioch']);
});
