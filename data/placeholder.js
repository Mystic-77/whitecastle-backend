'use strict';
// PLACEHOLDER DATA. The rulebooks do not list card/tile contents, so everything below is
// invented just to exercise the engine end to end. Real data replaces this file (same shape).
// Rules-defined structure (counts, decks, floors) matches the base game; effects/values do not.

// ops grammar (see engine/game.js): gain, any, do, option, choose, anyOrder, favor
const SNIPPETS = [
  [{ gain: { coin: 2 } }],
  [{ gain: { food: 2 } }],
  [{ gain: { iron: 1 } }],
  [{ gain: { mop: 1 } }],
  [{ gain: { cp: 2 } }],
  [{ any: 1 }],
  [{ gain: { influence: 1 } }],
  [{ gain: { seal: 1 } }],
  [{ option: { cost: { seal: 1 }, then: [{ do: 'courtier' }] } }],
  [{ option: { cost: { coin: 2 }, then: [{ do: 'warrior' }] } }],
  [{ option: { cost: { coin: 2 }, then: [{ do: 'gardener' }] } }],
];
const snip = (i) => SNIPPETS[i % SNIPPETS.length];
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const castleCard = (prefix, i) => ({
  id: `${prefix}${i}`,
  rows: [snip(i), snip(i + 3), snip(i + 5)],
  light: snip(i + 1),
  lantern: [{ gain: { coin: 1 } }],
  twoPlayerOut: i % 5 === 4, // real game: cards marked with a diamond are removed at 2p
});

const dieColors = ['coral', 'black', 'white'];

module.exports = {
  id: 'placeholder',
  placeholder: true,

  rooms: [
    { id: 's1', floor: 1, printed: 3, slots: 3 },
    { id: 's2', floor: 1, printed: 4, slots: 3 },
    { id: 's3', floor: 1, printed: 2, slots: 3 },
    { id: 'd1', floor: 2, printed: 5, slots: 2 },
    { id: 'd2', floor: 2, printed: 3, slots: 2 },
  ],
  outside: [
    { printed: 5, choices: [[{ do: 'gardener' }], [{ do: 'courtier' }]] },
    { printed: 3, choices: [[{ do: 'courtier' }], [{ do: 'warrior' }]] },
  ],
  passage: {
    length: 24,
    checkpoints: [
      { pos: 7, cost: 1 },
      { pos: 14, cost: 2 },
      { pos: 20, cost: 3 },
    ],
    season4: { base: 10, max: 15 }, // season-4 score = min(max, base + spaces past 3rd checkpoint)
  },
  domain: {
    lanternBase: [{ gain: { coin: 1 } }],
    // cells[k] is revealed once k+1 members of that line have left the domain board
    lines: {
      coral: { printed: 6, cells: range(5, (i) => snip(i)) },
      black: { printed: 5, cells: range(5, (i) => snip(i + 2)) },
      white: { printed: 4, cells: range(5, (i) => snip(i + 4)) },
    },
  },
  // 15 die tiles (5 per colour); 2 of them end up in the Well, their back side is the Well reward
  dieTiles: range(15, (i) => ({ id: `t${i}`, color: dieColors[i % 3], back: snip(i) })),
  yards: range(8, (i) => ({
    id: `y${i}`,
    ironCost: 1 + (i % 5),
    value: 1 + (i % 2),
    ops: [{ anyOrder: [snip(i), snip(i + 2)] }],
  })),
  decks: {
    steward: range(15, (i) => castleCard('st', i)),
    diplomat: range(12, (i) => castleCard('dp', i)),
    daimyo: range(9, (i) => ({
      id: `dm${i}`,
      slots: [{ ops: [{ gain: { seal: 2 } }] }, { ops: [{ gain: { cp: 4 } }] }, { ops: snip(i) }],
    })),
    gardenPlant: range(5, (i) => ({ id: `gp${i}`, foodCost: 1 + (i % 3), ops: snip(i), cp: 3 + i })),
    gardenStone: range(5, (i) => ({ id: `gs${i}`, foodCost: 1 + (i % 3), ops: snip(i + 1), cp: 3 + i })),
    startResource: range(9, (i) => ({
      id: `sr${i}`,
      ops: [{ gain: { [['food', 'iron', 'mop'][i % 3]]: 2, coin: 2 } }],
      lantern: [{ gain: { coin: 1 } }],
      decree: i % 3 === 0 ? { id: `dc${i}`, lantern: [{ gain: { influence: 1 } }] } : null,
    })),
    startAction: range(6, (i) => ({
      id: `sa${i}`,
      rows: [snip(i), snip(i + 4), snip(i + 6)],
      lantern: [{ gain: { food: 1 } }],
    })),
  },
};
