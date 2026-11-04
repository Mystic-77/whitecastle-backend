'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGame, apply, run, scorePlayer, GameError, COLORS, DATASETS } = require('../engine/game');
const { randomAction } = require('../engine/bot');

// get a game past the starting-card draft
function started(players, seed = 1) {
  let g = createGame({ players, seed });
  while (g.phase === 'setup') g = apply(g, randomAction(g));
  while (g.prompt) g = apply(g, randomAction(g));
  return g;
}
const place = (g, over) => apply(g, { type: 'place', player: g.turnOrder[g.cur], ...over });
// run extra ops for a player on a copy of g, as if a card had just resolved
const withOps = (g, player, ops) => {
  const h = structuredClone(g);
  h.stack.push({ player, ops, i: 0 });
  run(h);
  return h;
};
const settle = (g) => { while (g.prompt) g = apply(g, randomAction(g)); return g; };

test('setup: bridges, castle and decks follow the rulebook', () => {
  for (const n of [2, 3, 4]) {
    const g = createGame({ players: n, seed: 7 });
    for (const c of COLORS) {
      assert.equal(g.bridges[c].length, n + 1, `${n}p: n+1 dice per colour`);
      assert.deepEqual(g.bridges[c], [...g.bridges[c]].sort((a, b) => a - b), 'ascending left to right');
      assert.equal(g.gardens[c].length, 2, 'one plant + one stone garden per bridge');
    }
    assert.equal(g.yards.length, 4);
    assert.equal(g.startPairs.length, n + 1);
    for (const room of Object.values(g.rooms)) {
      assert.ok(new Set(room.slots).size >= 2, 'each room has at least 2 die colours');
      assert.ok(room.card);
    }
    assert.equal(g.well.tiles.length, 2);
    assert.equal(g.setupOrder[0], g.turnOrder[n - 1], 'starting cards are picked in reverse turn order');
  }
});

test('setup: same seed gives the same game', () => {
  assert.deepEqual(createGame({ players: 3, seed: 99 }), createGame({ players: 3, seed: 99 }));
  assert.notDeepEqual(createGame({ players: 3, seed: 99 }), createGame({ players: 3, seed: 100 }));
});

test('setup: two players remove the diamond-marked castle cards', () => {
  const g2 = createGame({ players: 2, seed: 3 });
  const g3 = createGame({ players: 3, seed: 3 });
  const total = (g) => g.decks.steward.length + g.decks.diplomat.length;
  assert.ok(total(g2) < total(g3));
});

test('only the two ends of a bridge can be taken, and the gap closes up', () => {
  const g = started(3);
  const before = [...g.bridges.coral];
  const wellPlay = (end) => place(g, { bridge: 'coral', end, space: { kind: 'well' } });
  assert.deepEqual(settle(wellPlay('left')).bridges.coral, before.slice(1));
  assert.deepEqual(settle(wellPlay('right')).bridges.coral, before.slice(0, -1));
  assert.throws(() => place(g, { bridge: 'coral', end: 'middle', space: { kind: 'well' } }), GameError);
});

test('placing a die pays or gains the difference to the value underneath', () => {
  let g = started(3, 5);
  // the well is always value 1: a die showing v gives v-1 coins
  const v = g.bridges.black[0];
  const coins = g.players[g.turnOrder[g.cur]].coins;
  const seals = g.players[g.turnOrder[g.cur]].seals;
  const after = settle(place(g, { bridge: 'black', end: 'left', space: { kind: 'well' } }));
  const p = after.players[g.turnOrder[g.cur]];
  assert.ok(p.coins >= coins + v - 1, 'gained at least die-1 coins');
  assert.ok(p.seals >= seals, 'well gives a seal');
  assert.equal(after.well.dice.length, 1);
});

test('cannot place a die you cannot afford', () => {
  const g = started(3, 5);
  const pi = g.turnOrder[g.cur];
  g.players[pi].coins = 0;
  g.bridges.coral = [1, 1, 1, 1];
  g.outside[0].printed = 6; // placing a 1 on a 6 would cost 5
  assert.throws(() => place(g, { bridge: 'coral', end: 'left', space: { kind: 'outside', id: 0 } }), /need 5 coins/);
});

