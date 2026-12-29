// Run with: npm test
const test = require('node:test'), assert = require('node:assert');
const { create } = require('../public/leave.js');
const RideBack = require('../public/rideback.js');

// A made-up line. Trains take two minutes between stations. Times are in minutes; BART's windows are a minute wide.
const S = { lines: { BLUE: ['A', 'B', 'C', 'D'], RED: ['X', 'C', 'Y'], GREY: ['D', 'OAK'] } };
const pathIndex = Object.fromEntries(Object.entries(S.lines).map(([c, l]) => [c, Object.fromEntries(l.map((s, i) => [s, i]))]));
const min = 60e3, T0 = 1e12;
// `at`: BART says this many minutes to station B, as seen at minute t.
function train(at, t = 0, dest = 'D', stops = [0, 1, 2, 3]) {
  const due = T0 + (t + at) * min;
  return { key: 'BLUE+' + dest, color: 'BLUE', stops, arr: stops.map((_, n) => n * 120), next: 1, T: due - 2 * min, dest, destName: dest, win: { [stops[1]]: [due - min, due], [stops[2]]: [due + min, due + 2 * min] } };
}
function setup() {
  let list = [];
  const model = { pathIndex, fromBoards: () => list }, R = RideBack.create(S, model), L = create(S, model, R);
  const poll = (t, trains) => { list = trains; R.update({}, T0 + t * min); };
  return { L, poll, options: (t, walk, to = 'C') => L.trains('B', to, walk, T0 + t * min) };
}

test('counts back from the earliest arrival, with a minute to spare', () => {
  const { poll, options } = setup();
  poll(0, [train(15)]); // here in 14 to 15 minutes
  const [o] = options(0, 8);
  assert.equal((o.leave - T0) / min, 14 - 8 - 1);
  assert.equal(o.can, 'wait');
});

test('says which trains you can still make', () => {
  const { poll, options } = setup();
  poll(0, [train(5), train(8), train(20)]);
  assert.deepEqual(options(0, 8).map(o => o.can), ['no', 'now', 'wait']);
});

test('lists only trains that go to your stop without a change', () => {
  const { L, poll, options } = setup();
  poll(0, [train(10), train(12, 0, 'C', [0, 1, 2]), train(9, 0, 'A', [3, 2, 1, 0])]);
  assert.equal(options(0, 5, 'C').length, 2);
  assert.equal(options(0, 5, 'D').length, 1);
  assert.deepEqual(L.reach('C').sort(), ['A', 'B', 'D', 'X', 'Y']);
  assert.deepEqual(L.reach('D').sort(), ['A', 'B', 'C']); // the airport connector has no live times
});

test('follows its own train when that one runs late, and speaks once', () => {
  const { L, poll, options } = setup();
  poll(0, [train(15), train(30)]);
  let r = L.remind(options(0, 8)[0], 'B', 'C', 8);
  poll(1, [train(17, 1), train(29, 1)]); // 3 minutes later than before
  r = L.follow(r, T0 + min);
  assert.equal((r.leave - T0) / min, 17 - 8 - 1);
  assert.equal(L.news(r, T0 + 7.9 * min), null);
  assert.equal(L.news(r, T0 + 8 * min), 'leave');
  assert.equal(L.news(r, T0 + 10.5 * min, true), 'late'); // here by 18, and the walk is 8
  assert.equal(L.news(r, T0 + 10.5 * min, false), null);
  assert.equal(L.news(L.tell(r, 'leave', T0 + 8 * min), T0 + 9 * min), null);
});

test('finds its train again after the page is reloaded', () => {
  const { L, poll, options } = setup();
  poll(0, [train(15), train(30)]);
  const { id, ...saved } = L.remind(options(0, 8)[1], 'B', 'C', 8);
  const after = setup();
  after.poll(2, [train(13, 2), train(29, 2)]);
  const r = after.L.follow(JSON.parse(JSON.stringify(saved)), T0 + 2 * min);
  assert.equal((r.hi - T0) / min, 31);
});

test('says when BART stops listing the train, but not for one missing answer', () => {
  const { L, poll, options } = setup();
  poll(0, [train(15), train(30)]);
  let r = L.remind(options(0, 8)[0], 'B', 'C', 8);
  poll(1, [train(29, 1)]);
  r = L.follow(r, T0 + min);
  assert.equal(L.news(r, T0 + min), null);
  poll(1.4, [train(13.6, 1.4), train(28.6, 1.4)]);
  assert.equal(L.follow(r, T0 + 1.4 * min).missing, null);
  poll(2.1, [train(28, 2.1)]);
  r = L.follow(r, T0 + 2.1 * min);
  assert.equal(L.news(r, T0 + 2.1 * min), 'gone');
  assert.equal(L.news(L.tell(r, 'gone', T0 + 2.1 * min), T0 + 3 * min), null);
});

test('a train that leaves the board as it arrives is not called canceled', () => {
  const { L, poll, options } = setup();
  poll(0, [train(5)]);
  let r = L.remind(options(0, 1)[0], 'B', 'C', 1);
  poll(4.2, []);
  r = L.follow(r, T0 + 4.2 * min);
  assert.equal(r.gone, false);
  assert.equal(L.over(r, T0 + 6.1 * min), true);
});

