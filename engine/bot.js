'use strict';
// Random-legal-move player. Used by tests (and handy for filling seats / fuzzing the engine).
const { legalPlacements, currentPlayer } = require('./game');

const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

function randomAction(g, r = Math.random) {
  if (g.phase === 'setup') {
    const free = g.startPairs.map((p, i) => (p.taken ? -1 : i)).filter((i) => i >= 0);
    return { type: 'pickStart', player: currentPlayer(g), pair: pick(r, free) };
  }
  if (!g.prompt) return pick(r, legalPlacements(g));

  const pr = g.prompt, base = { type: 'answer', player: pr.player };
  switch (pr.type) {
    case 'any': {
      const res = ['food', 'iron', 'mop'], out = {};
      for (let i = 0; i < pr.n; i++) { const k = pick(r, res); out[k] = (out[k] || 0) + 1; }
      return { ...base, pick: out };
    }
    case 'option': return { ...base, accept: r() < 0.7 };
    case 'choose': return { ...base, pick: Math.floor(r() * pr.options.length) };
    case 'anyOrder': return { ...base, pick: pick(r, pr.remaining) };
    case 'checkpoint': return { ...base, pay: r() < 0.8 };
    case 'warrior': return { ...base, yard: pick(r, pr.yards) };
    case 'gardener': return { ...base, garden: pick(r, pr.gardens) };
    case 'favor': return { ...base, slot: pick(r, pr.slots) };
    case 'courtier': {
      const a = { ...base, audience: pr.audience && r() < 0.6 };
      if (pr.climbs.length && r() < 0.6) {
        const c = pick(r, pr.climbs);
        a.climb = { from: c.from, levels: c.levels, room: pick(r, c.targets) };
      }
      return a;
    }
    case 'geisha': {
      const a = { ...base, audience: pr.audience && r() < 0.6 };
      if (pr.moves.length && r() < 0.7) {
        const m = pick(r, pr.moves);
        a.move = { from: m.from, steps: m.steps, to: pick(r, m.targets) };
      }
      return a;
    }
    case 'pick': {
      const idx = pr.options.map((_, i) => i), picks = [];
      while (picks.length < pr.count) picks.push(idx.splice(Math.floor(r() * idx.length), 1)[0]);
      return { ...base, picks };
    }
    default: throw new Error(`bot cannot answer ${pr.type}`);
  }
}

module.exports = { randomAction };
