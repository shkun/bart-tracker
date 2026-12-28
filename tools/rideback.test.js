// Run with: npm test
const test = require('node:test'), assert = require('node:assert');
const { create } = require('../public/rideback.js');

// A made-up line with stations A B C D and home beyond A. Trains out go A to D, trains home go D to A.
// Times are in minutes; BART's windows are a minute wide.
const S = { lines: { BLUE: ['Z', 'EMBR', 'MONT', 'POWL', 'WOAK'], GREY: [] } };
const pathIndex = { GREY: {}, BLUE: { Z: 0, EMBR: 1, MONT: 2, POWL: 3, WOAK: 4 } };
const min = 60e3, T0 = 1e12;
function train(dir, times) { // times: station index -> earliest minute
  const stops = dir > 0 ? [0, 1, 2, 3, 4] : [4, 3, 2, 1, 0], win = {};
  for (const i in times) win[i] = [T0 + (times[i] - 1) * min, T0 + times[i] * min];
  const k = stops.findIndex(i => i in times);
  return { key: 'BLUE' + dir, color: 'BLUE', stops, arr: stops.map((_, n) => n * 120), win, next: k, T: T0 + times[stops[k]] * min - k * 2 * min, dest: '' };
}
function setup() {
  let trains = [];
  const R = create(S, { pathIndex, fromBoards: () => trains });
  return { R, poll(t, list) { trains = list; R.update({}, T0 + t * min); } };
}
const home = { color: 'BLUE', end: 0 };
// The train out leaves Embarcadero at 2 and calls at Montgomery 4, Powell 6. The train home calls at Powell `p`, two minutes a stop.
const out = d => train(1, { 1: 2 + d, 2: 4 + d, 3: 6 + d, 4: 8 + d });
const back = p => train(-1, { 3: p, 2: p + 2, 1: p + 4 });

test('picks the farthest station that is safe even at the ends of both windows', () => {
  const { R, poll } = setup();
  poll(0, [out(0), back(8)]); // Powell: out by 6 at the latest, home from 7 at the earliest: exactly the minute needed
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best.change.station, 'POWL');
  assert.equal(p.best.change.worst, 0);
});

test('a change that only works on average is tight, and the safe one is nearer', () => {
  const { R, poll } = setup();
  poll(0, [out(0), back(7)]);
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best.tight.station, 'POWL');
  assert.equal(p.best.change.station, 'MONT');
});

test('stay put when nothing is safe', () => {
  const { R, poll } = setup();
  poll(0, [out(0), back(2)]);
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best, null);
});

test('a station with separate platforms needs a minute more', () => {
  const at = first => {
    const { R, poll } = setup();
    poll(0, [out(0), train(-1, { 4: first, 3: first + 2, 2: first + 4, 1: first + 6 })]);
    return R.plan(home, 'EMBR', T0).best.change.station;
  };
  assert.equal(at(10), 'POWL'); // one minute at West Oakland is not enough
  assert.equal(at(11), 'WOAK');
});

test('a train already in the station is too late to board', () => {
  const { R, poll } = setup();
  poll(0, [{ ...out(-2), leaving: true }, back(8)]);
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best, null);
  assert.equal(p.ways.length, 1); // still listed
});

test('home can be any line and direction with stations behind you', () => {
  const { R } = setup();
  assert.deepEqual(R.homes('EMBR'), [{ color: 'BLUE', end: 0 }, { color: 'BLUE', end: 1 }]);
  assert.deepEqual(R.homes('Z'), []);
});

test('takes the very next train, of any line, even when a later one goes as far', () => {
  const { R, poll } = setup();
  const slow = train(1, { 1: 1, 2: 4, 3: 12, 4: 14 }); // only gets as far as Montgomery in time
  poll(0, [{ ...out(1.5), key: 'c', dest: 'c' }, { ...out(0.5), key: 'b', dest: 'b' }, { ...slow, key: 'a', dest: 'a' }, back(11)]);
  const p = R.plan(home, 'EMBR', T0);
  assert.deepEqual([p.best.back.dest, p.best.change.station], ['a', 'MONT']);
  assert.deepEqual(p.ways.map(w => [w.back.dest, w.change.station]), [['a', 'MONT'], ['b', 'POWL'], ['c', 'POWL']]);
});

test('a train that cannot make the change is listed, not suggested', () => {
  const { R, poll } = setup();
  poll(0, [{ ...train(1, { 1: 1, 2: 10, 3: 12, 4: 14 }), key: 'a', dest: 'a' }, { ...out(0), key: 'b', dest: 'b' }, back(8)]);
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best.back.dest, 'b');
  assert.deepEqual(p.ways.map(w => [w.back.dest, w.change && w.change.station, w.near.station]), [['a', null, 'MONT'], ['b', 'POWL', 'MONT']]);
});

test('a train that leaves after yours has passed the next stop is still listed', () => {
  const { R, poll } = setup();
  poll(0, [out(0), train(-1, { 1: 4 })]);
  const p = R.plan(home, 'EMBR', T0);
  assert.equal(p.best, null);
  assert.deepEqual(p.ways.map(w => w.near), [{ station: 'MONT', gap: null }]);
});
