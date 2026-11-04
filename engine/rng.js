'use strict';
// mulberry32 with its state stored on the game object (g.rng) so a game is fully
// reproducible from its seed and every clone of the state keeps rolling consistently.

function rand(g) {
  g.rng = (g.rng + 0x6d2b79f5) >>> 0;
  let t = g.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const int = (g, n) => Math.floor(rand(g) * n);
const rollDie = (g) => int(g, 6) + 1;

function shuffle(g, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = int(g, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

module.exports = { rand, int, rollDie, shuffle };
