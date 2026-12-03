# Pulse Chat

A real-time chat web app in the style of Telegram / WhatsApp.

**Features:** accounts, private 1‑to‑1 chats, public group chats (incl. a global "Everyone" lobby), online / last seen,
typing indicators, ✓ sent / ✓✓ delivered / blue ✓✓ read receipts, unread badges, replies, photo sharing,
emoji picker, delete for everyone, dark mode, desktop notifications, mobile-friendly layout. Messages persist in `data/db.json`.

## Run

```bash
npm install
npm start          # http://localhost:3000
```

The server prints a "On your network" URL – anyone on the same Wi‑Fi can open it.

## Let *everyone* use it (public internet)

* **Quick share from your PC:** `npx cloudflared tunnel --url http://localhost:3000` (or `ngrok http 3000`) gives you a public https link.
* **Permanent hosting:** deploy this folder to any Node host (Render, Railway, Fly.io, a VPS). Start command: `npm start`.
  Set `DATA_DIR` to a persistent disk/volume so accounts and messages survive restarts. `PORT` is read from the environment.

## Test

With the server running: `node test/smoke.js` (set `URL=http://host:port` to target another port).
