'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGame, apply, run, scorePlayer, GameError } = require('../engine/game');
const { randomAction } = require('../engine/bot');

const lcg = (seed) => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); };
function started(players, seed = 1, matcha = true) {
  let g = createGame({ players, seed, matcha });
  while (g.phase === 'setup') g = apply(g, randomAction(g, lcg(seed)));
  while (g.prompt) g = apply(g, randomAction(g, lcg(seed)));
  return g;
}
const withOps = (g, player, ops) => { const h = structuredClone(g); h.stack.push({ player, ops, i: 0 }); run(h); return h; };
const place = (g, over) => apply(g, { type: 'place', player: g.turnOrder[g.cur], ...over });

test('matcha setup: green bridge, pond, tea house, ceremony tiles under starting pairs', () => {
  for (const n of [2, 3, 4]) {
    const g = createGame({ players: n, seed: 3, matcha: true });
    assert.equal(g.bridges.green.length, n + 1, 'green bridge has players+1 dice');
    assert.equal(g.gardens.green.length, 2, 'green bridge has its own gardens');
    assert.equal(g.matcha.lilies.length, 3);
    assert.equal(g.matcha.teaHouse.length, 3);
    assert.ok(g.matcha.overlook);
    assert.ok(g.startPairs.every((p) => p.tile), 'a ceremony tile under every starting pair');
    const ids = [...g.matcha.teaHouse.map((t) => t.tile.id), g.matcha.overlook.id, ...g.startPairs.map((p) => p.tile.id)];
    assert.equal(new Set(ids).size, ids.length, 'ceremony tiles are all different');
    assert.ok(g.players.every((p) => p.left.geisha === 5 && p.res.chasen === 0 && Array.isArray(p.geishas)));
  }
  assert.equal(createGame({ players: 3, seed: 3 }).matcha, null, 'base game is unchanged');
  assert.equal(createGame({ players: 3, seed: 3 }).bridges.green, undefined);
});

test('matcha: choosing a starting pair gives you its ceremony tile', () => {
  let g = createGame({ players: 3, seed: 4, matcha: true });
  const tile = g.startPairs[2].tile;
  g = apply(g, { type: 'pickStart', player: g.setupOrder[0], pair: 2 });
  assert.equal(g.players[g.setupOrder[0]].ceremony.id, tile.id);
});

test('matcha: a round has 4 turns each and ends when 4 dice remain (green included)', () => {
  let g = started(3, 9);
  const total = (h) => Object.values(h.bridges).flat().length;
  assert.equal(total(g), 16, '4 bridges x (players+1) dice');
  const r = lcg(2);
  while (g.round === 1) g = apply(g, randomAction(g, r));
  const placed = g.history.filter((h) => h.r === 1 && /^placed a/.test(h.msg));
  assert.equal(placed.length, 3 * 4, 'each of 3 players placed exactly 4 dice');
  for (let i = 0; i < 3; i++) assert.equal(placed.filter((h) => h.p === i).length, 4);
  assert.equal(g.round, 2);
  assert.equal(total(g), 16, 'all four bridges refilled');
});

test('green dice cannot go to the castle but can go to the well, outside the walls, tea fields and outskirts', () => {
  const g = started(3, 5);
  g.players.forEach((p) => (p.coins = 30));
  const pl = (space) => place(g, { bridge: 'green', end: 'left', space });
  assert.throws(() => pl({ kind: 'castle', id: Object.keys(g.rooms)[0] }), /no action/);
  for (const sp of [{ kind: 'well' }, { kind: 'outside', id: 0 }, { kind: 'tea', id: 0 }, { kind: 'skirts', id: 0 }, { kind: 'domain' }]) {
    assert.doesNotThrow(() => pl(sp), JSON.stringify(sp));
  }
});

test('any colour can use the tea fields and outskirts', () => {
  const g = started(3, 5);
  g.players.forEach((p) => (p.coins = 30));
  for (const bridge of ['coral', 'black', 'white', 'green']) {
    assert.doesNotThrow(() => place(g, { bridge, end: 'left', space: { kind: 'tea', id: 1 } }), bridge);
  }
});

test('stacking: max 2 dice per space, none with 2 players, unlimited in the well, none on the domain', () => {
  // 3 players: tea fields hold 2
  let g = started(3, 7);
  g.players.forEach((p) => (p.coins = 30));
  g.matcha.teaFields[0].dice = [{ color: 'coral', value: 2, player: 0 }, { color: 'coral', value: 3, player: 1 }];
  assert.throws(() => place(g, { bridge: 'black', end: 'left', space: { kind: 'tea', id: 0 } }), /full/);
  g.matcha.teaFields[0].dice = [{ color: 'coral', value: 2, player: 0 }];
  assert.doesNotThrow(() => place(g, { bridge: 'black', end: 'left', space: { kind: 'tea', id: 0 } }));
  // 2 players: no stacking at all
  g = started(2, 7);
  g.players.forEach((p) => (p.coins = 30));
  g.matcha.teaFields[0].dice = [{ color: 'coral', value: 2, player: 0 }];
  assert.throws(() => place(g, { bridge: 'black', end: 'left', space: { kind: 'tea', id: 0 } }), /full/);
  // the well never fills up
  g = started(3, 7);
  g.well.dice = Array.from({ length: 9 }, () => ({ color: 'coral', value: 1, player: 0 }));
  assert.doesNotThrow(() => place(g, { bridge: 'black', end: 'left', space: { kind: 'well' } }));
  // a domain line takes one die
  g.players[g.turnOrder[g.cur]].domainDice.coral = { color: 'coral', value: 3, player: 0 };
  assert.throws(() => place(g, { bridge: 'coral', end: 'left', space: { kind: 'domain' } }), /already has a die/);
});

