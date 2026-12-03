'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const LOBBY = 'g:lobby';
const MAX_TEXT = 4000;
const MAX_IMAGE = 2_500_000; // chars of data URL

/* ------------------------------ persistence ------------------------------ */
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { users: {}, groups: {}, messages: {} };
try {
  db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
} catch (_) { /* first run */ }
if (!db.groups.lobby) {
  db.groups.lobby = { id: 'lobby', name: 'Everyone', about: 'Public lobby – everybody is welcome here', members: Object.keys(db.users), owner: null, created: Date.now() };
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), (err) => {
      if (!err) fs.rename(tmp, DB_FILE, () => {});
    });
  }, 300);
}
function saveNow() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (_) {}
}
process.on('SIGINT', () => { saveNow(); process.exit(0); });
process.on('SIGTERM', () => { saveNow(); process.exit(0); });

/* --------------------------------- helpers -------------------------------- */
const uid = () => crypto.randomBytes(8).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const key = (name) => String(name || '').toLowerCase();
const USER_RE = /^[A-Za-z0-9_]{3,20}$/;

const online = new Map(); // userKey -> Set(socket.id)
const isOnline = (k) => online.has(k) && online.get(k).size > 0;

const dmId = (a, b) => 'dm:' + [a, b].sort().join('|');
function chatMembers(chatId) {
  if (chatId.startsWith('dm:')) return chatId.slice(3).split('|');
  const g = db.groups[chatId.slice(2)];
  return g ? g.members : [];
}
const chatExists = (chatId) => chatId.startsWith('dm:')
  ? chatId.slice(3).split('|').every((k) => db.users[k])
  : !!db.groups[chatId.slice(2)];

function publicUser(u) {
  return { name: u.name, online: isOnline(key(u.name)), lastSeen: u.lastSeen, bio: u.bio || '' };
}

function msgView(m) {
  return {
    id: m.id, chatId: m.chatId, from: db.users[m.from] ? db.users[m.from].name : m.from,
    text: m.deleted ? '' : m.text, image: m.deleted ? null : m.image, replyTo: m.replyTo || null,
    ts: m.ts, deleted: !!m.deleted, deliveredTo: m.deliveredTo, readBy: m.readBy,
  };
}
function replyPreview(chatId, id) {
  const r = (db.messages[chatId] || []).find((x) => x.id === id);
  if (!r) return null;
  return { id: r.id, from: db.users[r.from] ? db.users[r.from].name : r.from, text: r.deleted ? 'Deleted message' : (r.text || (r.image ? '📷 Photo' : '')) .slice(0, 120) };
}

function chatSummary(chatId, me) {
  const list = db.messages[chatId] || [];
  const last = list[list.length - 1];
  const unread = list.filter((m) => m.from !== me && !m.deleted && !m.readBy.includes(me)).length;
  let info;
  if (chatId.startsWith('dm:')) {
    const other = chatMembers(chatId).find((k) => k !== me) || me;
    const u = db.users[other];
    info = { type: 'dm', title: u.name, peer: publicUser(u) };
  } else {
    const g = db.groups[chatId.slice(2)];
    info = { type: 'group', title: g.name, about: g.about || '', members: g.members.length, owner: g.owner, isLobby: g.id === 'lobby' };
  }
  return Object.assign({ id: chatId, unread, last: last ? msgView(last) : null, updated: last ? last.ts : (db.groups[chatId.slice(2)] || {}).created || 0 }, info);
}

function userChats(me) {
  const ids = new Set();
  for (const g of Object.values(db.groups)) if (g.members.includes(me)) ids.add('g:' + g.id);
  for (const id of Object.keys(db.messages)) if (id.startsWith('dm:') && id.slice(3).split('|').includes(me)) ids.add(id);
  return [...ids].filter(chatExists).map((id) => chatSummary(id, me));
}

/* --------------------------------- server --------------------------------- */
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
app.get('/health', (_req, res) => res.json({ ok: true, users: Object.keys(db.users).length }));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4e6, cors: { origin: true } });

