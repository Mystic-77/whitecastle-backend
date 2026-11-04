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
const COURTIER_LOC_POINTS = [1, 3, 6, 10]; // gate, floor 1, floor 2, daimyo

class GameError extends Error {}
const fail = (m) => {
  throw new GameError(m);
};

const data = (g) => DATASETS[g.dataId];
const bridgeColors = (g) => (g.matcha ? [...COLORS, 'green'] : COLORS);
const resKeys = (g) => (g.matcha ? [...RES, 'chasen'] : RES);
const diceLeft = (g) => bridgeColors(g).reduce((s, c) => s + g.bridges[c].length, 0);
const diceToEndRound = (g) => (g.matcha ? 4 : 3); // Matcha rounds are 4 turns each, ending with 4 dice left
const topCard = (g, deck) => g.matcha.decks[deck][g.matcha.decks[deck].length - 1];
const currentPlayer = (g) => (g.phase === 'setup' ? g.setupOrder[g.setupIdx] : g.turnOrder[g.cur]);
const actor = (g) => (g.prompt ? g.prompt.player : currentPlayer(g));
const LOG_CAP = 250;
// Human-readable game history. p is a player index, or -1 for table-wide events.
function note(g, p, msg) {
  g.seq = (g.seq || 0) + 1; // monotonic, so clients can tell what's new even after the log is trimmed
  g.history.push({ r: g.round, p, msg, seq: g.seq });
  if (g.history.length > LOG_CAP) g.history.splice(0, g.history.length - LOG_CAP);
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const spaceLabel = (sp) => ({
  castle: `castle room ${sp.id}`, outside: `outside the walls #${sp.id + 1}`, well: 'the Well', domain: 'their domain',
  tea: `the Tea Fields #${sp.id + 1}`, skirts: `the Outskirts of Himeji #${sp.id + 1}`,
})[sp.kind];
const stackCap = (g) => (g.n === 2 ? 1 : 2); // no stacking at all in 2-player games

// ---------------------------------------------------------------- setup

function createGame({ players, seed = Date.now(), dataId = 'placeholder', matcha = false } = {}) {
  if (![2, 3, 4].includes(players)) fail('players must be 2-4');
  const D = DATASETS[dataId];
  if (!D) fail(`unknown dataset ${dataId}`);
  if (matcha && !D.matcha) fail('this dataset has no Matcha expansion');
  const M = matcha ? D.matcha : null;
  const cards = (k) => [...D.decks[k], ...(M ? M.extra[k] : [])];
  const g = {
    rng: seed >>> 0, dataId, n: players, phase: 'setup', round: 1, cur: 0,
    prompt: null, stack: [], turn: null, roundEnding: false, winner: null, scores: null, history: [], matcha: null,
  };

  g.players = Array.from({ length: players }, (_, idx) => ({
    idx, color: PLAYER_COLORS[idx], coins: 0, seals: 0, res: { food: 0, iron: 0, mop: 0 },
    cp: 0, pos: 0, left: { courtier: 5, gardener: 5, warrior: 5 },
    courtiers: [], // location of each courtier sent out: 0 gate, 1/2/3 floor
    actionCard: null, lantern: [{ src: 'domain', ops: D.domain.lanternBase }],
    domainDice: { coral: null, black: null, white: null }, turnsTaken: 0,
    ...(M ? { geishas: [], ceremony: null } : {}),
  }));
  if (M) {
    for (const p of g.players) { p.res.chasen = 0; p.left.geisha = 5; p.domainDice.green = null; }
    // Ceremony tiles: 3 yellow-side in the Tea House, 1 blue-side at the Pond Overlook, the rest go under starting pairs
    const tiles = shuffle(g, M.ceremony.slice());
    const flower = {};
    for (const k of ['flower', 'calligraphy']) flower[k] = shuffle(g, M.decks[k].filter((c) => !(players === 2 && c.twoPlayerOut)));
    g.matcha = {
      teaFields: M.teaFields.map((t) => ({ printed: t.printed, dice: [] })),
      outskirts: M.outskirts.map((o) => ({ printed: o.printed, deck: o.deck, dice: [] })),
      decks: flower,
      lilies: shuffle(g, M.lilies.slice()).slice(0, 3),
      teaHouse: M.teaHouseRooms.map((type) => ({ type, tile: tiles.pop() })),
      overlook: tiles.pop(),
      spare: tiles,
    };
  }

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
    decks[k] = shuffle(g, cards(k).filter((c) => !(players === 2 && c.twoPlayerOut)));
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
  const daimyo = shuffle(g, cards('daimyo'))[0];
  g.daimyo = { id: daimyo.id, slots: daimyo.slots.map((s) => ({ ops: s.ops, occupant: null })) };

  const plants = shuffle(g, cards('gardenPlant'));
  const stones = shuffle(g, cards('gardenStone'));
  g.gardens = {};
  for (const c of bridgeColors(g)) g.gardens[c] = [plants.pop(), stones.pop()].map((card) => ({ ...card, gardeners: [] }));
  g.yards = shuffle(g, [...D.yards, ...(M ? M.extra.yards : [])]).slice(0, 4).map((y) => ({ ...y, warriors: [] }));

  // starting card pairs (players+1), picked in reverse turn order
  const res = shuffle(g, cards('startResource')).slice(0, players + 1);
  const act = shuffle(g, cards('startAction')).slice(0, players + 1);
  g.startPairs = res.map((r, i) => ({ res: r, action: act[i], tile: M ? g.matcha.spare.pop() : null, taken: false }));

  rollBridges(g);
  note(g, -1, `Game created for ${players} players${M ? ' with the Matcha expansion' : ''}. Starting cards are chosen in reverse turn order.`);
  return g;
}

function rollBridges(g) {
  g.bridges = {};
  for (const c of bridgeColors(g)) {
    g.bridges[c] = Array.from({ length: g.n + 1 }, () => rollDie(g)).sort((a, b) => a - b);
  }
}

// ---------------------------------------------------------------- public API

function apply(state, action) {
  const g = structuredClone(state);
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
  note(g, pi, 'chose their starting cards');
  const p = g.players[pi];
  p.actionCard = pair.action;
  if (pair.tile) p.ceremony = pair.tile;
  p.lantern.push({ src: pair.res.id, ops: pair.res.lantern });
  if (pair.res.decree) p.lantern.push({ src: pair.res.decree.id, ops: pair.res.decree.lantern });
  push(g, pi, pair.res.ops);
  if (++g.setupIdx >= g.n) {
    g.phase = 'play';
    g.cur = 0;
    note(g, -1, 'All players are ready. Round 1 begins.');
  }
}

function exchange(g, a) {
  const p = g.players[a.player];
  if (!p) fail('bad player');
  if (a.kind === 'resource') {
    if (!resKeys(g).includes(a.res)) fail('bad resource');
    if (p.seals < 2) fail('need 2 seals');
    p.seals -= 2;
    p.res[a.res] = Math.min(MAX_RES, p.res[a.res] + 1);
    note(g, a.player, `traded 2 seals for 1 ${a.res}`);
  } else if (a.kind === 'coin') {
    if (p.seals < 1) fail('need 1 seal');
    p.seals -= 1;
    p.coins += 1;
    note(g, a.player, 'traded 1 seal for 1 coin');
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
    const green = color === 'green';
    const line = green ? data(g).matcha.greenLine : data(g).domain.lines[color];
    const sent = 5 - p.left[lineMember(color)];
    target = null;
    under = line.printed;
    ops = [...line.cells.slice(0, sent).flat(),
      // green die: pay 1 seal to use your Ceremony tile; other colours use the action card row
      ...(green ? [{ option: { cost: { seal: 1 }, then: p.ceremony.blue } }] : p.actionCard.rows[LINE_ROW[color]])];
  } else if (sp.kind === 'tea' && g.matcha) {
    const t = g.matcha.teaFields[sp.id];
    if (!t) fail('no such space');
    if (t.dice.length >= stackCap(g)) fail('space is full');
    target = t;
    under = t.dice.length ? t.dice[t.dice.length - 1].value : t.printed;
    ops = [{ do: 'geisha' }];
  } else if (sp.kind === 'skirts' && g.matcha) {
    const o = g.matcha.outskirts[sp.id];
    if (!o) fail('no such space');
    const top = topCard(g, o.deck);
    if (!top) fail('no card left there');
    if (o.dice.length >= stackCap(g)) fail('space is full');
    target = o;
    under = o.dice.length ? o.dice[o.dice.length - 1].value : o.printed;
    ops = [{ anyOrder: [top.yellow, top.blue] }];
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
  const money = e.delta > 0 ? ` (+${plural(e.delta, 'coin')})` : e.delta < 0 ? ` (paid ${plural(-e.delta, 'coin')})` : '';
  note(g, e.pi, `placed a ${e.color} ${e.value} at ${spaceLabel(a.space)}${money}${a.end === 'left' ? ', taking the lantern reward' : ''}`);
  push(g, e.pi, [...(a.end === 'left' ? [{ do: 'lantern' }] : []), ...e.ops]);
}

const lineMember = (color) => ({ coral: 'courtier', black: 'gardener', white: 'warrior', green: 'geisha' })[color];

function legalPlacements(g) {
  const out = [];
  if (g.phase !== 'play' || g.prompt || g.turn || g.roundEnding) return out;
  const pi = currentPlayer(g);
  const spaces = [
    ...Object.keys(g.rooms).map((id) => ({ kind: 'castle', id })),
    ...g.outside.map((_, id) => ({ kind: 'outside', id })),
    { kind: 'well' }, { kind: 'domain' },
    ...(g.matcha ? [...g.matcha.teaFields.map((_, id) => ({ kind: 'tea', id })), ...g.matcha.outskirts.map((_, id) => ({ kind: 'skirts', id }))] : []),
  ];
  for (const bridge of bridgeColors(g)) {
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
  if (op.pay) return pay(p, op.pay);
  if (op.takeCard) return takeCard(g, pi, op.takeCard);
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
    else if (RES.includes(k) || (k === 'chasen' && g.matcha)) p.res[k] = Math.min(MAX_RES, p.res[k] + n);
    else if (k !== 'influence' && k !== 'chasen') throw new Error(`unknown gain ${k}`);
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
  } else if (what === 'courtier' || what === 'climbFree') {
    const free = what === 'climbFree'; // Ceremony tile: climb one floor without paying mother-of-pearl
    const climbs = [];
    p.courtiers.forEach((loc, from) => {
      for (const levels of free ? [1] : [1, 2]) {
        const target = loc + levels, cost = free ? 0 : levels === 1 ? 2 : 5;
        if (loc >= 3 || target > 3 || p.res.mop < cost) continue;
        const targets = target === 3 ? ['daimyo'] : Object.values(g.rooms).filter((r) => r.floor === target).map((r) => r.id);
        climbs.push({ from, levels, cost, targets });
      }
    });
    const audience = !free && p.left.courtier > 0 && p.coins >= 2;
    if (audience || climbs.length) g.prompt = { type: 'courtier', player: pi, audience, climbs };
  } else if (g.matcha && doMatchaAction(g, pi, what)) {
    // handled
  } else throw new Error(`unknown action ${what}`);
}

// ---------------------------------------------------------------- Matcha

// Prompt to pick `count` distinct options (each {label, ops}); resolves automatically if there is no real choice.
function pickPrompt(g, pi, title, options, count = 1) {
  if (!options.length) return;
  if (options.length <= count) return push(g, pi, options.flatMap((o) => o.ops));
  g.prompt = { type: 'pick', player: pi, title, options, count };
}

const castleRows = (g) => Object.values(g.rooms).flatMap((r) => r.card.rows.map((ops, i) => ({ label: `Room ${r.id}, row ${i + 1}`, ops })));
const deckTops = (g, field) => ['calligraphy', 'flower'].filter((k) => g.matcha.decks[k].length)
  .map((k) => ({ label: `Top ${k} card`, ops: topCard(g, k)[field] }));

function doMatchaAction(g, pi, what) {
  const p = g.players[pi], M = g.matcha;
  switch (what) {
    case 'geisha': case 'geishaStep': {
      const free = what === 'geishaStep';
      const moves = geishaMoves(g, p, free);
      const audience = !free && p.left.geisha > 0 && p.coins >= 2;
      if (audience || moves.length) g.prompt = { type: 'geisha', player: pi, audience, moves };
      return true;
    }
    case 'lilies': push(g, pi, M.lilies.flatMap((t) => t.ops)); return true;
    case 'overlookTile': push(g, pi, M.overlook.blue); return true;
    case 'pond': {
      const options = [{ label: 'Take the 3 water lily rewards', ops: [{ do: 'lilies' }] }];
      if (p.coins >= 3) options.push({ label: 'Pay 3 coins: perform the Ceremony tile action', ops: [{ pay: { coin: 3 } }, { do: 'overlookTile' }] });
      pickPrompt(g, pi, 'Pond action', options);
      return true;
    }
    case 'skirtsTake':
      pickPrompt(g, pi, 'Take a card from the Outskirts of Himeji', ['calligraphy', 'flower'].filter((k) => M.decks[k].length)
        .map((k) => ({ label: `Take the top ${k} card`, ops: [{ takeCard: k }] })));
      return true;
    case 'skirtsBlue': pickPrompt(g, pi, 'Blue curtain action', deckTops(g, 'blue')); return true;
    case 'blueFree': pickPrompt(g, pi, 'Blue curtain action (free)', deckTops(g, 'blueFree')); return true;
    case 'skirtsYellowBoth': push(g, pi, deckTops(g, 'yellow').flatMap((o) => o.ops)); return true;
    case 'castleAny': pickPrompt(g, pi, 'Perform an action from a castle card', castleRows(g)); return true;
    case 'castleLight2':
      pickPrompt(g, pi, 'Choose 2 light-background castle actions', Object.values(g.rooms).map((r) => ({ label: `Room ${r.id}`, ops: r.card.light })), 2);
      return true;
    case 'yardBlue':
      pickPrompt(g, pi, 'Choose a blue yard action', g.yards.map((y, i) => ({ label: `Training yard ${i + 1}`, ops: y.blue })).filter((o) => o.ops));
      return true;
    case 'yardYellow2':
      pickPrompt(g, pi, 'Choose 2 yard rewards', g.yards.map((y, i) => ({ label: `Training yard ${i + 1}`, ops: y.yellow })).filter((o) => o.ops), 2);
      return true;
    case 'stoneRewards2':
      pickPrompt(g, pi, 'Choose 2 stone garden rewards', Object.values(g.gardens).flat().filter((c) => c.type === 'stone')
        .map((c) => ({ label: `Stone garden ${c.id}`, ops: c.ops })), 2);
      return true;
    default: return false;
  }
}

// Geisha movement along the Path of Tea: E(ntrance) -> S1 -> S2 -> Tea House room Hk, or E -> P(ond Overlook).
function geishaMoves(g, p, free) {
  const own = (loc) => p.geishas.filter((l) => l === loc).length;
  const rooms = g.matcha.teaHouse.map((_, k) => `H${k}`).filter((h) => own(h) < 2); // max 2 per clan per room
  const moves = [];
  p.geishas.forEach((loc, from) => {
    const options = {};
    if (loc === 'E') { options[1] = [...(own('P') ? [] : ['P']), 'S1']; options[2] = ['S2']; } // 1 geisha per clan at the Pond
    else if (loc === 'S1') { options[1] = ['S2']; options[2] = rooms; }
    else if (loc === 'S2') options[1] = rooms;
    for (const [k, targets] of Object.entries(options)) {
      const steps = Number(k), cost = free ? 0 : steps === 1 ? 2 : 5;
      if ((free && steps > 1) || !targets.length || p.res.chasen < cost) continue;
      moves.push({ from, steps, cost, targets });
    }
  });
  return moves;
}

function arrivalOps(g, to) {
  if (to === 'P') return [{ do: 'pond' }];
  if (to === 'S1') return [{ do: 'skirtsTake' }];
  if (to === 'S2') return [{ do: 'skirtsBlue' }];
  return g.matcha.teaHouse[Number(to.slice(1))].tile.yellow;
}

function geishaAnswer(g, pr, a) {
  const pi = pr.player, p = g.players[pi];
  if (a.audience) {
    if (!pr.audience) fail('cannot enter the Tea Garden');
    pay(p, { coin: 2 });
    p.left.geisha--;
    p.geishas.push('E'); // appended after the pre-existing geishas, so it can't also move
    note(g, pi, 'sent a geisha to the Tea Garden (paid 2 coins)');
  }
  if (!a.move) return;
  const m = pr.moves.find((x) => x.from === a.move.from && x.steps === a.move.steps);
  if (!m || !m.targets.includes(a.move.to)) fail('bad move');
  pay(p, { chasen: m.cost });
  p.geishas[m.from] = a.move.to;
  const where = { P: 'the Pond Overlook', S1: 'the first step of the Path of Tea', S2: 'the second step of the Path of Tea' }[a.move.to] || `Tea House room ${Number(a.move.to.slice(1)) + 1}`;
  note(g, pi, `moved a geisha to ${where}${m.cost ? ` (paid ${m.cost} chasen)` : ''}`);
  push(g, pi, arrivalOps(g, a.move.to));
}

function takeCard(g, pi, deckName) {
  const deck = g.matcha.decks[deckName];
  if (!deck.length) return;
  const top = deck[deck.length - 1];
  if (deck.length > 1) { // the last card of a deck can't be taken, only its action performed
    deck.pop();
    g.players[pi].lantern.push({ src: top.id, ops: top.lantern });
    note(g, pi, `took a ${deckName} card into their lantern area`);
  }
  push(g, pi, top.yellow);
}

function doFavor(g, pi) {
  const open = g.daimyo.slots.map((s, i) => (s.occupant === null ? i : -1)).filter((i) => i >= 0);
  if (open.length === 1) claimFavor(g, pi, open[0]);
  else if (open.length > 1) g.prompt = { type: 'favor', player: pi, slots: open };
}

function claimFavor(g, pi, i) {
  g.daimyo.slots[i].occupant = pi;
  note(g, pi, 'claimed a favor from the Daimyo');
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
        note(g, pi, `paid ${plural(pr.cost, 'seal')} to pass a checkpoint`);
        stepTo(g, pi, p.pos + 1);
        if (pr.steps > 1) push(g, pi, [{ gain: { influence: pr.steps - 1 } }]);
      } else note(g, pi, 'stayed before a checkpoint');
      break;
    case 'warrior': {
      if (!pr.yards.includes(a.yard)) fail('bad yard');
      const y = g.yards[a.yard];
      pay(p, { iron: y.ironCost });
      p.left.warrior--;
      y.warriors.push(pi);
      note(g, pi, `sent a warrior to training yard ${a.yard + 1} (paid ${y.ironCost} iron)`);
      push(g, pi, y.ops);
      break;
    }
    case 'gardener': {
      if (!pr.gardens.includes(a.garden)) fail('bad garden');
      const card = Object.values(g.gardens).flat().find((c) => c.id === a.garden);
      pay(p, { food: card.foodCost });
      p.left.gardener--;
      card.gardeners.push(pi);
      note(g, pi, `sent a gardener to a garden (paid ${card.foodCost} food)`);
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
    case 'geisha':
      geishaAnswer(g, pr, a);
      break;
    case 'pick': {
      const picks = a.picks || [];
      if (picks.length !== pr.count || new Set(picks).size !== picks.length
        || picks.some((i) => !(i >= 0 && i < pr.options.length))) fail(`choose ${pr.count} different option(s)`);
      for (const i of [...picks].reverse()) push(g, pi, pr.options[i].ops); // stack: first pick runs first
      break;
    }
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
    note(g, pi, 'requested an audience (paid 2 coins)');
    p.courtiers.push(0); // appended after the pre-existing courtiers, so it can't also climb
  }
  if (!a.climb) return;
  const c = pr.climbs.find((x) => x.from === a.climb.from && x.levels === a.climb.levels);
  if (!c || !c.targets.includes(a.climb.room)) fail('bad climb');
  pay(p, { mop: c.cost });
  const target = p.courtiers[c.from] + c.levels;
  p.courtiers[c.from] = target;
  note(g, pi, `moved a courtier up to ${target === 3 ? 'the Daimyo' : `floor ${target}`} (paid ${c.cost} mother-of-pearl)`);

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
  if (diceLeft(g) === diceToEndRound(g)) startRoundEnd(g);
  else g.cur = (g.cur + 1) % g.n;
}

function startRoundEnd(g) {
  g.turnOrder = turnOrderFromTrack(g);
  note(g, -1, `Round ${g.round} ends. New turn order set by the Passage of Time.`);
  if (g.round === LAST_ROUND) return finalize(g);
  // Gardens: only bridges that still have a die; each player's garden actions in any order
  const frames = [];
  for (const pi of g.turnOrder) {
    const items = bridgeColors(g).filter((c) => g.bridges[c].length)
      .flatMap((c) => g.gardens[c].filter((card) => card.gardeners.includes(pi)).map((card) => card.ops));
    // the Pond acts like a garden: a geisha at the Pond Overlook acts if the green bridge still has a die
    if (g.matcha && g.bridges.green.length && g.players[pi].geishas.includes('P')) items.push([{ do: 'pond' }]);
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
  note(g, -1, `Round ${g.round} begins. The dice are rolled again.`);
  g.cur = 0;
  for (const r of Object.values(g.rooms)) r.dice = [];
  for (const o of g.outside) o.dice = [];
  g.well.dice = [];
  if (g.matcha) for (const t of [...g.matcha.teaFields, ...g.matcha.outskirts]) t.dice = [];
  for (const p of g.players) {
    p.domainDice = { coral: null, black: null, white: null, ...(g.matcha ? { green: null } : {}) };
    p.turnsTaken = 0;
  }
  rollBridges(g);
}

// ---------------------------------------------------------------- scoring

function scorePlayer(g, p) {
  const D = data(g);
  const b = { game: p.cp };
  b.coins = Math.floor((p.coins + p.seals) / 5);
  b.resources = resKeys(g).reduce((s, r) => s + (p.res[r] >= 7 ? 2 : p.res[r] >= 3 ? 1 : 0), 0);

  const cps = D.passage.checkpoints;
  const passed = cps.filter((c) => p.pos >= c.pos).length;
  const s4 = D.passage.season4;
  b.passage = [0, 3, 6][passed] ?? Math.min(s4.max, s4.base + (p.pos - cps[2].pos));

  b.courtiers = p.courtiers.reduce((s, loc) => s + COURTIER_LOC_POINTS[loc], 0);
  const inside = p.courtiers.filter((loc) => loc >= 1).length;
  const warriorValue = g.yards.reduce((s, y) => s + y.warriors.filter((w) => w === p.idx).length * y.value, 0);
  b.warriors = warriorValue * inside;
  b.gardeners = Object.values(g.gardens).flat().reduce((s, c) => s + (c.gardeners.includes(p.idx) ? c.cp : 0), 0);
  if (g.matcha) {
    const count = {
      gardener: Object.values(g.gardens).flat().filter((c) => c.gardeners.includes(p.idx)).length,
      warrior: g.yards.reduce((s, y) => s + y.warriors.filter((w) => w === p.idx).length, 0),
      courtier: p.courtiers.length, // includes the Gate
    };
    b.geishas = p.geishas.reduce((s, loc) => s + (
      loc === 'P' ? 2 : loc === 'E' ? 1 : loc === 'S1' ? 2 : loc === 'S2' ? 3 : 2 * count[g.matcha.teaHouse[Number(loc.slice(1))].type]), 0);
  }
  b.total = Object.values(b).reduce((s, n) => s + n, 0);
  return b;
}

function finalize(g) {
  g.scores = g.players.map((p) => scorePlayer(g, p));
  g.players.forEach((p) => note(g, p.idx, `finished with ${g.scores[p.idx].total} clan points`));
  // ties: higher in turn order wins
  g.winner = [...g.turnOrder].sort((x, y) => g.scores[y].total - g.scores[x].total || g.turnOrder.indexOf(x) - g.turnOrder.indexOf(y))[0];
  g.phase = 'over';
}

module.exports = {
  createGame, apply, run, bridgeColors, legalPlacements, scorePlayer, GameError, DATASETS,
  COLORS, PLAYER_COLORS, currentPlayer, actor, diceLeft,
};
