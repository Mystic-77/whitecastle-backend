# whitecastle-backend

Game server for an unofficial, non-commercial online version of **The White Castle** (+ *Matcha*), for playing with friends.
Frontend lives in the separate `whitecastle-frontend` repo. Live at https://whitecastle.mystic77.xyz (server at `whitecastle-ws.mystic77.xyz`).

## Credits

*The White Castle* and its *Matcha* expansion were designed by **Sheila Santos** and **Israel Cendrero** (Shei S. & Isra C.), illustrated by **Joan Guardiel**, and published by **Devir**. All rules and concepts belong to them; please buy the game. This project ships only original placeholder artwork and is not affiliated with or endorsed by the designers or publisher.

## Layout

- `engine/game.js` - pure rules engine: `apply(state, action) -> state`. State is plain JSON, games are reproducible from a seed.
- `engine/bot.js` - random-legal-move player (fills empty seats, fuzz tests).
- `data/placeholder.js` - **placeholder** card/tile data (invented effects; real data replaces it, same shape). Card effects are written in a tiny "ops" grammar documented at the top of `engine/game.js`.
- `server.js` - WebSocket server (`/ws`), in-memory rooms, bots. `GET /healthz` for checks.
- `rules/RULES-NOTES.md` - condensed transcription of the base + Matcha rulebooks (the PDFs themselves are not committed).
- `test/` - `npm test` (rules tests incl. the rulebook's worked 76 CP scoring example, plus a fuzz test playing full random games for 2-4 players).

## Status

Base game **and the Matcha expansion** are implemented in the engine and tested against placeholder data (35 tests incl. full-game fuzzing for 2-4 players, with and without Matcha). Rooms have a host-controlled Matcha toggle, a persistent game log (`history`, each entry has a `seq`) and chat.

Matcha covers: green bridge/dice (4 turns per round, round ends with 4 dice left), Tea Fields, Outskirts of Himeji (Flower/Calligraphy decks, yellow/blue curtains), Geishas + Chasen, Path of Tea, Tea House, Pond Overlook + water lilies, Ceremony tiles (all 20 effects from the rulebook appendix), green domain line, and the extra scoring. The blue/yellow pairing on each physical Ceremony tile and every card effect are placeholders.

TODO: real card/tile data, solo mode (both rulebooks), persistence (rooms are in memory), the 120/160 clan point tiles.

### Protocol (WebSocket `/ws`, JSON)

client -> server: `create|demo {name, matcha, bots}`, `join {room, name}`, `options {matcha}` (host, pre-start), `addBot`, `start`, `act {action}` (engine action), `chat {text}`.
server -> client: `room` (seats, options), `state {game, legal}`, `chat {msg}`, `chatlog {msgs}`, `error {msg}`.

## Run

```bash
npm install
npm test
PORT=4480 npm start        # ws://localhost:4480/ws
```

Env: `PORT`, `HOST` (default 127.0.0.1), `ALLOWED_ORIGINS` (comma separated browser origins; unset = any), `BOT_DELAY_MS`.

## Deploy (RPi5)

```bash
sudo mkdir -p /srv/whitecastle-backend && sudo chown mystic:mystic /srv/whitecastle-backend
cp -r engine data server.js package.json package-lock.json /srv/whitecastle-backend/
cd /srv/whitecastle-backend && npm install --omit=dev
sudo cp whitecastle-backend.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now whitecastle-backend
```

Tunnel ingress (both `~/.cloudflared/config.yml` and `/etc/cloudflared/config.yml`):

```yaml
- hostname: whitecastle-ws.mystic77.xyz
  service: http://localhost:4480
```

then `cloudflared tunnel route dns staticvoid whitecastle-ws.mystic77.xyz` and restart `cloudflared`.
