(() => {
'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const isMobile = () => window.innerWidth <= 760;

/* ------------------------------ state ------------------------------ */
const S = {
  me: null, token: localStorage.getItem('pc_token'), username: localStorage.getItem('pc_user'),
  chats: new Map(), users: new Map(), groups: new Map(), blocked: new Set(),
  msgs: new Map(), hasMore: new Map(), typing: new Map(),
  active: null, replyTo: null, unreadWhileAway: 0, newId: null, signedIn: false,
  sound: localStorage.getItem('pc_sound') !== 'off',
};
const socket = io({ reconnectionDelayMax: 3000 });
const emit = (ev, data) => new Promise((res) => socket.emit(ev, data, (r) => res(r || { ok: false })));
const key = (n) => String(n || '').toLowerCase();

/* ------------------------------ utils ------------------------------ */
function color(name) { let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 55% 48%)`; }
function avatar(node, name, isGroup) {
  node.style.background = isGroup ? `linear-gradient(135deg, ${color(name)}, ${color(name + 'x')})` : color(name);
  node.textContent = isGroup ? (name.trim()[0] || '#') : name[0];
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function fmtDay(t) {
  const d = new Date(t), now = new Date();
  if (sameDay(t, now)) return 'Today';
  if (sameDay(t, now - 864e5)) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
function fmtListTime(t) {
  if (!t) return '';
  const now = new Date();
  if (sameDay(t, now)) return fmtTime(t);
  if (now - t < 6 * 864e5) return new Date(t).toLocaleDateString([], { weekday: 'short' });
  return new Date(t).toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}
function fmtSeen(t) {
  if (!t) return 'last seen recently';
  const now = new Date();
  if (sameDay(t, now)) return 'last seen today at ' + fmtTime(t);
  if (sameDay(t, now - 864e5)) return 'last seen yesterday at ' + fmtTime(t);
  return 'last seen ' + new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
function linkify(text, parent) {
  const re = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"']/gi;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    const a = el('a', null, m[0]); a.href = m[0]; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow';
    parent.append(a); last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 2800); }
function beep() {
  if (!S.sound) return;
  try {
    const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.05;
    o.connect(g); g.connect(ctx.destination); o.start();
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25); o.stop(ctx.currentTime + 0.25);
  } catch (_) {}
}
const visible = () => document.visibilityState === 'visible' && document.hasFocus();

/* ---- mobile viewport: keep the layout glued to the visible area (on-screen keyboard!) ---- */
function fitViewport() {
  const vv = window.visualViewport;
  document.documentElement.style.setProperty('--app-h', (vv ? vv.height : window.innerHeight) + 'px');
  if (vv && isMobile()) window.scrollTo(0, 0);
}
fitViewport();
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    fitViewport();
    if (S.active && document.activeElement === $('#input')) { const b = $('#messages'); b.scrollTop = b.scrollHeight; }
  });
  window.visualViewport.addEventListener('scroll', fitViewport);
}
window.addEventListener('resize', fitViewport);
window.addEventListener('orientationchange', () => setTimeout(fitViewport, 200));

/* ------------------------------ auth ------------------------------ */
let mode = 'login';
function setMode(m) {
  mode = m;
  $('#tabLogin').classList.toggle('active', m === 'login');
  $('#tabRegister').classList.toggle('active', m === 'register');
  $('#authSubmit').textContent = m === 'login' ? 'Sign in' : 'Create account';
  $('#authPass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#authError').textContent = '';
}
$('#tabLogin').onclick = () => setMode('login');
$('#tabRegister').onclick = () => setMode('register');
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#authSubmit'); btn.disabled = true;
  const r = await emit(mode === 'login' ? 'auth:login' : 'auth:register', { username: $('#authUser').value.trim(), password: $('#authPass').value });
  btn.disabled = false;
  if (!r.ok) { $('#authError').textContent = r.error || 'Failed'; return; }
  S.token = r.token; S.username = r.me;
  localStorage.setItem('pc_token', r.token); localStorage.setItem('pc_user', r.me);
  $('#authPass').value = '';
  await startApp();
};

socket.on('connect', async () => {
  $('#connection').classList.add('hidden');
  if (S.token && S.username) {
    const r = await emit('auth:token', { username: S.username, token: S.token });
    if (r.ok) return startApp();
    localStorage.removeItem('pc_token');
    S.token = null;
  }
  showAuth();
});
socket.on('disconnect', () => { if (S.signedIn) { $('#connection').textContent = 'Connecting…'; $('#connection').classList.remove('hidden'); } });
// phones suspend background tabs: reconnect as soon as the user comes back
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !socket.connected) socket.connect(); });

function showAuth() {
  S.signedIn = false;
  $('#splash').classList.add('hidden');
  $('#app').classList.add('hidden'); $('#auth').classList.remove('hidden');
  if (!isMobile()) $('#authUser').focus();
}

async function startApp() {
  const r = await emit('bootstrap');
  if (!r.ok) return showAuth();
  S.signedIn = true; S.me = r.me;
  S.chats = new Map(r.chats.map((c) => [c.id, c]));
  S.users = new Map(r.users.map((u) => [key(u.name), u]));
  S.groups = new Map(r.groups.map((g) => [g.id, g]));
  S.blocked = new Set((r.blocked || []).map(key));
  S.msgs.clear(); S.hasMore.clear();
  $('#splash').classList.add('hidden');
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  avatar($('#meBtn'), S.me.name);
  renderList();
  if (S.active && S.chats.has(S.active)) await openChat(S.active, true);
  else {
    if (S.active) closeChatView();
    if (location.hash.startsWith('#u=')) startDM(decodeURIComponent(location.hash.slice(3)));
  }
  updateTitle();
}

/* ------------------------------ chat list ------------------------------ */
function lastPreview(c) {
  const m = c.last;
  if (!m) return c.type === 'group' ? (c.about || 'No messages yet') : 'Say hello 👋';
  let t = m.deleted ? 'Message deleted' : (m.text || '📷 Photo');
  if (m.image && m.text) t = '📷 ' + t;
  if (!m.deleted && m.from === S.me.name) t = 'You: ' + t;
  else if (c.type === 'group' && !m.deleted) t = m.from + ': ' + t;
  return t;
}
function typingNames(chatId) { const t = S.typing.get(chatId); return t ? [...t.keys()] : []; }

function chatItem(c) {
  const it = el('div', 'item' + (c.id === S.active ? ' active' : ''));
  it.setAttribute('role', 'listitem');
  const av = el('div', 'avatar'); avatar(av, c.title, c.type === 'group');
  if (c.type === 'dm' && c.peer.online && !S.blocked.has(key(c.title))) av.append(el('span', 'dot'));
  const body = el('div', 'body');
  const r1 = el('div', 'row'); r1.append(el('span', 'title', c.title + (c.type === 'dm' && key(c.title) === key(S.me.name) ? ' (You)' : '')), el('span', 'time', fmtListTime(c.last ? c.last.ts : 0)));
  const r2 = el('div', 'row');
  const tn = typingNames(c.id);
  const pv = el('span', 'preview' + (tn.length ? ' typing-prev' : ''), tn.length ? (c.type === 'group' ? tn.join(', ') + ' typing…' : 'typing…') : lastPreview(c));
  r2.append(pv);
  if (c.unread) r2.append(el('span', 'badge', c.unread > 99 ? '99+' : String(c.unread)));
  body.append(r1, r2); it.append(av, body);
  it.onclick = () => openChat(c.id);
  return it;
}

function renderList() {
  const box = $('#chatList'); box.textContent = '';
  const q = key($('#search').value.trim());
  const chats = [...S.chats.values()].sort((a, b) => (b.last ? b.last.ts : b.updated) - (a.last ? a.last.ts : a.updated));
  const shown = q ? chats.filter((c) => key(c.title).includes(q)) : chats;
  shown.forEach((c) => box.append(chatItem(c)));
  if (q) {
    const dmPeers = new Set([...S.chats.values()].filter((c) => c.type === 'dm').map((c) => key(c.title)));
    const people = [...S.users.values()].filter((u) => key(u.name).includes(q) && !dmPeers.has(key(u.name)) && key(u.name) !== key(S.me.name) && !S.blocked.has(key(u.name)));
    if (people.length) {
      box.append(el('div', 'section-title', 'People'));
      people.slice(0, 20).forEach((u) => {
        const it = el('div', 'item'); const av = el('div', 'avatar'); avatar(av, u.name);
        const b = el('div', 'body'); b.append(el('div', 'title', u.name), el('div', 'preview', u.online ? 'online' : fmtSeen(u.lastSeen)));
        it.append(av, b); it.onclick = () => { $('#search').value = ''; startDM(u.name); }; box.append(it);
      });
    }
    const gs = [...S.groups.values()].filter((g) => key(g.title).includes(q));
    if (gs.length) {
      box.append(el('div', 'section-title', 'Public groups'));
      gs.slice(0, 20).forEach((g) => {
        const it = el('div', 'item'); const av = el('div', 'avatar'); avatar(av, g.title, true);
        const b = el('div', 'body'); b.append(el('div', 'title', g.title), el('div', 'preview', g.members + ' members · tap to join'));
        it.append(av, b); it.onclick = () => joinGroup(g.id); box.append(it);
      });
    }
    if (!shown.length && !people.length && !gs.length) box.append(el('div', 'list-empty', 'Nothing found'));
  } else if (!shown.length) {
    const e = el('div', 'list-empty'); e.append(el('p', null, 'No chats yet. Find someone to talk to or join a group.'));
    const row = el('div', 'chips'); row.style.justifyContent = 'center';
    const a = el('button', 'chip', '💬 Find people'); a.onclick = peopleDialog;
    const b = el('button', 'chip', '🔎 Browse groups'); b.onclick = browseDialog;
    row.append(a, b); e.append(row); box.append(e);
  }
}
$('#search').oninput = renderList;
$('#fab').onclick = peopleDialog;
$('#emptyPeople').onclick = peopleDialog;
$('#emptyBrowse').onclick = browseDialog;

async function startDM(name) {
  const r = await emit('dm:open', { username: name });
  if (!r.ok) return toast(r.error || 'Could not open chat');
  if (!S.chats.has(r.chat.id)) S.chats.set(r.chat.id, r.chat);
  renderList(); openChat(r.chat.id);
}
async function joinGroup(id) {
  const r = await emit('group:join', { chatId: id });
  if (!r.ok) return toast(r.error || 'Could not join');
  S.groups.delete(id); S.chats.set(r.chat.id, r.chat); $('#search').value = ''; renderList(); openChat(r.chat.id);
}

/* ------------------------------ open / close chat ------------------------------ */
function pushChatState() {
  // phone "back" gesture/button returns to the chat list instead of leaving the site
  if (isMobile() && !(history.state && history.state.chat)) history.pushState({ chat: true }, '');
}
function closeChatView() {
  $('#app').classList.remove('in-chat');
  S.active = null; S.replyTo = null;
  $('#chat').classList.add('hidden'); $('#empty').classList.remove('hidden');
  renderList();
}
function backToList() {
  if (history.state && history.state.chat) history.back(); else closeChatView();
}
window.addEventListener('popstate', () => { if (S.active && $('#app').classList.contains('in-chat')) closeChatView(); });
$('#backBtn').onclick = backToList;

function updateComposer() {
  const c = S.chats.get(S.active);
  const blocked = !!(c && c.type === 'dm' && S.blocked.has(key(c.title)));
  $('#composer').classList.toggle('hidden', blocked);
  $('#blockedBar').classList.toggle('hidden', !blocked);
  if (blocked) $('#replyBar').classList.add('hidden');
}

async function openChat(id, force) {
  const c = S.chats.get(id); if (!c) return;
  if (S.active !== id) { S.replyTo = null; $('#replyBar').classList.add('hidden'); }
  S.active = id;
  $('#empty').classList.add('hidden'); $('#chat').classList.remove('hidden');
  $('#app').classList.add('in-chat');
  pushChatState();
  avatar($('#chatAvatar'), c.title, c.type === 'group');
  $('#chatName').textContent = c.title;
  updateComposer();
  updateHeader();
  if (!S.msgs.has(id) || force) {
    $('#messages').textContent = '';
    const r = await emit('history', { chatId: id });
    if (S.active !== id) return;
    S.msgs.set(id, r.ok ? r.messages : []); S.hasMore.set(id, !!(r.ok && r.hasMore));
  }
  renderMessages(true);
  markRead();
  renderList();
  if (!isMobile()) $('#input').focus();
}

function updateHeader() {
  const c = S.chats.get(S.active); if (!c) return;
  const sub = $('#chatSub');
  const tn = typingNames(c.id);
  sub.classList.toggle('live', tn.length > 0 || (c.type === 'dm' && c.peer.online));
  if (tn.length) sub.textContent = c.type === 'group' ? tn.join(', ') + (tn.length > 1 ? ' are typing…' : ' is typing…') : 'typing…';
  else if (c.type === 'dm') sub.textContent = key(c.title) === key(S.me.name) ? 'Saved messages' : (c.peer.online ? 'online' : fmtSeen(c.peer.lastSeen));
  else sub.textContent = c.members + (c.members === 1 ? ' member' : ' members') + (c.about ? ' · ' + c.about : '');
}

function statusOf(m, c) {
  if (c.type === 'dm') {
    const other = key(c.title);
    if (other === key(S.me.name)) return 'read';
    if (m.readBy.includes(other)) return 'read';
    if (m.deliveredTo.includes(other)) return 'delivered';
    return 'sent';
  }
  const need = Math.max(1, c.members - 1);
  if (m.readBy.length >= need) return 'read';
  if (m.deliveredTo.length > 0) return 'delivered';
  return 'sent';
}

function attachSwipeToReply(w, m) {
  let sx = 0, sy = 0, dx = 0, on = false, lock = false;
  w.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; dx = 0; on = true; lock = false; }, { passive: true });
  w.addEventListener('touchmove', (e) => {
    if (!on) return;
    const t = e.touches[0], x = t.clientX - sx, y = t.clientY - sy;
    if (!lock && Math.abs(y) > 12 && Math.abs(y) > Math.abs(x)) { on = false; return; } // vertical scroll wins
    if (x < -8) { lock = true; dx = Math.max(x, -80); w.style.transition = 'none'; w.style.transform = `translateX(${dx}px)`; }
  }, { passive: true });
  const end = () => {
    if (!lock && !dx) { on = false; return; }
    on = false; w.style.transition = ''; w.style.transform = '';
    if (dx < -56) { setReply(m); if (navigator.vibrate) navigator.vibrate(10); }
    dx = 0; lock = false;
  };
  w.addEventListener('touchend', end); w.addEventListener('touchcancel', end);
}

function buildMsg(m, prev, next, c) {
  const mine = m.from === S.me.name;
  const grp = c.type === 'group';
  const w = el('div', 'msg ' + (mine ? 'out' : 'in'));
  w.dataset.id = m.id;
  const startsRun = !prev || prev.from !== m.from || !sameDay(prev.ts, m.ts);
  const endsRun = !next || next.from !== m.from || !sameDay(next.ts, m.ts);
  if (startsRun) w.classList.add('first');
  if (endsRun) w.classList.add('last');
  if (m.id === S.newId) { w.style.animation = 'pop .14s ease-out'; S.newId = null; }
  const b = el('div', 'bubble');
  if (grp && !mine && startsRun) { const s = el('div', 'sender', m.from); s.style.color = color(m.from); s.onclick = (e) => { e.stopPropagation(); userSheet(m.from); }; b.append(s); }
  if (m.deleted) {
    b.append(el('div', 'text deleted', '🚫 This message was deleted'));
  } else {
    if (m.reply) {
      const q = el('div', 'quote'); q.append(el('b', null, m.reply.from), el('span', null, m.reply.text || ''));
      q.onclick = (e) => { e.stopPropagation(); jumpTo(m.reply.id); }; b.append(q);
    }
    if (m.image) { const img = el('img', 'photo'); img.src = m.image; img.alt = 'photo'; img.loading = 'lazy'; img.onclick = (e) => { e.stopPropagation(); openLightbox(m.image); }; b.append(img); }
    if (m.text) { const t = el('div', 'text'); linkify(m.text, t); b.append(t); }
  }
  const meta = el('span', 'meta'); meta.append(fmtTime(m.ts));
  if (mine && !m.deleted) {
    const st = statusOf(m, c);
    const tk = el('span', 'ticks' + (st === 'read' ? ' read' : ''), st === 'sent' ? '✓' : '✓✓');
    tk.title = st; meta.append(tk);
  }
  b.append(meta);
  if (!m.deleted) {
    const act = el('div', 'actions');
    const rb = el('button', null, '↩'); rb.title = 'Reply'; rb.onclick = (e) => { e.stopPropagation(); setReply(m); w.classList.remove('sel'); };
    act.append(rb);
    if (mine) {
      const db = el('button', null, '🗑'); db.title = 'Delete'; db.onclick = (e) => { e.stopPropagation(); w.classList.remove('sel'); confirmModal('Delete message?', 'Delete this message for everyone?', 'Delete', () => emit('delete', { chatId: m.chatId, id: m.id })); }; act.append(db);
    } else {
      const fb = el('button', null, '⚑'); fb.title = 'Report'; fb.onclick = (e) => { e.stopPropagation(); w.classList.remove('sel'); reportDialog(m.from, m); }; act.append(fb);
    }
    w.append(act);
    b.onclick = () => { document.querySelectorAll('.msg.sel').forEach((x) => x !== w && x.classList.remove('sel')); w.classList.toggle('sel'); };
    attachSwipeToReply(w, m);
  }
  w.append(b);
  return w;
}

function renderMessages(stickBottom, keepFromBottom) {
  const box = $('#messages');
  const c = S.chats.get(S.active); if (!c) return;
  const list = S.msgs.get(S.active) || [];
  const prevBottom = box.scrollHeight - box.scrollTop;
  box.textContent = '';
  if (S.hasMore.get(S.active)) { const b = el('button', 'load-more', 'Load earlier messages'); b.onclick = loadMore; box.append(b); }
  if (!list.length) { const e = el('div', 'day', c.type === 'dm' ? 'No messages yet – say hi!' : 'Be the first to write something'); box.append(e); }
  list.forEach((m, i) => {
    if (i === 0 || !sameDay(list[i - 1].ts, m.ts)) box.append(el('div', 'day', fmtDay(m.ts)));
    box.append(buildMsg(m, list[i - 1], list[i + 1], c));
  });
  if (keepFromBottom) box.scrollTop = box.scrollHeight - prevBottom;
  else if (stickBottom) box.scrollTop = box.scrollHeight;
  else box.scrollTop = box.scrollHeight - prevBottom;
  onScroll();
}
async function loadMore() {
  const list = S.msgs.get(S.active); if (!list || !list.length) return;
  const id = S.active;
  const r = await emit('history', { chatId: id, before: list[0].ts });
  if (!r.ok || S.active !== id) return;
  S.msgs.set(id, r.messages.concat(list)); S.hasMore.set(id, r.hasMore);
  renderMessages(false, true);
}
function jumpTo(id) {
  const n = document.querySelector(`.msg[data-id="${id}"]`);
  if (!n) return toast('Original message is not loaded');
  n.scrollIntoView({ block: 'center', behavior: 'smooth' }); n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 1300);
}
function atBottom() { const b = $('#messages'); return b.scrollHeight - b.scrollTop - b.clientHeight < 80; }
function onScroll() { const show = !atBottom(); $('#toBottom').classList.toggle('hidden', !show); if (!show) { S.unreadWhileAway = 0; $('#toBottomBadge').classList.add('hidden'); } }
$('#messages').addEventListener('scroll', onScroll);
$('#toBottom').onclick = () => { const b = $('#messages'); b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' }); };

function markRead() {
  const c = S.chats.get(S.active);
  if (!c || !visible()) return;
  if (c.unread) { c.unread = 0; renderList(); updateTitle(); }
  emit('read', { chatId: c.id });
}
window.addEventListener('focus', markRead);
document.addEventListener('visibilitychange', markRead);

/* ------------------------------ sending ------------------------------ */
const input = $('#input');
function autoGrow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, isMobile() ? 110 : 140) + 'px'; }
let typingOn = false, typingT;
function sendTyping(on) { if (S.active && typingOn !== on) { typingOn = on; socket.emit('typing', { chatId: S.active, typing: on }); } }
input.addEventListener('input', () => {
  autoGrow();
  if (input.value.trim()) { sendTyping(true); clearTimeout(typingT); typingT = setTimeout(() => sendTyping(false), 2500); } else sendTyping(false);
});
input.addEventListener('keydown', (e) => {
  // desktop: Enter sends, Shift+Enter = new line. phones: Enter = new line, use the send button.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !(window.matchMedia('(pointer: coarse)').matches && isMobile())) { e.preventDefault(); submit(); }
});
$('#sendBtn').onmousedown = (e) => e.preventDefault(); // keep the keyboard open on phones
$('#sendBtn').onclick = () => submit();

async function submit(image) {
  if (image instanceof Event) image = null;
  const text = input.value.trim();
  if ((!text && !image) || !S.active) return;
  if (!socket.connected) return toast('You are offline – reconnecting…');
  const payload = { chatId: S.active, text, image: image || null, replyTo: S.replyTo ? S.replyTo.id : null };
  input.value = ''; autoGrow(); clearTimeout(typingT); sendTyping(false); clearReply();
  if (!isMobile()) input.focus();
  const r = await emit('send', payload);
  if (!r.ok) { toast(r.error || 'Failed to send'); if (!image) { input.value = text; autoGrow(); } }
}

function setReply(m) {
  S.replyTo = m;
  $('#replyWho').textContent = m.from + ' ';
  $('#replyTxt').textContent = m.text || '📷 Photo';
  $('#replyBar').classList.remove('hidden'); input.focus();
}
function clearReply() { S.replyTo = null; $('#replyBar').classList.add('hidden'); }
$('#replyCancel').onclick = clearReply;

/* emoji */
const EMOJI = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 😎 🤩 🥳 😏 😒 😞 😔 😢 😭 😤 😡 🤯 😱 🤔 🤗 🤫 🙄 😴 🤤 😷 🤒 🥵 🥶 👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 💪 👋 🤙 ☝️ 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 💯 🔥 ✨ ⭐ 🎉 🎁 🎂 🍕 🍔 🍟 ☕ 🍺 ⚽ 🎮 🎧 🚀 🌈 ☀️ 🌙 🐶 🐱 🦊 🐼 🐵 🦄 🌹'.split(' ');
const panel = $('#emojiPanel');
EMOJI.forEach((e) => { const b = el('button', null, e); b.type = 'button'; b.onmousedown = (ev) => ev.preventDefault(); b.onclick = () => { const s = input.selectionStart; input.setRangeText(e, s, input.selectionEnd, 'end'); input.dispatchEvent(new Event('input')); }; panel.append(b); });
$('#emojiBtn').onclick = (e) => { e.stopPropagation(); panel.classList.toggle('hidden'); };
document.addEventListener('click', (e) => {
  if (!panel.contains(e.target)) panel.classList.add('hidden');
  if (!$('#menu').contains(e.target) && e.target.closest('#menuBtn') == null) $('#menu').classList.add('hidden');
  if (!e.target.closest('.msg')) document.querySelectorAll('.msg.sel').forEach((x) => x.classList.remove('sel'));
});

/* images */
$('#attachBtn').onclick = () => $('#file').click();
$('#file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) prepareImage(f); };
input.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); prepareImage(f); } });
function toDataURL(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      const max = 1280; let { width: w, height: h } = img;
      const k = Math.min(1, max / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url); resolve(cv.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error('bad image')); img.src = url;
  });
}
async function prepareImage(file) {
  if (!S.active) return;
  let data; try { data = await toDataURL(file); } catch { return toast('Could not read that image'); }
  if (data.length > 2_400_000) return toast('Image is too large');
  const body = el('div'); const img = el('img'); img.src = data; img.style.cssText = 'max-width:100%;max-height:300px;border-radius:12px;display:block;margin:0 auto 10px';
  const cap = el('input'); cap.placeholder = 'Add a caption…'; cap.value = input.value; body.append(img, cap);
  modal('Send photo', body, [['Cancel'], ['Send', true, () => { input.value = cap.value; submit(data); }]]);
  if (!isMobile()) cap.focus();
  cap.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); closeModal(); input.value = cap.value; submit(data); } };
}
function openLightbox(src) { const l = $('#lightbox'); l.querySelector('img').src = src; l.classList.remove('hidden'); }
$('#lightbox').onclick = () => $('#lightbox').classList.add('hidden');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#lightbox').classList.add('hidden'); closeModal(); clearReply(); } });

/* ------------------------------ socket events ------------------------------ */
socket.on('message', ({ message: m, chat }) => {
  if (!S.signedIn) return;
  const mine = m.from === S.me.name;
  if (!mine && S.blocked.has(key(m.from))) return;
  const prev = S.chats.get(chat.id);
  if (!prev) S.chats.set(chat.id, chat);
  else Object.assign(prev, chat);
  const c = S.chats.get(chat.id);
  const t = S.typing.get(chat.id); if (t && t.has(m.from)) { clearTimeout(t.get(m.from)); t.delete(m.from); }
  const list = S.msgs.get(chat.id);
  const isActive = S.active === chat.id;
  if (list && !list.some((x) => x.id === m.id)) list.push(m);
  if (isActive) {
    const stick = mine || atBottom();
    S.newId = m.id;
    renderMessages(stick);
    if (!mine) {
      if (visible()) { c.unread = 0; emit('read', { chatId: c.id }); } else { c.unread = chat.unread; }
      if (!stick) { S.unreadWhileAway++; const bd = $('#toBottomBadge'); bd.textContent = S.unreadWhileAway; bd.classList.remove('hidden'); }
    }
    updateHeader();
  }
  if (!mine && (!isActive || !visible())) { beep(); notify(c, m); }
  renderList(); updateTitle();
});
socket.on('msg:status', ({ chatId, ids, user, kind }) => {
  const list = S.msgs.get(chatId); if (!list) return;
  const u = key(user);
  list.forEach((m) => {
    if (!ids.includes(m.id)) return;
    if (kind === 'read' && !m.readBy.includes(u)) m.readBy.push(u);
    if (!m.deliveredTo.includes(u)) m.deliveredTo.push(u);
  });
  if (S.active === chatId) { const keep = atBottom(); renderMessages(keep); }
});
socket.on('msg:deleted', ({ chatId, id }) => {
  const list = S.msgs.get(chatId);
  if (list) { const m = list.find((x) => x.id === id); if (m) { m.deleted = true; m.text = ''; m.image = null; } }
  const c = S.chats.get(chatId); if (c && c.last && c.last.id === id) { c.last.deleted = true; c.last.text = ''; c.last.image = null; }
  if (S.active === chatId) renderMessages(atBottom());
  renderList();
});
socket.on('typing', ({ chatId, user, typing }) => {
  if (S.blocked.has(key(user))) return;
  let t = S.typing.get(chatId); if (!t) S.typing.set(chatId, (t = new Map()));
  if (t.has(user)) clearTimeout(t.get(user));
  if (typing) t.set(user, setTimeout(() => { t.delete(user); updateHeader(); renderList(); }, 4000)); else t.delete(user);
  if (S.active === chatId) updateHeader();
  renderList();
});
socket.on('presence', ({ name, online, lastSeen }) => {
  const u = S.users.get(key(name));
  if (u) { u.online = online; u.lastSeen = lastSeen; } else S.users.set(key(name), { name, online, lastSeen });
  for (const c of S.chats.values()) if (c.type === 'dm' && key(c.title) === key(name)) { c.peer.online = online; c.peer.lastSeen = lastSeen; }
  if (S.signedIn) { updateHeader(); renderList(); }
});
socket.on('user:new', (u) => { S.users.set(key(u.name), u); });
socket.on('group:listed', (g) => { if (!S.chats.has(g.id)) S.groups.set(g.id, g); if (S.signedIn) renderList(); });
socket.on('group:count', ({ id, members }) => {
  const g = S.groups.get(id); if (g) g.members = members;
  const c = S.chats.get(id); if (c) c.members = members;
  if (S.signedIn) { if (S.active === id) updateHeader(); renderList(); }
});
socket.on('group:gone', ({ id }) => { S.groups.delete(id); if (S.signedIn) renderList(); });

function updateTitle() {
  const n = [...S.chats.values()].reduce((a, c) => a + (c.unread || 0), 0);
  document.title = (n ? `(${n}) ` : '') + 'Pulse Chat';
}
function notify(c, m) {
  if (!('Notification' in window) || Notification.permission !== 'granted' || visible()) return;
  try { const n = new Notification(c.type === 'group' ? `${m.from} in ${c.title}` : m.from, { body: m.text || '📷 Photo', tag: c.id }); n.onclick = () => { window.focus(); openChat(c.id); }; } catch (_) {}
}

/* ------------------------------ modals ------------------------------ */
function modal(title, body, buttons) {
  $('#modalTitle').textContent = title; $('#modalTitle').classList.toggle('hidden', !title);
  const mb = $('#modalBody'); mb.textContent = ''; mb.append(body);
  const ac = $('#modalActions'); ac.textContent = '';
  buttons.forEach(([label, primary, fn]) => {
    const b = el('button', 'btn ' + (primary ? 'primary' : 'ghost'), label);
    b.onclick = async () => { const r = fn ? await fn() : null; if (r !== false) closeModal(); };
    ac.append(b);
  });
  $('#modal').classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };
function opt(parent, label, fn, danger) { const b = el('button', 'opt' + (danger ? ' danger' : ''), label); b.onclick = fn; parent.append(b); return b; }
function confirmModal(title, text, okLabel, fn) {
  modal(title, el('p', 'muted', text), [['Cancel'], [okLabel, true, fn]]);
}

/* ---- people / groups ---- */
function peopleDialog() {
  $('#menu').classList.add('hidden');
  const body = el('div');
  const q = el('input'); q.placeholder = 'Search people…'; q.autocomplete = 'off';
  const chips = el('div', 'chips');
  const g1 = el('button', 'chip', '👥 New group'); g1.onclick = () => { closeModal(); newGroupDialog(); };
  const g2 = el('button', 'chip', '🔎 Browse groups'); g2.onclick = () => { closeModal(); browseDialog(); };
  chips.append(g1, g2);
  const list = el('div');
  const draw = () => {
    list.textContent = '';
    const s = key(q.value.trim());
    const us = [...S.users.values()].filter((u) => key(u.name) !== key(S.me.name) && !S.blocked.has(key(u.name)) && (!s || key(u.name).includes(s)))
      .sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name)).slice(0, 60);
    if (!us.length) list.append(el('div', 'list-empty', s ? 'Nobody found' : 'No other users yet. Share the link with friends!'));
    us.forEach((u) => {
      const row = el('div', 'who-row'); const av = el('div', 'avatar sm'); avatar(av, u.name);
      const bd = el('div', 'body'); bd.append(el('b', null, u.name), el('span', 'muted', u.online ? 'online' : fmtSeen(u.lastSeen)));
      row.append(av, bd); row.onclick = () => { closeModal(); startDM(u.name); }; list.append(row);
    });
  };
  q.oninput = draw; draw();
  body.append(q, chips, list);
  modal('New chat', body, [['Close']]);
}
function newGroupDialog() {
  const body = el('div'); const n = el('input'); n.placeholder = 'Group name'; n.maxLength = 40; const a = el('input'); a.placeholder = 'Description (optional)'; a.maxLength = 120; body.append(n, a);
  modal('New group', body, [['Cancel'], ['Create', true, async () => {
    const r = await emit('group:create', { name: n.value, about: a.value });
    if (!r.ok) { toast(r.error || 'Failed'); return false; }
    S.chats.set(r.chat.id, r.chat); renderList(); openChat(r.chat.id); return true;
  }]]);
  if (!isMobile()) n.focus();
}
function browseDialog() {
  $('#menu').classList.add('hidden');
  const body = el('div'); const gs = [...S.groups.values()];
  if (!gs.length) body.append(el('div', 'list-empty', 'No other public groups. Create one!'));
  gs.forEach((g) => {
    const row = el('div', 'group-row'); const av = el('div', 'avatar sm'); avatar(av, g.title, true);
    const bd = el('div', 'body'); bd.append(el('b', null, g.title), el('span', 'muted', `${g.members} members${g.about ? ' · ' + g.about : ''}`));
    const jb = el('button', 'action', 'Join'); jb.onclick = () => { closeModal(); joinGroup(g.id); };
    row.append(av, bd, jb); body.append(row);
  });
  modal('Public groups', body, [['Close', true]]);
}
function leaveGroup(c) {
  confirmModal(`Leave "${c.title}"?`, 'You can rejoin public groups anytime from Browse groups.', 'Leave', async () => {
    const r = await emit('group:leave', { chatId: c.id });
    if (!r.ok) return toast(r.error || 'Failed');
    S.chats.delete(c.id); S.msgs.delete(c.id);
    if (r.listed) S.groups.set(r.listed.id, r.listed);
    if (S.active === c.id) backToList(); else renderList();
    renderList(); updateTitle(); toast('You left ' + c.title);
  });
}

/* ---- people: profile, block, report ---- */
async function applyBlock(name, on) {
  const r = await emit(on ? 'block' : 'unblock', { username: name });
  if (!r.ok) return toast(r.error || 'Failed');
  closeModal();
  toast(on ? `${name} blocked` : `${name} unblocked`);
  await startApp(); // reload lists with the new block state
}
function setBlocked(name, on) {
  if (!on) return applyBlock(name, false);
  confirmModal(`Block ${name}?`, "You won't receive their messages and they can't message you.", 'Block', () => applyBlock(name, true));
}
function userSheet(name) {
  const k = key(name);
  const u = S.users.get(k) || { name, online: false };
  const isMe = k === key(S.me.name);
  const activeChat = S.chats.get(S.active);
  const alreadyInDM = !!(activeChat && activeChat.type === 'dm' && key(activeChat.title) === k);
  const b = el('div', 'profile'); const av = el('div', 'avatar'); avatar(av, u.name);
  b.append(av, el('h3', null, u.name));
  if (!S.blocked.has(k)) b.append(el('div', 'muted', u.online ? 'online' : fmtSeen(u.lastSeen)));
  if (u.bio) b.append(el('div', null, u.bio));
  if (!isMe) {
    const o = el('div', 'opts');
    if (!S.blocked.has(k) && !alreadyInDM) opt(o, '💬 Send message', () => { closeModal(); startDM(u.name); });
    if (S.blocked.has(k)) opt(o, '✅ Unblock', () => setBlocked(u.name, false));
    else opt(o, '🚫 Block', () => setBlocked(u.name, true), true);
    opt(o, '⚑ Report', () => reportDialog(u.name), true);
    b.append(o);
  }
  modal('', b, [['Close', true]]);
}
function reportDialog(name, m) {
  const b = el('div'); b.append(el('p', 'muted', `Why are you reporting ${name}?`));
  const o = el('div', 'opts');
  ['Spam', 'Harassment or bullying', 'Inappropriate content', 'Something else'].forEach((reason) => opt(o, reason, async () => {
    const r = await emit('report', { username: name, chatId: S.active, messageId: m ? m.id : null, reason });
    closeModal();
    toast(r.ok ? 'Report sent. Thank you! You can also block this user.' : (r.error || 'Could not send report'));
  }));
  b.append(o);
  modal('Report ' + name, b, [['Cancel']]);
}
function blockedDialog() {
  const b = el('div');
  if (!S.blocked.size) b.append(el('div', 'list-empty', 'You have not blocked anyone.'));
  [...S.blocked].forEach((k) => {
    const name = (S.users.get(k) || { name: k }).name;
    const row = el('div', 'group-row'); const av = el('div', 'avatar sm'); avatar(av, name);
    const bd = el('div', 'body'); bd.append(el('b', null, name));
    const ub = el('button', 'action', 'Unblock'); ub.onclick = () => setBlocked(name, false);
    row.append(av, bd, ub); b.append(row);
  });
  modal('Blocked users', b, [['Close', true]]);
}
function chatSheet() {
  const c = S.chats.get(S.active); if (!c) return;
  if (c.type === 'dm') { if (key(c.title) === key(S.me.name)) return; return userSheet(c.title); }
  const b = el('div', 'profile'); const av = el('div', 'avatar'); avatar(av, c.title, true);
  b.append(av, el('h3', null, c.title), el('div', 'muted', c.members + (c.members === 1 ? ' member' : ' members')));
  if (c.about) b.append(el('div', null, c.about));
  const o = el('div', 'opts'); opt(o, '🚪 Leave group', () => leaveGroup(c), true); b.append(o);
  modal('', b, [['Close', true]]);
}
$('#chatMenuBtn').onclick = chatSheet;
$('#chatAvatar').onclick = chatSheet;
$('.chat-title').onclick = chatSheet;
$('#unblockBtn').onclick = () => { const c = S.chats.get(S.active); if (c) setBlocked(c.title, false); };

$('#meBtn').onclick = () => {
  const b = el('div', 'profile'); const av = el('div', 'avatar'); avatar(av, S.me.name);
  const bio = el('input'); bio.placeholder = 'About you…'; bio.maxLength = 120; bio.value = S.me.bio || '';
  b.append(av, el('h3', null, S.me.name), bio);
  modal('Your profile', b, [['Close'], ['Save', true, async () => { S.me.bio = bio.value; await emit('profile:bio', { bio: bio.value }); toast('Saved'); }]]);
};
$('#menuBtn').onclick = (e) => { e.stopPropagation(); $('#menu').classList.toggle('hidden'); };
$('#menu').onclick = async (e) => {
  const act = e.target.dataset.act; if (!act) return; $('#menu').classList.add('hidden');
  if (act === 'theme') { const d = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = d; localStorage.setItem('pc_theme', d); }
  if (act === 'sound') { S.sound = !S.sound; localStorage.setItem('pc_sound', S.sound ? 'on' : 'off'); toast('Sounds ' + (S.sound ? 'on' : 'off')); }
  if (act === 'logout') { await emit('auth:logout', { token: S.token }); localStorage.removeItem('pc_token'); localStorage.removeItem('pc_user'); location.reload(); }
  if (act === 'people') peopleDialog();
  if (act === 'newGroup') newGroupDialog();
  if (act === 'browse') browseDialog();
  if (act === 'blocked') blockedDialog();
  if ('Notification' in window && Notification.permission === 'default' && !isMobile()) Notification.requestPermission();
};

/* ------------------------------ boot ------------------------------ */
const savedTheme = localStorage.getItem('pc_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = savedTheme;
setInterval(() => { if (S.signedIn) updateHeader(); }, 60000);
})();