function emitToUsers(keys, event, payload) {
  for (const k of keys) io.to('u:' + k).emit(event, payload);
}

function markDelivered(me) {
  // everything addressed to `me` that was not delivered yet becomes delivered
  const touched = {}; // senderKey -> {chatId, ids[]}
  for (const chatId of Object.keys(db.messages)) {
    if (!chatMembers(chatId).includes(me)) continue;
    for (const m of db.messages[chatId]) {
      if (m.from !== me && !m.deliveredTo.includes(me)) {
        m.deliveredTo.push(me);
        const t = (touched[m.from + '|' + chatId] = touched[m.from + '|' + chatId] || { from: m.from, chatId, ids: [] });
        t.ids.push(m.id);
      }
    }
  }
  for (const t of Object.values(touched)) io.to('u:' + t.from).emit('msg:status', { chatId: t.chatId, ids: t.ids, user: db.users[me].name, kind: 'delivered' });
  if (Object.keys(touched).length) save();
}

// brute-force protection: max 15 auth attempts per IP per 10 minutes
const authHits = new Map();
function authLimited(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  const ip = (fwd ? String(fwd).split(',')[0].trim() : socket.handshake.address) || 'x';
  const now = Date.now();
  let h = authHits.get(ip);
  if (!h || h.reset < now) { h = { n: 0, reset: now + 10 * 60 * 1000 }; authHits.set(ip, h); }
  return ++h.n > 15;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of authHits) if (v.reset < now) authHits.delete(k); }, 60000).unref();

