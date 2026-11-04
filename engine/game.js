'use strict';
// The White Castle rules engine. Pure and deterministic: apply(state, action) -> new state.
// State is plain JSON (structuredClone-able). Card/tile content comes from a data module
// looked up by g.dataId, written in a small "ops" grammar:
//   {gain:{coin,seal,food,iron,mop,cp,influence}}  immediate gain
//   {any:n}                                        gain n resources of choice (prompt)
//   {do:'courtier'|'warrior'|'gardener'|'well'|'lantern'}
//   {option:{cost:{...}, then:[ops]}}              optional: pay cost, then do ops (prompt)
//   {choose:[ops, ops, ...]}                       pick exactly one branch (prompt)
//   {anyOrder:[ops, ops, ...]}                     do every item, in an order the player picks
//   {favor:true}                                   claim a slot on the Daimyo card

const { shuffle, rollDie } = require('./rng');

const DATASETS = { placeholder: require('../data/placeholder') };

const COLORS = ['coral', 'black', 'white'];
const LINE_ROW = { coral: 0, black: 1, white: 2 }; // domain line == row of the action card
const PLAYER_COLORS = ['red', 'blue', 'yellow', 'green'];
const RES = ['food', 'iron', 'mop'];
const MAX_RES = 7;
const MAX_SEALS = 5;
const LAST_ROUND = 3;
const DICE_LEFT_TO_END_ROUND = 3;
const COURTIER_LOC_POINTS = [1, 3, 6, 10]; // gate, floor 1, floor 2, daimyo

class GameError extends Error {}
const fail = (m) => {
  throw new GameError(m);
};

const data = (g) => DATASETS[g.dataId];
const diceLeft = (g) => COLORS.reduce((s, c) => s + g.bridges[c].length, 0);
const currentPlayer = (g) => (g.phase === 'setup' ? g.setupOrder[g.setupIdx] : g.turnOrder[g.cur]);
const actor = (g) => (g.prompt ? g.prompt.player : currentPlayer(g));
const stackCap = (g) => (g.n === 2 ? 1 : 2); // no stacking at all in 2-player games

// ---------------------------------------------------------------- setup

function createGame({ players, seed = Date.now(), dataId = 'placeholder' } = {}) {
  if (![2, 3, 4].includes(players)) fail('players must be 2-4');
  const D = DATASETS[dataId];
  if (!D) fail(`unknown dataset ${dataId}`);
  const g = {
    rng: seed >>> 0, dataId, n: players, phase: 'setup', round: 1, cur: 0,
    prompt: null, stack: [], turn: null, roundEnding: false, winner: null, scores: null, log: [],
  };

  g.players = Array.from({ length: players }, (_, idx) => ({
    idx, color: PLAYER_COLORS[idx], coins: 0, seals: 0, res: { food: 0, iron: 0, mop: 0 },
    cp: 0, pos: 0, left: { courtier: 5, gardener: 5, warrior: 5 },
    courtiers: [], // location of each courtier sent out: 0 gate, 1/2/3 floor
    actionCard: null, lantern: [{ src: 'domain', ops: D.domain.lanternBase }],
    domainDice: { coral: null, black: null, white: null }, turnsTaken: 0,
  }));

  // Passage of Time: stack bottom->top; top of the starting stack plays first
  const stack = shuffle(g, g.players.map((p) => p.idx));
  g.track = { 0: stack };
  g.turnOrder = [...stack].reverse();
  g.setupOrder = [...g.turnOrder].reverse();
  g.setupIdx = 0;

  // castle: die tiles, rooms, card decks
  const tiles = shuffle(g, D.dieTiles.slice());
  const roomSlots = D.rooms.reduce((s, r) => s + r.slots, 0);
  for (let attempt = 0; attempt < 200; attempt++) {
    let at = 0;
    const ok = D.rooms.every((r) => new Set(tiles.slice(at, (at += r.slots)).map((t) => t.color)).size >= 2);
    if (ok) break;
    shuffle(g, tiles);
  }
  const decks = {};
  for (const k of ['steward', 'diplomat']) {
    decks[k] = shuffle(g, D.decks[k].filter((c) => !(players === 2 && c.twoPlayerOut)));
  }
  g.decks = decks;
  let at = 0;
  g.rooms = {};
  for (const r of D.rooms) {
    g.rooms[r.id] = {
      id: r.id, floor: r.floor, printed: r.printed, dice: [],
      slots: tiles.slice(at, (at += r.slots)).map((t) => t.color),
      card: decks[r.floor === 1 ? 'steward' : 'diplomat'].pop(),
    };
  }
  g.well = { dice: [], tiles: tiles.slice(roomSlots, roomSlots + 2).map((t) => ({ id: t.id, ops: t.back })) };
  g.outside = D.outside.map((o) => ({ printed: o.printed, choices: o.choices, dice: [] }));
  const daimyo = shuffle(g, D.decks.daimyo.slice())[0];
  g.daimyo = { id: daimyo.id, slots: daimyo.slots.map((s) => ({ ops: s.ops, occupant: null })) };

  const plants = shuffle(g, D.decks.gardenPlant.slice());
  const stones = shuffle(g, D.decks.gardenStone.slice());
  g.gardens = {};
  for (const c of COLORS) g.gardens[c] = [plants.pop(), stones.pop()].map((card) => ({ ...card, gardeners: [] }));
  g.yards = shuffle(g, D.yards.slice()).slice(0, 4).map((y) => ({ ...y, warriors: [] }));

  // starting card pairs (players+1), picked in reverse turn order
  const res = shuffle(g, D.decks.startResource.slice()).slice(0, players + 1);
  const act = shuffle(g, D.decks.startAction.slice()).slice(0, players + 1);
  g.startPairs = res.map((r, i) => ({ res: r, action: act[i], taken: false }));

  rollBridges(g);
  return g;
}