test('stacking: max 2 dice per space, none at all with 2 players', () => {
  for (const [n, cap] of [[2, 1], [3, 2], [4, 2]]) {
    const g = started(n, 11);
    g.outside[0].dice = Array.from({ length: cap }, () => ({ color: 'coral', value: 1, player: 0 }));
    g.players.forEach((p) => (p.coins = 20));
    assert.throws(() => place(g, { bridge: 'black', end: 'left', space: { kind: 'outside', id: 0 } }), /full/, `${n}p`);
  }
});

test('a colour may only go to a castle room that has an action for it', () => {
  const g = started(3, 2);
  g.players.forEach((p) => (p.coins = 20));
  const room = Object.values(g.rooms).find((r) => !r.slots.includes('coral') || !r.slots.includes('white'));
  const missing = ['coral', 'black', 'white'].find((c) => !room.slots.includes(c));
  assert.throws(() => place(g, { bridge: missing, end: 'left', space: { kind: 'castle', id: room.id } }), /no action/);
});

test('taking from the left end triggers the lantern reward, the right end does not', () => {
  const base = started(3, 8);
  const pi = base.turnOrder[base.cur];
  base.players[pi].lantern = [{ src: 't', ops: [{ gain: { cp: 5 } }] }];
  const left = settle(place(base, { bridge: 'white', end: 'left', space: { kind: 'well' } }));
  const right = settle(place(base, { bridge: 'white', end: 'right', space: { kind: 'well' } }));
  assert.equal(left.players[pi].cp - right.players[pi].cp, 5);
});

test('resources cap at 7 and seals at 5; seals exchange any time', () => {
  const g = started(2, 4);
  const p = g.players[0];
  p.res.food = 6; p.seals = 4;
  const h = withOps(g, 0, [{ gain: { food: 5, seal: 5 } }]);
  assert.equal(h.players[0].res.food, 7);
  assert.equal(h.players[0].seals, 5);
  const c = apply(h, { type: 'exchange', player: 0, kind: 'coin' });
  assert.equal(c.players[0].seals, 4);
  assert.equal(c.players[0].coins, h.players[0].coins + 1);
  const r = apply(h, { type: 'exchange', player: 0, kind: 'resource', res: 'iron' });
  assert.equal(r.players[0].seals, 3);
  assert.equal(r.players[0].res.iron, h.players[0].res.iron + 1);
  assert.throws(() => apply(g, { type: 'exchange', player: 1, kind: 'resource', res: 'iron' }), /2 seals/);
});

test('passage of time: checkpoints cost seals and block without them', () => {
  const g = started(2, 4);
  const cp = DATASETS.placeholder.passage.checkpoints[0];
  const p = g.players[0];
  p.pos = cp.pos - 1;
  g.track = { [p.pos]: [0], 0: [1] };
  g.players[1].pos = 0;
  p.seals = 0;
  const stuck = withOps(g, 0, [{ gain: { influence: 3 } }]);
  assert.equal(stuck.prompt, null);
  assert.equal(stuck.players[0].pos, cp.pos - 1, 'no seals: cannot pass');

  p.seals = 3;
  let h = withOps(g, 0, [{ gain: { influence: 3 } }]);
  assert.equal(h.prompt.type, 'checkpoint');
  const sealsBefore = h.players[0].seals;
  h = apply(h, { type: 'answer', player: 0, pay: true });
  assert.equal(h.players[0].pos, cp.pos + 2, 'paid, then used the remaining steps');
  assert.equal(h.players[0].seals, sealsBefore - cp.cost);
});

