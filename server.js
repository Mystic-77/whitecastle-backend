'use strict';
// Game server: a WebSocket at /ws carries lobby + game traffic (the frontend is a separate repo).
// Rooms live in memory for now (a restart drops games). Empty seats can be filled by bots.

const http = require('http');
const { WebSocketServer } = require('ws');
const { createGame, apply, legalPlacements, GameError, actor, DATASETS } = require('./engine/game');
const { randomAction } = require('./engine/bot');

const PORT = Number(process.env.PORT) || 4480;
const HOST = process.env.HOST || '127.0.0.1';
const BOT_DELAY_MS = Number(process.env.BOT_DELAY_MS ?? 700);

// Comma-separated list of allowed browser origins; unset = allow any (local dev).
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  res.writeHead(404); res.end();
});
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: ({ origin }) => !ALLOWED_ORIGINS.length || ALLOWED_ORIGINS.includes(origin),
});

const rooms = new Map();
const newCode = () => {
  let c;
  do c = Math.random().toString(36).slice(2, 6).toUpperCase(); while (rooms.has(c));
  return c;
};
const send = (ws, msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));

function view(room, seat) {
  const g = room.game;
  const D = DATASETS[g.dataId];
  const v = { ...g, decks: { steward: g.decks.steward.length, diplomat: g.decks.diplomat.length } };
  delete v.rng;
  v.meta = { passage: D.passage, lines: D.domain.lines, placeholder: !!D.placeholder };
  const mine = g.phase === 'play' && !g.prompt && !g.turn && !g.roundEnding && actor(g) === seat;
  return { game: v, legal: mine ? legalPlacements(g) : [] };
}

function lobbyMsg(room, seat) {
  return {
    t: 'room', code: room.code, you: seat, host: room.host === seat, started: !!room.game,
    seats: room.seats.map((s) => ({ name: s.name, bot: s.bot, online: s.bot || !!s.ws })),
  };
}

function broadcast(room) {
  room.seats.forEach((s, i) => {
    if (!s.ws) return;
    send(s.ws, lobbyMsg(room, i));
    if (room.game) send(s.ws, { t: 'state', ...view(room, i) });
  });
}

function stepBots(room) {
  clearTimeout(room.timer);
  const g = room.game;
  if (!g || g.phase === 'over') return;
  const seat = room.seats[actor(g)];
  if (!seat || !seat.bot) return;
  room.timer = setTimeout(() => {
    try { room.game = apply(room.game, randomAction(room.game)); } catch (e) { console.error('bot error', e); return; }
    broadcast(room);
    stepBots(room);
  }, BOT_DELAY_MS);
}

function startGame(room, seed) {
  room.game = createGame({ players: room.seats.length, seed: seed ?? Date.now() });
  broadcast(room);
  stepBots(room);
}

wss.on('connection', (ws) => {
  let room = null, seat = -1;

  const err = (msg) => send(ws, { t: 'error', msg });
  const sit = (r, name) => {
    const free = r.seats.findIndex((s) => !s.bot && !s.ws && s.name === name); // reclaim own seat
    if (free >= 0) return free;
    if (r.game || r.seats.length >= 4) return -1;
    r.seats.push({ name, ws: null, bot: false });
    return r.seats.length - 1;
  };

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return err('bad json'); }
    const name = String(m.name || 'Player').slice(0, 16);

    if (m.t === 'create' || m.t === 'demo') {
      room = { code: newCode(), seats: [], game: null, host: 0, timer: null };
      rooms.set(room.code, room);
      seat = sit(room, name);
      room.seats[seat].ws = ws;
      if (m.t === 'demo') {
        const bots = Math.min(3, Math.max(1, Number(m.bots) || 2));
        for (let i = 1; i <= bots; i++) room.seats.push({ name: `Bot ${i}`, ws: null, bot: true });
        startGame(room, m.seed);
      }
      return broadcast(room);
    }
    if (m.t === 'join') {
      const r = rooms.get(String(m.room || '').toUpperCase());
      if (!r) return err('no such room');
      const s = sit(r, name);
      if (s < 0) return err('room is full or already started');
      room = r; seat = s;
      room.seats[seat].ws = ws;
      return broadcast(room);
    }
    if (!room) return err('join a room first');

    if (m.t === 'addBot') {
      if (seat !== room.host || room.game || room.seats.length >= 4) return err('cannot add bot');
      room.seats.push({ name: `Bot ${room.seats.length}`, ws: null, bot: true });
      return broadcast(room);
    }
    if (m.t === 'start') {
      if (seat !== room.host || room.game) return err('cannot start');
      if (room.seats.length < 2) return err('need at least 2 players (add a bot)');
      return startGame(room);
    }
    if (m.t === 'act') {
      if (!room.game) return err('game not started');
      const a = { ...m.action, player: seat };
      if (a.type !== 'exchange' && actor(room.game) !== seat) return err('not your turn');
      try { room.game = apply(room.game, a); } catch (e) {
        if (e instanceof GameError) return err(e.message);
        console.error(e);
        return err('server error');
      }
      broadcast(room);
      return stepBots(room);
    }
  });

  ws.on('close', () => {
    if (!room || seat < 0) return;
    if (room.seats[seat].ws === ws) room.seats[seat].ws = null;
    if (room.seats.every((s) => s.bot || !s.ws)) { // nobody left: drop the room after a grace period
      const r = room;
      setTimeout(() => {
        if (r.seats.every((s) => s.bot || !s.ws)) { clearTimeout(r.timer); rooms.delete(r.code); }
      }, 30 * 60 * 1000);
    } else broadcast(room);
  });
});

server.listen(PORT, HOST, () => console.log(`whitecastle on http://${HOST}:${PORT}`));