test('stacking pays/gains against the die underneath (rulebook p.5 example)', () => {
  // "the coral die showing 5 on top of the 3 gets 2 coins; later a 1 on top of that 5 pays 4 coins"
  let g = started(3, 11);
  const pi = g.turnOrder[g.cur];
  g.outside[0].printed = 3;
  g.bridges.coral = [5, 5, 5, 5]; g.bridges.black = [1, 1, 1, 1];
  g.players[pi].coins = 0;
  // take from the right end so no lantern reward muddies the coin count
  g = apply(g, { type: 'place', player: pi, bridge: 'coral', end: 'right', space: { kind: 'outside', id: 0 } });
  assert.equal(g.players[pi].coins, 2);
  while (g.prompt) g = apply(g, randomAction(g, lcg(1)));
  const next = g.turnOrder[g.cur];
  g.players[next].coins = 10;
  const h = apply(g, { type: 'place', player: next, bridge: 'black', end: 'right', space: { kind: 'outside', id: 0 } });
  assert.equal(h.players[next].coins, 6, 'paid 4 for a 1 on a 5');
  assert.equal(h.outside[0].dice.length, 2);
});

test('geisha: entering the tea garden costs 2 coins; path moves cost chasen', () => {
  const g = started(3, 6);
  const pi = 0, p = g.players[pi];
  p.coins = 5; p.res.chasen = 7; p.geishas = [];
  let h = withOps(g, pi, [{ do: 'geisha' }]);
  assert.equal(h.prompt.type, 'geisha');
  assert.equal(h.prompt.audience, true);
  h = apply(h, { type: 'answer', player: pi, audience: true });
  assert.deepEqual(h.players[pi].geishas, ['E']);
  assert.equal(h.players[pi].coins, 3);
  assert.equal(h.players[pi].left.geisha, 4);

  // entrance -> 1 step (2 chasen) reaches the Pond Overlook or the first step; 2 steps (5 chasen) the second step
  h = withOps(h, pi, [{ do: 'geisha' }]);
  const steps = h.prompt.moves.map((m) => [m.steps, m.cost, [...m.targets].sort().join('/')]);
  assert.deepEqual(steps.sort(), [[1, 2, 'P/S1'], [2, 5, 'S2']].sort());
  const chasen = h.players[pi].res.chasen;
  h = apply(h, { type: 'answer', player: pi, move: { from: 0, steps: 2, to: 'S2' } });
  assert.equal(h.players[pi].res.chasen, chasen - 5);
  assert.deepEqual(h.players[pi].geishas, ['S2']);
});

test('geisha: one per clan at the pond; max two per clan per tea house room; cannot afford = no move', () => {
  const g = started(3, 6);
  const pi = 0, p = g.players[pi];
  p.coins = 0; p.res.chasen = 7;
  p.geishas = ['P', 'E'];
  let h = withOps(g, pi, [{ do: 'geisha' }]);
  assert.ok(h.prompt.moves.every((m) => m.from !== 0), 'a geisha at the pond is finished');
  assert.ok(!h.prompt.moves.some((m) => m.targets.includes('P')), 'second geisha cannot join the pond');
  p.geishas = ['S2', 'H0', 'H0'];
  h = withOps(g, pi, [{ do: 'geisha' }]);
  assert.ok(!h.prompt.moves[0].targets.includes('H0'), 'room already holds 2 of your geishas');
  assert.deepEqual([...h.prompt.moves[0].targets].sort(), ['H1', 'H2']);
  p.geishas = ['E']; p.res.chasen = 1; p.coins = 0; p.left.geisha = 0;
  assert.equal(withOps(g, pi, [{ do: 'geisha' }]).prompt, null, 'nothing affordable: the action is skipped');
});

test('geisha arriving at the pond may take the 3 water lily rewards', () => {
  const g = started(3, 6);
  const pi = 0, p = g.players[pi];
  p.coins = 0; p.res.chasen = 2; p.geishas = ['E'];
  let h = withOps(g, pi, [{ do: 'geisha' }]);
  h = apply(h, { type: 'answer', player: pi, move: { from: 0, steps: 1, to: 'P' } });
  assert.equal(h.prompt, null, 'with under 3 coins the only option (lilies) is taken automatically');
  assert.ok(h.history.some((x) => /Pond Overlook/.test(x.msg)));
  assert.deepEqual(h.players[pi].geishas, ['P']);
});