test('round ends when 3 dice remain: turn order, reroll, round marker', () => {
  let g = started(3, 21);
  const startOrder = [...g.turnOrder];
  assert.equal(g.round, 1);
  let turns = 0;
  while (g.round === 1) {
    g = apply(g, randomAction(g, () => 0.5));
    if (!g.prompt && !g.turn) turns++;
    assert.ok(turns < 200);
  }
  assert.equal(g.round, 2);
  for (const c of COLORS) assert.equal(g.bridges[c].length, 4, 'bridges refilled');
  assert.equal(g.cur, 0);
  assert.ok(g.players.every((p) => p.turnsTaken === 0));
  assert.deepEqual([...g.turnOrder].sort(), [...startOrder].sort());
});

test('final scoring reproduces the rulebook worked example (76 CP)', () => {
  const g = createGame({ players: 3, seed: 1 });
  const p = g.players[1];
  Object.assign(p, { cp: 8, coins: 5, seals: 0, res: { food: 4, iron: 4, mop: 4 }, pos: 16 });
  p.courtiers = [3, 3, 1, 0, 0]; // 10+10+3+1+1 = 25, three inside the castle
  g.yards = [
    { value: 2, warriors: [1, 1] },
    { value: 1, warriors: [1, 1] },
  ]; // 2+2+1+1 = 6 -> 6 x 3 = 18
  g.gardens = { coral: [{ cp: 5, gardeners: [1] }, { cp: 5, gardeners: [1] }], black: [{ cp: 5, gardeners: [1] }], white: [] };
  const s = scorePlayer(g, p);
  assert.equal(s.coins, 1);
  assert.equal(s.resources, 3);
  assert.equal(s.courtiers, 25);
  assert.equal(s.warriors, 18);
  assert.equal(s.gardeners, 15);
  p.pos = 16; // 3rd season (placeholder track: between checkpoints 2 and 3)
  assert.equal(scorePlayer(g, p).passage, 6);
  assert.equal(scorePlayer(g, p).total, 8 + 1 + 3 + 6 + 25 + 18 + 15);
});

test('resources: 3-6 units = 1 CP, 7 units = 2 CP, under 3 = 0', () => {
  const g = createGame({ players: 2, seed: 1 });
  const p = g.players[0];
  p.res = { food: 2, iron: 3, mop: 7 };
  assert.equal(scorePlayer(g, p).resources, 3);
});

test('fuzz: random legal play finishes every game for 2-4 players', () => {
  for (const n of [2, 3, 4]) {
    for (let seed = 1; seed <= 25; seed++) {
      let g = createGame({ players: n, seed });
      let r = (() => { let s = seed * 2654435761 >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
      let steps = 0;
      while (g.phase !== 'over') {
        g = apply(g, randomAction(g, r));
        assert.ok(++steps < 5000, `${n}p seed ${seed} did not terminate`);
      }
      assert.equal(g.round, 3);
      assert.ok(g.scores.every((s) => Number.isInteger(s.total) && s.total >= 0));
      assert.ok(g.winner >= 0 && g.winner < n);
      assert.equal(g.players.every((p) => p.res.food <= 7 && p.res.iron <= 7 && p.res.mop <= 7 && p.seals <= 5 && p.coins >= 0), true);
    }
  }
});

test('game history records actions with the acting player and round', () => {
  let g = started(3, 12);
  const pi = g.turnOrder[g.cur];
  const before = g.history.length;
  g = settle(place(g, { bridge: 'white', end: 'left', space: { kind: 'well' } }));
  const added = g.history.slice(before);
  assert.ok(added.length >= 1);
  assert.equal(added[0].p, pi);
  assert.equal(added[0].r, 1);
  assert.match(added[0].msg, /placed a white \d at the Well.*lantern reward/);
  assert.ok(g.history.every((h) => typeof h.msg === 'string' && Number.isInteger(h.p) && Number.isInteger(h.r)));
});

test('game history is capped and ends with a result line per player', () => {
  const n = 3;
  let g = createGame({ players: n, seed: 5 });
  const r = (() => { let s = 7; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  while (g.phase !== 'over') g = apply(g, randomAction(g, r));
  assert.ok(g.history.length <= 250);
  assert.equal(g.history.filter((h) => /finished with \d+ clan points/.test(h.msg)).length, n);
  assert.ok(g.history.some((h) => /Round 2 begins/.test(h.msg)));
});
