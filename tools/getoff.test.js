// Run with: npm test
const test = require('node:test'), assert = require('node:assert');
const RideBack = require('../public/rideback.js'), GetOff = require('../public/getoff.js');

// A made-up line. You are at EMBR, and home is towards Z. Times are in minutes; BART's windows are a minute wide.
const S = { lines: { BLUE: ['Z', 'EMBR', 'MONT', 'POWL', 'WOAK'], GREY: [] } };
const pathIndex = { GREY: {}, BLUE: { Z: 0, EMBR: 1, MONT: 2, POWL: 3, WOAK: 4 } };
const min = 60e3, T0 = 1e12;
function train(end, times, dest) { // times: station index -> latest minute, since T0
  const stops = end ? [0, 1, 2, 3, 4] : [4, 3, 2, 1, 0], win = {};
  for (const i in times) win[i] = [T0 + (times[i] - 1) * min, T0 + times[i] * min];
  const k = stops.findIndex(i => i in times);
  return { key: `BLUE${end ? '+' : '-'}${dest}`, color: 'BLUE', stops, arr: stops.map((_, n) => n * 120), win, next: k, T: T0 + times[stops[k]] * min - k * 2 * min, dest };
}
// The train back leaves EMBR at 5 and gets to MONT at 7, POWL at 9 and WOAK at 11, unless late. Only what is ahead is listed.
const ahead = (t, times) => Object.fromEntries(Object.entries(times).filter(([, m]) => m > t));
const out = (t, late = 0) => train(1, ahead(t, { 1: 5 + late, 2: 7 + late, 3: 9 + late, 4: 11 + late }), 'WOAK');
// The train home gets to POWL at `p`, MONT two minutes later and EMBR two after that.
const home = (t, p) => train(0, ahead(t, { 3: p, 2: p + 2, 1: p + 4 }), 'Z');
const names = { station: s => s, train: t => t.dest };

function setup() {
  let list = [];
  const model = { pathIndex, fromBoards: () => list }, R = RideBack.create(S, model), G = GetOff.create(S, model, R), said = [];
  let r = null;
  const w = {
    G, R, said, get r() { return r; }, set r(x) { r = x; },
    // BART's answer at minute t, and what the rider is told then.
    poll(t, trains) {
      list = trains; R.update({}, T0 + t * min);
      if (r) r = G.follow(r, T0 + t * min);
      const what = r && G.news(r, T0 + t * min);
      if (what) { said.push([t, what, G.message(r, what, true, names, G.after(r))]); r = G.tell(r, what); }
      return r;
    },
    set(t, trains) { w.poll(t, trains); const { best } = R.plan({ color: 'BLUE', end: 0 }, 'EMBR', T0 + t * min); r = G.remind(best, 'EMBR'); return r; },
  };
  return w;
}

test('tells you to get off one stop before, once, and ends when your train home has left', () => {
  const w = setup(), trains = t => [out(t), home(t, 13)];
  const r = w.set(0, trains(0));
  assert.equal(r.off, 'POWL');
  assert.equal((r.due - T0) / min, 6); // the train is at MONT in 6 to 7 minutes
  for (let t = 1; t <= 13; t++) w.poll(t, trains(t));
  assert.deepEqual(w.said.map(x => x.slice(0, 2)), [[6, 'off']]);
  assert.deepEqual(w.said[0][2], { title: 'Get off at POWL', body: "It's the stop after MONT. Your Z train gets there about 4 min after you." });
  assert.equal(w.r, null);
});

test('comes as you board when you get off at the very next stop', () => {
  const w = setup(), trains = t => [out(t), home(t, 9)]; // you'd meet it at POWL, so MONT is the farthest
  const r = w.set(0, trains(0));
  assert.equal(r.off, 'MONT');
  assert.equal((r.due - T0) / min, 4); // at EMBR in 4 to 5 minutes, not before
});

test('comes at least two minutes ahead where stops are close together', () => {
  const w = setup(), quick = train(1, { 1: 3, 2: 9, 3: 10, 4: 11 }, 'WOAK');
  const r = w.set(0, [quick, home(0, 14)]);
  assert.equal(r.off, 'POWL');
  assert.equal((r.due - T0) / min, 7); // POWL in 9 to 10; MONT only in 8 to 9
});

test('when the change gets too tight, a nearer station is told at once, and then to get off there', () => {
  const w = setup();
  w.set(0, [out(0), home(0, 13)]);
  w.poll(1, [out(1), home(1, 9)]); // now both get to POWL together
  assert.equal(w.r.off, 'MONT');
  assert.equal(w.said[0][1], 'change');
  assert.deepEqual(w.said[0][2], { title: 'Change of plan: get off at MONT', body: "POWL is too tight now. Your Z train gets there about 4 min after you. You'll be told again one stop before." });
  for (let t = 2; t <= 11; t++) w.poll(t, [out(t), home(t, 9)]);
  assert.deepEqual(w.said.map(x => x.slice(0, 2)), [[1, 'change'], [4, 'off']]);
  assert.equal(w.said[1][2].title, 'Get off at MONT');
});

