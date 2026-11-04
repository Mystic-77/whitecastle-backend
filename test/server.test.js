'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 4590 + Math.floor(Math.random() * 9);
let proc;
test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), BOT_DELAY_MS: '0', ALLOWED_ORIGINS: '' }, stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/healthz`); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
test.after(() => proc && proc.kill());

// tiny client that records every message
function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const msgs = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d); msgs.push(m);
    waiters.forEach((w) => w());
  });
  const until = (pred, ms = 3000) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout waiting; got ' + msgs.map((m) => m.t).join(','))), ms);
    const check = () => { const f = msgs.find(pred); if (f) { clearTimeout(t); res(f); return true; } return false; };
    if (!check()) waiters.push(() => check());
  });
  const open = new Promise((r) => ws.on('open', r));
  return { ws, msgs, until, open, send: (o) => ws.send(JSON.stringify(o)) };
}

test('chat: room members receive messages, late joiners get the history, spam is limited', async () => {
  const a = client(); await a.open;
  a.send({ t: 'create', name: 'Alice' });
  const room = (await a.until((m) => m.t === 'room')).code;

  const b = client(); await b.open;
  b.send({ t: 'join', room, name: 'Bob' });
  await b.until((m) => m.t === 'chatlog');

  a.send({ t: 'chat', text: '  hello <b>there</b>\u0007  ' });
  const got = await b.until((m) => m.t === 'chat' && !m.msg.sys);
  assert.equal(got.msg.name, 'Alice');
  assert.equal(got.msg.text, 'hello <b>there</b>'); // trimmed, control chars removed; escaping is the client's job

  a.send({ t: 'chat', text: 'second right away' }); // within the rate-limit window
  const err = await a.until((m) => m.t === 'error');
  assert.equal(err.msg, 'slow down');

  const c = client(); await c.open;
  c.send({ t: 'join', room, name: 'Cara' });
  const log = await c.until((m) => m.t === 'chatlog');
  assert.ok(log.msgs.some((m) => m.text === 'hello <b>there</b>'));
  assert.ok(log.msgs.some((m) => m.sys && /Bob joined/.test(m.text)));
  [a, b, c].forEach((x) => x.ws.close());
});

test('demo game: state includes history and the legal moves only for the acting human', async () => {
  const a = client(); await a.open;
  a.send({ t: 'demo', name: 'Solo', bots: 1 });
  const st = await a.until((m) => m.t === 'state' && m.game.phase === 'setup' && m.game.history.length > 0);
  assert.ok(Array.isArray(st.game.history));
  assert.equal(st.game.rng, undefined, 'seed state is not leaked');
  assert.equal(typeof st.game.decks.steward, 'number', 'deck contents are hidden');
  a.ws.close();
});