test('pond action offers the ceremony tile only if you can pay 3 coins', () => {
  const g = started(3, 6);
  g.players[0].coins = 3;
  const h = withOps(g, 0, [{ do: 'pond' }]);
  assert.equal(h.prompt.type, 'pick');
  assert.equal(h.prompt.options.length, 2);
});

test('ceremony tiles: dynamic pick prompts', () => {
  const g = started(3, 6);
  let h = withOps(g, 0, [{ do: 'castleLight2' }]);
  assert.equal(h.prompt.type, 'pick');
  assert.equal(h.prompt.count, 2);
  assert.throws(() => apply(h, { type: 'answer', player: 0, picks: [0, 0] }), /different/);
  assert.throws(() => apply(h, { type: 'answer', player: 0, picks: [0] }), GameError);
  assert.doesNotThrow(() => apply(h, { type: 'answer', player: 0, picks: [1, 3] }));
  h = withOps(g, 0, [{ do: 'stoneRewards2' }]);
  assert.equal(h.prompt.options.length, 4, 'one stone garden under each of the 4 bridges');
});

test('matcha: chasen is capped at 7, can be bought with seals, and is never an "any resource" pick', () => {
  const g = started(3, 6);
  g.players[0].res.chasen = 6;
  assert.equal(withOps(g, 0, [{ gain: { chasen: 5 } }]).players[0].res.chasen, 7);
  g.players[0].seals = 2;
  const h = apply(g, { type: 'exchange', player: 0, kind: 'resource', res: 'chasen' });
  assert.equal(h.players[0].res.chasen, 7);
  assert.equal(h.players[0].seals, 0);
  const base = started(3, 6, false);
  base.players[0].seals = 2;
  assert.throws(() => apply(base, { type: 'exchange', player: 0, kind: 'resource', res: 'chasen' }), /bad resource/);
  assert.throws(() => apply(withOps(g, 0, [{ any: 1 }]), { type: 'answer', player: 0, pick: { chasen: 1 } }), GameError);
});

test('matcha scoring: the rulebook tea garden example, and chasen counts as a resource', () => {
  const g = started(3, 6);
  const p = g.players[0];
  // p.11 example: pond 2 + first step 2 + 3 gardeners x 2 (x2 geishas) + 4 courtiers (3 + gate) x 2
  p.geishas = ['P', 'S1', 'H0', 'H0', 'H1'];
  g.matcha.teaHouse[0].type = 'gardener'; g.matcha.teaHouse[1].type = 'courtier';
  for (const c of ['coral', 'black']) g.gardens[c][0].gardeners = [0];
  g.gardens.white[0].gardeners = [0];
  p.courtiers = [0, 1, 2, 3];
  assert.equal(scorePlayer(g, p).geishas, 2 + 2 + 12 + 8);
  p.geishas = ['E', 'S2'];
  assert.equal(scorePlayer(g, p).geishas, 1 + 3);
  p.res = { food: 0, iron: 0, mop: 0, chasen: 3 };
  assert.equal(scorePlayer(g, p).resources, 1);
  assert.equal(scorePlayer(started(3, 6, false), started(3, 6, false).players[0]).geishas, undefined);
});

test('matcha: the pond acts at round end only while the green bridge has a die', () => {
  const g = started(3, 8);
  g.players[0].geishas = ['P']; g.players[0].coins = 0;
  g.bridges.coral = g.bridges.black = g.bridges.white = [];
  g.bridges.green = [3, 4, 5, 6]; // green dice left -> pond acts
  const turnsTotal = () => g.turnOrder.length;
  assert.ok(turnsTotal() === 3);
  let h = structuredClone(g);
  h.turn = { player: h.turnOrder[h.cur] };
  h.bridges.green = [3, 4, 5, 6]; // exactly 4 dice remain: round ends
  run(h);
  // player 0's pond action (only one option, lilies, since no coins) ran automatically and the next round began
  assert.equal(h.round, 2);
  assert.ok(h.history.some((x) => /Round 1 ends/.test(x.msg)));
});

test('fuzz: random legal play finishes every matcha game for 2-4 players', () => {
  for (const n of [2, 3, 4]) {
    for (let seed = 1; seed <= 25; seed++) {
      let g = createGame({ players: n, seed, matcha: true });
      const r = lcg(seed * 977);
      let steps = 0;
      while (g.phase !== 'over') {
        g = apply(g, randomAction(g, r));
        assert.ok(++steps < 8000, `${n}p seed ${seed} did not terminate`);
      }
      assert.ok(g.scores.every((s) => Number.isInteger(s.total) && s.total >= 0 && Number.isInteger(s.geishas)));
      assert.ok(g.players.every((p) => p.res.chasen <= 7 && p.geishas.length + p.left.geisha === 5));
    }
  }
});