function rollBridges(g) {
  g.bridges = {};
  for (const c of COLORS) {
    g.bridges[c] = Array.from({ length: g.n + 1 }, () => rollDie(g)).sort((a, b) => a - b);
  }
}

// ---------------------------------------------------------------- public API

function apply(state, action) {
  const g = structuredClone(state);
  g.log = [];
  if (g.phase === 'over') fail('game is over');
  switch (action.type) {
    case 'pickStart': pickStart(g, action); break;
    case 'place': place(g, action); break;
    case 'answer': answer(g, action); break;
    case 'exchange': exchange(g, action); break;
    default: fail(`unknown action ${action.type}`);
  }
  run(g);
  return g;
}

// ---------------------------------------------------------------- top-level actions

function pickStart(g, a) {
  if (g.phase !== 'setup') fail('not in setup');
  const pi = currentPlayer(g);
  if (a.player !== pi) fail('not your pick');
  const pair = g.startPairs[a.pair];
  if (!pair || pair.taken) fail('pair unavailable');
  pair.taken = true;
  const p = g.players[pi];
  p.actionCard = pair.action;
  p.lantern.push({ src: pair.res.id, ops: pair.res.lantern });
  if (pair.res.decree) p.lantern.push({ src: pair.res.decree.id, ops: pair.res.decree.lantern });
  push(g, pi, pair.res.ops);
  if (++g.setupIdx >= g.n) {
    g.phase = 'play';
    g.cur = 0;
  }
}

function exchange(g, a) {
  const p = g.players[a.player];
  if (!p) fail('bad player');
  if (a.kind === 'resource') {
    if (!RES.includes(a.res)) fail('bad resource');
    if (p.seals < 2) fail('need 2 seals');
    p.seals -= 2;
    p.res[a.res] = Math.min(MAX_RES, p.res[a.res] + 1);
  } else if (a.kind === 'coin') {
    if (p.seals < 1) fail('need 1 seal');
    p.seals -= 1;
    p.coins += 1;
  } else fail('bad exchange');
}

