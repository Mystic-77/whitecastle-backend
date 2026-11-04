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

Base-game engine done and tested against placeholder data. TODO: real card/tile data, Matcha module, solo mode, persistence (rooms are in memory), frontend polish.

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