test('a change of plan just before you get off is one message, not two', () => {
  const w = setup();
  w.set(0, [out(0), home(0, 13)]);
  w.poll(3, [out(3), home(3, 9)]); // MONT is told from minute 4 on
  assert.deepEqual(w.said.map(x => x.slice(0, 2)), [[3, 'off']]);
  assert.equal(w.said[0][2].title, 'Change of plan: get off at MONT');
  assert.match(w.said[0][2].body, /^It's the stop after EMBR\. POWL is too tight now\./);
  for (let t = 4; t <= 11; t++) w.poll(t, [out(t), home(t, 9)]);
  assert.equal(w.said.length, 1);
});

test('a change that is only a little tight has to stay so before the plan changes', () => {
  const w = setup(), some = (t, p) => w.poll(t, [out(t), home(t, p)]);
  w.set(0, [out(0), home(0, 13)]);
  some(1, 10); // a minute between them, and that is what it takes on average
  assert.equal(w.r.off, 'POWL');
  some(1.3, 13);
  some(1.6, 10);
  assert.equal(w.r.off, 'POWL');
  some(2.5, 10);
  assert.equal(w.r.off, 'MONT');
});

test('stays with the plan when it is too late for another, and says that you may miss your train', () => {
  const w = setup(), late = t => home(t, 25);
  w.set(0, [out(0), home(0, 13), late(0)]);
  w.poll(5.9, [out(5.9), home(5.9, 9), late(5.9)]); // MONT is only seconds away
  assert.equal(w.r.off, 'POWL');
  w.poll(6, [out(6), home(6, 9), late(6)]);
  assert.match(w.said[0][2].body, /^It's the stop after MONT\. Your Z train may leave before you get there\. The next one comes at about \d+:\d\d [AP]M\.$/);
});

test('moves to the next train home when yours is canceled, and tells you nothing extra', () => {
  const w = setup(), rest = t => [out(t), home(t, 25)];
  w.set(0, [...rest(0), home(0, 13)]);
  w.poll(1, rest(1));
  assert.equal(w.r.moved, undefined); // one missing answer is not enough
  w.poll(2, rest(2));
  assert.equal(w.r.moved, true);
  w.poll(6, rest(6));
  assert.equal(w.said.length, 1);
  assert.match(w.said[0][2].body, /gets there about 16 min after you/);
});

test('says when the train back is canceled before you board, and stops', () => {
  const w = setup(), late = t => train(1, ahead(t, { 1: 8, 2: 10, 3: 12, 4: 14 }), 'WOAK'), h = t => home(t, 17);
  w.set(0, [late(0), h(0)]);
  w.poll(1, [h(1)]);
  assert.equal(w.said.length, 0);
  w.poll(2, [h(2)]);
  assert.deepEqual([w.said[0][1], w.said[0][2].title], ['gone', 'Check your ride back']);
  w.poll(3, [h(3)]); w.poll(11, [h(11)]);
  assert.equal(w.said.length, 1);
});

test('uses the last times when the train you are on disappears', () => {
  const w = setup(), h = t => home(t, 17), slow = t => train(1, ahead(t, { 1: 1, 2: 8, 3: 12, 4: 14 }), 'WOAK');
  w.set(0, [slow(0), h(0)]);
  w.poll(2, [slow(2), h(2)]);
  for (const t of [3, 4, 5, 6]) w.poll(t, [h(t)]);
  assert.equal(w.said.length, 0);
  w.poll(7, [h(7)]);
  assert.match(w.said[0][2].body, /no longer lists the train you're on/);
});

test('says when live times have stopped, and nothing once you should be there', () => {
  const { G, ...w } = setup();
  const r = w.set(0, [out(0), home(0, 13)]);
  assert.equal(G.news(r, T0 + 6 * min), 'off');
  assert.match(G.message(r, 'off', false, names, null).body, /live times are unavailable/);
  assert.equal(G.news(r, T0 + 10 * min), null);
  assert.equal(G.over(r, T0 + 13 * min), false);
  assert.equal(G.over(r, T0 + 14.1 * min), true);
});

test('finds its trains again after the page is reloaded', () => {
  const a = setup(), { backId, trainId, ...saved } = a.set(0, [out(0), home(0, 13), home(0, 25)]);
  const b = setup();
  b.R.update({}, T0); b.r = JSON.parse(JSON.stringify(saved));
  b.poll(1, [out(1, 1), home(1, 14), home(1, 25)]);
  assert.equal((b.r.at[1] - T0) / min, 10);
  assert.equal((b.r.on[1] - T0) / min, 14);
});

test('the feed looks every minute on the way, and exactly when it is time', () => {
  const { G, ...w } = setup(), r = w.set(0, [out(0), home(0, 13)]), look = t => (G.lookAt(r, T0 + t * min) - T0) / min;
  assert.equal(look(0), 1);
  assert.equal(look(5), 6);
  assert.equal(look(4.8), 6);
  assert.equal((G.lookAt({ ...r, board: [T0 + 40 * min, T0 + 41 * min], due: T0 + 44 * min }, T0) - T0) / min, 5);
});