// Resolve where a die would go and what it costs; throws GameError when illegal.
function evalPlacement(g, a) {
  if (g.phase !== 'play') fail('not in play');
  if (g.prompt || g.turn || g.roundEnding) fail('resolve the pending effect first');
  const pi = currentPlayer(g);
  if (a.player !== pi) fail('not your turn');
  const p = g.players[pi];
  const bridge = g.bridges[a.bridge];
  if (!bridge || !bridge.length) fail('no dice on that bridge');
  if (a.end !== 'left' && a.end !== 'right') fail('end must be left or right');
  const idx = a.end === 'left' ? 0 : bridge.length - 1; // only the two ends are takeable
  const value = bridge[idx];
  const color = a.bridge;
  const sp = a.space || {};
  let target, under, ops;

  if (sp.kind === 'castle') {
    const room = g.rooms[sp.id];
    if (!room) fail('no such room');
    const rows = room.slots.map((c, i) => (c === color ? i : -1)).filter((i) => i >= 0);
    if (!rows.length) fail('that colour has no action in this room');
    if (room.dice.length >= stackCap(g)) fail('room is full');
    target = room;
    under = room.dice.length ? room.dice[room.dice.length - 1].value : room.printed;
    ops = [{ anyOrder: rows.map((i) => room.card.rows[i]) }];
  } else if (sp.kind === 'outside') {
    const o = g.outside[sp.id];
    if (!o) fail('no such space');
    if (o.dice.length >= stackCap(g)) fail('space is full');
    target = o;
    under = o.dice.length ? o.dice[o.dice.length - 1].value : o.printed;
    ops = [{ choose: o.choices }];
  } else if (sp.kind === 'well') {
    target = g.well;
    under = 1;
    ops = [{ do: 'well' }];
  } else if (sp.kind === 'domain') {
    if (p.domainDice[color]) fail('that domain line already has a die');
    const line = data(g).domain.lines[color];
    const sent = 5 - p.left[lineMember(color)];
    target = null;
    under = line.printed;
    ops = [...line.cells.slice(0, sent).flat(), ...p.actionCard.rows[LINE_ROW[color]]];
  } else fail('bad space');

  const delta = value - under;
  if (delta < 0 && p.coins < -delta) fail(`need ${-delta} coins`);
  return { pi, p, bridge, idx, value, color, target, delta, ops, domain: sp.kind === 'domain' };
}

function place(g, a) {
  const e = evalPlacement(g, a);
  e.bridge.splice(e.idx, 1);
  e.p.coins += e.delta;
  const die = { color: e.color, value: e.value, player: e.pi };
  if (e.domain) e.p.domainDice[e.color] = die;
  else e.target.dice.push(die);
  g.turn = { player: e.pi };
  push(g, e.pi, [...(a.end === 'left' ? [{ do: 'lantern' }] : []), ...e.ops]);
}

const lineMember = (color) => ({ coral: 'courtier', black: 'gardener', white: 'warrior' })[color];