test('the reminder ends when its train leaves the station, and does not move to a later one', () => {
  const { L, poll, options } = setup();
  poll(0, [train(5), train(20)]);
  let r = { ...L.remind(options(0, 1)[0], 'B', 'C', 1, true), told: 'leave' };
  // In the station: BART shows "Leaving" until it has gone.
  const leaving = { ...train(5), leaving: true, win: { 1: [T0 + 4 * min, T0 + 5 * min], 2: [T0 + 6 * min, T0 + 7 * min] } };
  poll(5, [leaving, train(15, 5)]);
  r = L.advance(L.follow(r, T0 + 5 * min), T0 + 5 * min);
  assert.equal(r.told, 'leave');
  assert.equal(L.over(r, T0 + 5 * min), false);
  // Gone: listed only at the stations after this one, or nowhere.
  poll(5.4, [{ ...train(5), next: 2, win: { 2: [T0 + 6 * min, T0 + 7 * min] } }, train(14.6, 5.4)]);
  assert.equal(L.follow(r, T0 + 5.4 * min), null);
  poll(5.8, [train(14.2, 5.8)]);
  assert.equal(L.follow(r, T0 + 5.8 * min), null);
});

test('a reminder for the next train moves on when that one is gone', () => {
  const { L, poll, options } = setup();
  poll(0, [train(15), train(30)]);
  const [first] = options(0, 8), chosen = L.remind(first, 'B', 'C', 8);
  const after = r => { for (const t of [1, 2.1]) { poll(t, [train(30 - t, t)]); r = L.advance(L.follow(r, T0 + t * min), T0 + t * min); } return r; };
  const r = after(L.remind(first, 'B', 'C', 8, true));
  assert.equal((r.leave - T0) / min, 29 - 8 - 1);
  assert.equal(r.moved, 'gone');
  assert.equal(r.next, true);
  assert.equal(L.news(r, T0 + 2.1 * min), null);
  const other = setup(); // one the rider chose stays, and they are told
  other.poll(0, [train(15), train(30)]);
  let mine = other.L.remind(other.options(0, 8)[0], 'B', 'C', 8);
  for (const t of [1, 2.1]) { other.poll(t, [train(30 - t, t)]); mine = other.L.advance(other.L.follow(mine, T0 + t * min), T0 + t * min); }
  assert.equal(mine.gone, true);
  assert.equal(chosen.next, false);
});

test('it also moves on when you can no longer catch the train, or can catch a sooner one', () => {
  const { L, poll, options } = setup();
  poll(0, [train(8), train(15), train(30)]);
  const r = L.remind(options(0, 8)[1], 'B', 'C', 8, true);
  const slow = L.advance(L.walking(r, 20), T0);
  assert.deepEqual([(slow.hi - T0) / min, slow.moved], [30, 'missed']);
  assert.equal(L.advance(r, T0).id, r.id);
  poll(1, [train(11, 1), train(14, 1), train(29, 1)]); // the first is now 4 minutes later
  const soon = L.advance(L.follow(r, T0 + min), T0 + min);
  assert.deepEqual([(soon.hi - T0) / min, soon.moved], [12, 'sooner']);
  // Not once you are on your way.
  assert.equal(L.advance({ ...r, told: 'leave' }, T0 + 20 * min).id, r.id);
});

test('one more message for someone who has not left, with the next train, and then no more', () => {
  const { L, poll, options } = setup(), names = { station: 'Embarcadero', train: 'Dublin' };
  poll(0, [train(15), train(30)]);
  let r = L.tell(L.remind(options(0, 8)[0], 'B', 'C', 8, true), 'leave', T0 + 5 * min);
  assert.equal(L.news(r, T0 + 6.9 * min, true), null);
  assert.equal(L.news(r, T0 + 7 * min, true), 'again'); // here by 15, with an 8 minute walk
  poll(7, [train(8, 7), train(23, 7)]);
  const m = L.message(r, 'again', T0 + 7 * min, true, names, L.after(r, T0 + 7 * min));
  assert.equal(m.title, "Haven't left yet?");
  assert.match(m.body, /^The next train gets to Embarcadero at about \d+:\d\d [AP]M\. Leave at \d+:\d\d [AP]M\.$/);
  assert.equal(L.advance(r, T0 + 7 * min).id, r.id);
  r = L.tell(r, 'again', T0 + 7 * min);
  for (const t of [8, 10, 14]) assert.equal(L.news(r, T0 + t * min, true), null);
  assert.equal(L.news({ ...r, gone: true }, T0 + 8 * min, true), null);
  poll(8, [train(7, 8)]); // nothing later is listed, so there is nothing to say
  assert.equal(L.message(r, 'again', T0 + 8 * min, true, names, L.after(r, T0 + 8 * min)), null);
});

test('a longer walk means leaving earlier', () => {
  const { L, poll, options } = setup();
  poll(0, [train(15)]);
  const r = L.walking(L.remind(options(0, 8)[0], 'B', 'C', 8), 10);
  assert.equal((r.leave - T0) / min, 14 - 10 - 1);
});

test('the message says so when live times have stopped', () => {
  const { L } = setup(), r = { mid: T0 + 10 * min, walk: 8 }, names = { station: 'Embarcadero', train: 'Dublin' };
  assert.deepEqual(L.message(r, 'leave', T0, true, names), { title: 'Leave now for Embarcadero', body: 'Your Dublin train gets there in about 10 min. Your walk is 8 min.' });
  assert.match(L.message(r, 'leave', T0, false, names).body, /live times are unavailable/);
});