io.on('connection', (socket) => {
  let me = null; // user key
  const bucket = { tokens: 12, ts: Date.now() };
  const allow = () => {
    const now = Date.now();
    bucket.tokens = Math.min(12, bucket.tokens + (now - bucket.ts) / 500);
    bucket.ts = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  };

  function attach(k) {
    me = k;
    socket.join('u:' + k);
    if (!online.has(k)) online.set(k, new Set());
    const wasOffline = online.get(k).size === 0;
    online.get(k).add(socket.id);
    if (wasOffline) io.emit('presence', { name: db.users[k].name, online: true, lastSeen: db.users[k].lastSeen });
    markDelivered(k);
  }

  function issueToken(k) {
    const token = crypto.randomBytes(24).toString('hex');
    const u = db.users[k];
    u.tokens = (u.tokens || []).slice(-9);
    u.tokens.push(sha(token));
    save();
    return token;
  }

  const authOk = (k, token, ack) => {
    attach(k);
    ack({ ok: true, token, me: db.users[k].name });
  };

  socket.on('auth:register', async (d, ack) => {
    if (typeof ack !== 'function') return;
    if (authLimited(socket)) return ack({ ok: false, error: 'Too many attempts. Try again in a few minutes.' });
    try {
      const name = String((d && d.username) || '').trim();
      const pass = String((d && d.password) || '');
      if (!USER_RE.test(name)) return ack({ ok: false, error: 'Username must be 3–20 letters, numbers or _' });
      if (pass.length < 4 || pass.length > 100) return ack({ ok: false, error: 'Password must be at least 4 characters' });
      const k = key(name);
      if (db.users[k]) return ack({ ok: false, error: 'That username is taken' });
      db.users[k] = { name, pass: await bcrypt.hash(pass, 10), tokens: [], created: Date.now(), lastSeen: Date.now(), bio: '' };
      db.groups.lobby.members.push(k);
      const token = issueToken(k);
      save();
      io.emit('user:new', publicUser(db.users[k]));
      authOk(k, token, ack);
    } catch (e) { ack({ ok: false, error: 'Something went wrong' }); }
  });

  socket.on('auth:login', async (d, ack) => {
    if (typeof ack !== 'function') return;
    if (authLimited(socket)) return ack({ ok: false, error: 'Too many attempts. Try again in a few minutes.' });
    try {
      const k = key(d && d.username);
      const u = db.users[k];
      if (!u || !(await bcrypt.compare(String((d && d.password) || ''), u.pass))) return ack({ ok: false, error: 'Wrong username or password' });
      authOk(k, issueToken(k), ack);
    } catch (e) { ack({ ok: false, error: 'Something went wrong' }); }
  });

  socket.on('auth:token', (d, ack) => {
    if (typeof ack !== 'function') return;
    const k = key(d && d.username);
    const u = db.users[k];
    const h = sha(String((d && d.token) || ''));
    if (!u || !(u.tokens || []).includes(h)) return ack({ ok: false });
    authOk(k, d.token, ack);
  });

  socket.on('auth:logout', (d, ack) => {
    if (me && d && d.token) {
      const u = db.users[me];
      u.tokens = (u.tokens || []).filter((t) => t !== sha(String(d.token)));
      save();
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  // ---- everything below needs auth
  const guard = (fn) => (d, ack) => {
    if (!me) return typeof ack === 'function' && ack({ ok: false, error: 'Not signed in' });
    if (typeof ack !== 'function') ack = () => {};
    try { fn(d || {}, ack); } catch (e) { console.error(e); ack({ ok: false, error: 'Server error' }); }
  };

  socket.on('bootstrap', guard((d, ack) => {
    ack({
      ok: true,
      me: publicUser(db.users[me]),
      chats: userChats(me),
      users: Object.values(db.users).map(publicUser),
      groups: Object.values(db.groups).filter((g) => !g.members.includes(me)).map((g) => ({ id: 'g:' + g.id, title: g.name, about: g.about || '', members: g.members.length })),
    });
  }));

  socket.on('history', guard(({ chatId, before }, ack) => {
    if (!chatMembers(String(chatId)).includes(me)) return ack({ ok: false });
    let list = db.messages[chatId] || [];
    if (before) list = list.filter((m) => m.ts < before);
    const page = list.slice(-60);
    ack({ ok: true, hasMore: list.length > page.length, messages: page.map((m) => Object.assign(msgView(m), { reply: m.replyTo ? replyPreview(chatId, m.replyTo) : null })) });
  }));

  socket.on('send', guard(({ chatId, text, image, replyTo, tmp }, ack) => {
    chatId = String(chatId || '');
    if (!chatExists(chatId) || !chatMembers(chatId).includes(me)) return ack({ ok: false, error: 'No access to this chat' });
    if (!allow()) return ack({ ok: false, error: 'You are sending too fast' });
    text = typeof text === 'string' ? text.trim().slice(0, MAX_TEXT) : '';
    if (image) {
      if (typeof image !== 'string' || !/^data:image\/(png|jpe?g|gif|webp);base64,/.test(image) || image.length > MAX_IMAGE) return ack({ ok: false, error: 'Image not supported or too large' });
    } else image = null;
    if (!text && !image) return ack({ ok: false, error: 'Empty message' });
    const members = chatMembers(chatId);
    const m = { id: uid(), chatId, from: me, text, image, replyTo: replyTo && replyPreview(chatId, String(replyTo)) ? String(replyTo) : null, ts: Date.now(), deliveredTo: [], readBy: [] };
    for (const k of members) if (k !== me && isOnline(k)) m.deliveredTo.push(k);
    (db.messages[chatId] = db.messages[chatId] || []).push(m);
    save();
    const view = Object.assign(msgView(m), { reply: m.replyTo ? replyPreview(chatId, m.replyTo) : null });
    // make sure a brand-new DM shows up for the recipient
    const summaryFor = (k) => chatSummary(chatId, k);
    for (const k of members) io.to('u:' + k).emit('message', { message: view, chat: summaryFor(k) });
    ack({ ok: true, message: view, tmp });
  }));

  socket.on('read', guard(({ chatId }, ack) => {
    chatId = String(chatId || '');
    if (!chatMembers(chatId).includes(me)) return ack({ ok: false });
    const touched = {};
    for (const m of db.messages[chatId] || []) {
      if (m.from !== me && !m.readBy.includes(me)) {
        m.readBy.push(me);
        if (!m.deliveredTo.includes(me)) m.deliveredTo.push(me);
        (touched[m.from] = touched[m.from] || []).push(m.id);
      }
    }
    for (const [from, ids] of Object.entries(touched)) io.to('u:' + from).emit('msg:status', { chatId, ids, user: db.users[me].name, kind: 'read' });
    if (Object.keys(touched).length) save();
    ack({ ok: true });
  }));

  socket.on('typing', guard(({ chatId, typing }) => {
    chatId = String(chatId || '');
    const members = chatMembers(chatId);
    if (!members.includes(me)) return;
    emitToUsers(members.filter((k) => k !== me), 'typing', { chatId, user: db.users[me].name, typing: !!typing });
  }));

  socket.on('delete', guard(({ chatId, id }, ack) => {
    const list = db.messages[String(chatId)] || [];
    const m = list.find((x) => x.id === id);
    if (!m || m.from !== me) return ack({ ok: false });
    m.deleted = true; m.text = ''; m.image = null;
    save();
    emitToUsers(chatMembers(m.chatId), 'msg:deleted', { chatId: m.chatId, id });
    ack({ ok: true });
  }));

  socket.on('dm:open', guard(({ username }, ack) => {
    const k = key(username);
    if (!db.users[k]) return ack({ ok: false, error: 'User not found' });
    const id = dmId(me, k);
    if (!db.messages[id]) { db.messages[id] = []; save(); }
    ack({ ok: true, chat: chatSummary(id, me) });
  }));

  socket.on('group:create', guard(({ name, about }, ack) => {
    name = String(name || '').trim().slice(0, 40);
    if (name.length < 2) return ack({ ok: false, error: 'Group name is too short' });
    const id = uid();
    db.groups[id] = { id, name, about: String(about || '').trim().slice(0, 120), members: [me], owner: me, created: Date.now() };
    save();
    ack({ ok: true, chat: chatSummary('g:' + id, me) });
    socket.broadcast.emit('group:listed', { id: 'g:' + id, title: name, about: db.groups[id].about, members: 1 });
  }));

  socket.on('group:join', guard(({ chatId }, ack) => {
    const g = db.groups[String(chatId || '').slice(2)];
    if (!g) return ack({ ok: false, error: 'Group not found' });
    if (!g.members.includes(me)) { g.members.push(me); save(); }
    ack({ ok: true, chat: chatSummary('g:' + g.id, me) });
  }));

  socket.on('group:leave', guard(({ chatId }, ack) => {
    const g = db.groups[String(chatId || '').slice(2)];
    if (!g || g.id === 'lobby') return ack({ ok: false, error: 'You cannot leave this chat' });
    g.members = g.members.filter((k) => k !== me);
    save();
    ack({ ok: true, listed: { id: 'g:' + g.id, title: g.name, about: g.about || '', members: g.members.length } });
  }));

  socket.on('profile:bio', guard(({ bio }, ack) => {
    db.users[me].bio = String(bio || '').slice(0, 120);
    save();
    ack({ ok: true });
  }));

  socket.on('disconnect', () => {
    if (!me) return;
    const set = online.get(me);
    if (set) { set.delete(socket.id); if (!set.size) online.delete(me); }
    if (!isOnline(me)) {
      db.users[me].lastSeen = Date.now();
      save();
      io.emit('presence', { name: db.users[me].name, online: false, lastSeen: db.users[me].lastSeen });
    }
  });
});

// Keep-alive: Render's free plan sleeps after 15 min without inbound traffic.
// Pinging our own public URL every 10 min counts as traffic and prevents that.
const KEEPALIVE_URL = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
if (KEEPALIVE_URL && typeof fetch === 'function') {
  const ping = () => fetch(KEEPALIVE_URL.replace(/\/$/, '') + '/health').catch(() => {});
  setInterval(ping, 10 * 60 * 1000).unref();
  console.log('  Keep-alive pinging ' + KEEPALIVE_URL + ' every 10 min');
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  Pulse Chat is running!\n');
  console.log('  On this computer:   http://localhost:' + PORT);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log('  On your network:    http://' + i.address + ':' + PORT);
  }
  console.log('');
});
