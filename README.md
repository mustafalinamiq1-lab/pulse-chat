# Pulse Chat

A real-time chat web app in the style of Telegram / WhatsApp, optimized for both mobile phones (PWA-ready) and desktop.

**Features:** accounts, private 1‑to‑1 chats, opt-in public group chats (join & leave any group anytime), user blocking & reporting, online / last seen, typing indicators, ✓ sent / ✓✓ delivered / blue ✓✓ read receipts, unread badges, swipe-to-reply on mobile, photo sharing, emoji picker, delete for everyone, dark mode, desktop notifications. Messages persist in `data/db.json`.

## Run

```bash
npm install
npm start          # http://localhost:3000
```

The server prints an "On your network" URL – anyone on the same Wi‑Fi can open it.

## Moderation

Users can block or report anyone from a chat header (`⋮`) or message action pill (`⚑`). Set `ADMIN_KEY` in the environment to inspect submitted reports at `/admin/reports?key=<ADMIN_KEY>`.

## Test

With the server running: `node test/smoke.js` (set `URL=http://host:port` to target another port).