function legalPlacements(g) {
  const out = [];
  if (g.phase !== 'play' || g.prompt || g.turn || g.roundEnding) return out;
  const pi = currentPlayer(g);
  const spaces = [
    ...Object.keys(g.rooms).map((id) => ({ kind: 'castle', id })),
    ...g.outside.map((_, id) => ({ kind: 'outside', id })),
    { kind: 'well' }, { kind: 'domain' },
  ];
  for (const bridge of COLORS) {
    for (const end of ['left', 'right']) {
      for (const space of spaces) {
        const a = { type: 'place', player: pi, bridge, end, space };
        try { evalPlacement(g, a); out.push(a); } catch (e) { if (!(e instanceof GameError)) throw e; }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- effect interpreter

function push(g, player, ops) {
  if (ops && ops.length) g.stack.push({ player, ops, i: 0 });
}

function run(g) {
  for (;;) {
    while (!g.prompt && g.stack.length) {
      const f = g.stack[g.stack.length - 1];
      if (f.i >= f.ops.length) { g.stack.pop(); continue; }
      exec(g, f.player, f.ops[f.i++]);
    }
    if (g.prompt) return;
    if (g.turn) { endTurn(g); continue; }
    if (g.roundEnding) { finishRound(g); continue; }
    return;
  }
}

function exec(g, pi, op) {
  const p = g.players[pi];
  if (op.gain) return doGain(g, pi, op.gain);
  if (op.any) { g.prompt = { type: 'any', player: pi, n: op.any }; return; }
  if (op.do) return doAction(g, pi, op.do);
  if (op.favor) return doFavor(g, pi);
  if (op.choose) { g.prompt = { type: 'choose', player: pi, options: op.choose }; return; }
  if (op.option) {
    if (!canPay(p, op.option.cost)) return; // can't afford: nothing to decide
    g.prompt = { type: 'option', player: pi, cost: op.option.cost, then: op.option.then };
    return;
  }
  if (op.anyOrder) {
    const rem = op.rem || op.anyOrder.map((_, i) => i);
    if (rem.length === 1) return push(g, pi, op.anyOrder[rem[0]]);
    if (rem.length > 1) g.prompt = { type: 'anyOrder', player: pi, items: op.anyOrder, remaining: rem };
    return;
  }
  throw new Error(`unknown op ${JSON.stringify(op)}`);
}

function doGain(g, pi, gain) {
  const p = g.players[pi];
  for (const [k, n] of Object.entries(gain)) {
    if (k === 'coin') p.coins += n;
    else if (k === 'seal') p.seals = Math.min(MAX_SEALS, p.seals + n);
    else if (k === 'cp') p.cp += n;
    else if (RES.includes(k)) p.res[k] = Math.min(MAX_RES, p.res[k] + n);
    else if (k !== 'influence') throw new Error(`unknown gain ${k}`);
  }
  if (gain.influence) moveInfluence(g, pi, gain.influence);
}

const canPay = (p, cost) =>
  Object.entries(cost).every(([k, n]) => (k === 'coin' ? p.coins : k === 'seal' ? p.seals : p.res[k]) >= n);

function pay(p, cost) {
  if (!canPay(p, cost)) fail('cannot afford');
  for (const [k, n] of Object.entries(cost)) {
    if (k === 'coin') p.coins -= n;
    else if (k === 'seal') p.seals -= n;
    else p.res[k] -= n;
  }
}

function moveInfluence(g, pi, steps) {
  const p = g.players[pi];
  const last = data(g).passage.length;
  while (steps > 0 && p.pos < last) {
    const next = p.pos + 1;
    const cp = data(g).passage.checkpoints.find((c) => c.pos === next);
    if (cp) {
      if (p.seals < cp.cost) return; // can't pass the checkpoint
      g.prompt = { type: 'checkpoint', player: pi, cost: cp.cost, steps };
      return;
    }
    stepTo(g, pi, next);
    steps--;
  }
}

function stepTo(g, pi, pos) {
  const p = g.players[pi];
  g.track[p.pos] = g.track[p.pos].filter((i) => i !== pi);
  (g.track[pos] ||= []).push(pi); // landing on an occupied space goes on top
  p.pos = pos;
}

function doAction(g, pi, what) {
  const p = g.players[pi];
  if (what === 'lantern') return push(g, pi, p.lantern.flatMap((c) => c.ops));
  if (what === 'well') return push(g, pi, [{ gain: { seal: 1 } }, ...g.well.tiles.flatMap((t) => t.ops)]);

  if (what === 'warrior') {
    if (!p.left.warrior) return;
    const yards = g.yards.map((y, i) => (p.res.iron >= y.ironCost ? i : -1)).filter((i) => i >= 0);
    if (yards.length) g.prompt = { type: 'warrior', player: pi, yards };
  } else if (what === 'gardener') {
    if (!p.left.gardener) return;
    const gardens = Object.values(g.gardens).flat()
      .filter((c) => !c.gardeners.includes(pi) && p.res.food >= c.foodCost).map((c) => c.id);
    if (gardens.length) g.prompt = { type: 'gardener', player: pi, gardens };
  } else if (what === 'courtier') {
    const climbs = [];
    p.courtiers.forEach((loc, from) => {
      for (const levels of [1, 2]) {
        const target = loc + levels, cost = levels === 1 ? 2 : 5;
        if (loc >= 3 || target > 3 || p.res.mop < cost) continue;
        const targets = target === 3 ? ['daimyo'] : Object.values(g.rooms).filter((r) => r.floor === target).map((r) => r.id);
        climbs.push({ from, levels, cost, targets });
      }
    });
    const audience = p.left.courtier > 0 && p.coins >= 2;
    if (audience || climbs.length) g.prompt = { type: 'courtier', player: pi, audience, climbs };
  } else throw new Error(`unknown action ${what}`);
}

function doFavor(g, pi) {
  const open = g.daimyo.slots.map((s, i) => (s.occupant === null ? i : -1)).filter((i) => i >= 0);
  if (open.length === 1) claimFavor(g, pi, open[0]);
  else if (open.length > 1) g.prompt = { type: 'favor', player: pi, slots: open };
}

function claimFavor(g, pi, i) {
  g.daimyo.slots[i].occupant = pi;
  push(g, pi, g.daimyo.slots[i].ops);
}

// ---------------------------------------------------------------- prompt answers

function answer(g, a) {
  const pr = g.prompt;
  if (!pr) fail('nothing to answer');
  if (a.player !== pr.player) fail('not your decision');
  const pi = pr.player, p = g.players[pi];
  g.prompt = null;

  switch (pr.type) {
    case 'any': {
      const pick = a.pick || {};
      const total = RES.reduce((s, r) => s + (pick[r] || 0), 0);
      if (total !== pr.n || RES.some((r) => !(pick[r] >= 0 || pick[r] === undefined))) fail(`pick exactly ${pr.n}`);
      doGain(g, pi, Object.fromEntries(RES.filter((r) => pick[r]).map((r) => [r, pick[r]])));
      break;
    }
    case 'option':
      if (a.accept) { pay(p, pr.cost); push(g, pi, pr.then); }
      break;
    case 'choose':
      if (!(a.pick >= 0 && a.pick < pr.options.length)) fail('bad choice');
      push(g, pi, pr.options[a.pick]);
      break;
    case 'anyOrder': {
      if (!pr.remaining.includes(a.pick)) fail('bad choice');
      const rem = pr.remaining.filter((i) => i !== a.pick);
      push(g, pi, [{ anyOrder: pr.items, rem }]);
      push(g, pi, pr.items[a.pick]);
      break;
    }
    case 'checkpoint':
      if (a.pay) {
        pay(p, { seal: pr.cost });
        stepTo(g, pi, p.pos + 1);
        if (pr.steps > 1) push(g, pi, [{ gain: { influence: pr.steps - 1 } }]);
      }
      break;
    case 'warrior': {
      if (!pr.yards.includes(a.yard)) fail('bad yard');
      const y = g.yards[a.yard];
      pay(p, { iron: y.ironCost });
      p.left.warrior--;
      y.warriors.push(pi);
      push(g, pi, y.ops);
      break;
    }
    case 'gardener': {
      if (!pr.gardens.includes(a.garden)) fail('bad garden');
      const card = Object.values(g.gardens).flat().find((c) => c.id === a.garden);
      pay(p, { food: card.foodCost });
      p.left.gardener--;
      card.gardeners.push(pi);
      push(g, pi, card.ops);
      break;
    }
    case 'favor':
      if (!pr.slots.includes(a.slot)) fail('bad slot');
      claimFavor(g, pi, a.slot);
      break;
    case 'courtier':
      courtierAnswer(g, pr, a);
      break;
    default:
      throw new Error(`unknown prompt ${pr.type}`);
  }
}

function courtierAnswer(g, pr, a) {
  const pi = pr.player, p = g.players[pi];
  if (a.audience) {
    if (!pr.audience) fail('cannot request an audience');
    pay(p, { coin: 2 });
    p.left.courtier--;
    p.courtiers.push(0); // appended after the pre-existing courtiers, so it can't also climb
  }
  if (!a.climb) return;
  const c = pr.climbs.find((x) => x.from === a.climb.from && x.levels === a.climb.levels);
  if (!c || !c.targets.includes(a.climb.room)) fail('bad climb');
  pay(p, { mop: c.cost });
  const target = p.courtiers[c.from] + c.levels;
  p.courtiers[c.from] = target;

  if (target === 3) return push(g, pi, [{ do: 'lantern' }, { favor: true }]);
  const room = g.rooms[a.climb.room];
  const deck = g.decks[target === 1 ? 'steward' : 'diplomat'];
  const card = room.card;
  if (deck.length) { // can refill: take the card, flip the old action card into the lantern area
    p.lantern.push({ src: p.actionCard.id, ops: p.actionCard.lantern });
    p.actionCard = card;
    room.card = deck.pop();
  } // else: the light action is still performed but the card stays where it is
  push(g, pi, card.light);
}

// ---------------------------------------------------------------- turn / round flow

function endTurn(g) {
  g.players[g.turn.player].turnsTaken++;
  g.turn = null;
  if (diceLeft(g) === DICE_LEFT_TO_END_ROUND) startRoundEnd(g);
  else g.cur = (g.cur + 1) % g.n;
}

function startRoundEnd(g) {
  g.turnOrder = turnOrderFromTrack(g);
  if (g.round === LAST_ROUND) return finalize(g);
  // Gardens: only bridges that still have a die; each player's garden actions in any order
  const frames = [];
  for (const pi of g.turnOrder) {
    const items = COLORS.filter((c) => g.bridges[c].length)
      .flatMap((c) => g.gardens[c].filter((card) => card.gardeners.includes(pi)).map((card) => card.ops));
    if (items.length) frames.push({ pi, items });
  }
  for (const f of frames.reverse()) push(g, f.pi, [{ anyOrder: f.items }]);
  g.roundEnding = true;
}

function turnOrderFromTrack(g) {
  const rank = (pi) => {
    const p = g.players[pi];
    return [p.pos, g.track[p.pos].indexOf(pi)];
  };
  return g.players.map((p) => p.idx).sort((x, y) => {
    const [px, sx] = rank(x), [py, sy] = rank(y);
    return py - px || sy - sx;
  });
}

function finishRound(g) {
  g.roundEnding = false;
  g.round++;
  g.cur = 0;
  for (const r of Object.values(g.rooms)) r.dice = [];
  for (const o of g.outside) o.dice = [];
  g.well.dice = [];
  for (const p of g.players) {
    p.domainDice = { coral: null, black: null, white: null };
    p.turnsTaken = 0;
  }
  rollBridges(g);
}

// ---------------------------------------------------------------- scoring

function scorePlayer(g, p) {
  const D = data(g);
  const b = { game: p.cp };
  b.coins = Math.floor((p.coins + p.seals) / 5);
  b.resources = RES.reduce((s, r) => s + (p.res[r] >= 7 ? 2 : p.res[r] >= 3 ? 1 : 0), 0);

  const cps = D.passage.checkpoints;
  const passed = cps.filter((c) => p.pos >= c.pos).length;
  const s4 = D.passage.season4;
  b.passage = [0, 3, 6][passed] ?? Math.min(s4.max, s4.base + (p.pos - cps[2].pos));

  b.courtiers = p.courtiers.reduce((s, loc) => s + COURTIER_LOC_POINTS[loc], 0);
  const inside = p.courtiers.filter((loc) => loc >= 1).length;
  const warriorValue = g.yards.reduce((s, y) => s + y.warriors.filter((w) => w === p.idx).length * y.value, 0);
  b.warriors = warriorValue * inside;
  b.gardeners = Object.values(g.gardens).flat().reduce((s, c) => s + (c.gardeners.includes(p.idx) ? c.cp : 0), 0);
  b.total = Object.values(b).reduce((s, n) => s + n, 0);
  return b;
}

function finalize(g) {
  g.scores = g.players.map((p) => scorePlayer(g, p));
  // ties: higher in turn order wins
  g.winner = [...g.turnOrder].sort((x, y) => g.scores[y].total - g.scores[x].total || g.turnOrder.indexOf(x) - g.turnOrder.indexOf(y))[0];
  g.phase = 'over';
}

module.exports = {
  createGame, apply, run, legalPlacements, scorePlayer, GameError, DATASETS,
  COLORS, PLAYER_COLORS, currentPlayer, actor, diceLeft,
};
