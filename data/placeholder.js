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

// ---------------------------------------------------------------- Matcha expansion (PLACEHOLDER content)
// Structure follows the Matcha rulebook; card effects are invented except the Ceremony tiles, whose
// effects are listed in the rulebook appendix (the blue/yellow pairing per physical tile is a guess).
const blueFor = (x) => [{ option: { cost: { seal: 1 }, then: x } }]; // blue curtains cost a seal

const flowerCard = (deck, i) => {
  const yellow = snip(i + 2), free = snip(i + 6);
  return { id: `${deck[0]}${i}`, deck, yellow, blue: blueFor(free), blueFree: free, lantern: [{ gain: { chasen: 1 } }], twoPlayerOut: i % 4 === 3 };
};

const CEREMONY_BLUE = [
  [{ anyOrder: [[{ do: 'geisha' }], [{ any: 1 }]] }],
  [{ anyOrder: [[{ do: 'courtier' }], [{ gain: { influence: 1 } }]] }],
  [{ anyOrder: [[{ do: 'castleAny' }], [{ gain: { coin: 1 } }]] }],
  [{ do: 'yardBlue' }],
  [{ anyOrder: [[{ do: 'gardener' }], [{ gain: { cp: 1 } }]] }],
  [{ anyOrder: [[{ do: 'warrior' }], [{ gain: { coin: 2 } }]] }],
  [{ do: 'geishaStep' }],
  [{ do: 'climbFree' }],
  [{ do: 'castleAny' }],
  [{ do: 'blueFree' }],
];
const CEREMONY_YELLOW = [
  [{ do: 'stoneRewards2' }],
  [{ anyOrder: [[{ do: 'lantern' }], [{ gain: { seal: 1 } }]] }],
  [{ do: 'castleLight2' }],
  [{ do: 'yardYellow2' }],
  [{ gain: { cp: 4 } }],
  [{ gain: { coin: 7 } }],
  [{ do: 'well' }, { do: 'well' }],
  [{ gain: { seal: 4 } }],
  [{ do: 'lilies' }, { do: 'lilies' }],
  [{ do: 'skirtsYellowBoth' }],
];

const matcha = {
  placeholder: true,
  teaFields: [{ printed: 4 }, { printed: 2 }],
  outskirts: [{ printed: 5, deck: 'calligraphy' }, { printed: 3, deck: 'flower' }],
  teaHouseRooms: ['gardener', 'courtier', 'warrior'], // which clan member each Tea House room scores
  greenLine: { printed: 5, cells: range(5, (i) => snip(i + 1)) },
  decks: {
    flower: range(8, (i) => flowerCard('flower', i)),
    calligraphy: range(8, (i) => flowerCard('calligraphy', i)),
  },
  lilies: [
    [{ gain: { coin: 2 } }], [{ gain: { chasen: 1 } }], [{ gain: { iron: 1 } }], [{ gain: { food: 1 } }],
    [{ gain: { cp: 1 } }], [{ gain: { chasen: 2 } }], [{ gain: { mop: 1 } }], [{ gain: { seal: 1 } }],
  ].map((ops, i) => ({ id: `wl${i}`, ops })),
  ceremony: range(10, (i) => ({ id: `cer${i}`, blue: CEREMONY_BLUE[i], yellow: CEREMONY_YELLOW[i] })),
  extra: { // cards/tiles shuffled into the base decks when playing with Matcha
    steward: range(3, (i) => castleCard('mst', i)),
    diplomat: range(3, (i) => castleCard('mdp', i)),
    daimyo: range(3, (i) => ({ id: `mdm${i}`, slots: [{ ops: [{ gain: { chasen: 2 } }] }, { ops: [{ gain: { cp: 5 } }] }, { ops: snip(i + 3) }] })),
    gardenPlant: range(3, (i) => ({ id: `mgp${i}`, type: 'plant', foodCost: 1 + (i % 3), ops: snip(i + 2), cp: 4 + i })),
    gardenStone: range(3, (i) => ({ id: `mgs${i}`, type: 'stone', foodCost: 2 + (i % 2), ops: snip(i + 4), cp: 4 + i })),
    startResource: range(3, (i) => ({ id: `msr${i}`, ops: [{ gain: { chasen: 1, coin: 2 } }], lantern: [{ gain: { chasen: 1 } }], decree: null })),
    startAction: range(2, (i) => ({ id: `msa${i}`, rows: [snip(i + 1), snip(i + 5), snip(i + 8)], lantern: [{ gain: { chasen: 1 } }] })),
    yards: range(4, (i) => ({ id: `my${i}`, ironCost: 1 + i, value: 1 + (i % 2), blue: snip(i + 3), yellow: snip(i + 7), ops: [{ anyOrder: [snip(i + 3), snip(i + 7)] }] })),
  },
};

module.exports = {
  matcha,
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
    blue: snip(i), // blue-background action
    yellow: snip(i + 2), // yellow-background reward
    ops: [{ anyOrder: [snip(i), snip(i + 2)] }],
  })),
  decks: {
    steward: range(15, (i) => castleCard('st', i)),
    diplomat: range(12, (i) => castleCard('dp', i)),
    daimyo: range(9, (i) => ({
      id: `dm${i}`,
      slots: [{ ops: [{ gain: { seal: 2 } }] }, { ops: [{ gain: { cp: 4 } }] }, { ops: snip(i) }],
    })),
    gardenPlant: range(5, (i) => ({ id: `gp${i}`, type: 'plant', foodCost: 1 + (i % 3), ops: snip(i), cp: 3 + i })),
    gardenStone: range(5, (i) => ({ id: `gs${i}`, type: 'stone', foodCost: 1 + (i % 3), ops: snip(i + 1), cp: 3 + i })),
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
