// End-to-end smoke test: two users chat via DM + lobby. Run: node test/smoke.js (server must be running)
const { io } = require('socket.io-client');
const URL = process.env.URL || 'http://localhost:3000';
const emit = (s, ev, d) => new Promise((r) => s.emit(ev, d, r));
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok  -', m); };

(async () => {
  const sfx = Math.random().toString(36).slice(2, 7);
  const a = io(URL), b = io(URL);
  await Promise.all([new Promise((r) => a.on('connect', r)), new Promise((r) => b.on('connect', r))]);
  const ra = await emit(a, 'auth:register', { username: 'alice_' + sfx, password: 'secret1' });
  const rb = await emit(b, 'auth:register', { username: 'bob_' + sfx, password: 'secret2' });
  assert(ra.ok && rb.ok, 'register two users');
  assert(!(await emit(a, 'auth:register', { username: 'alice_' + sfx, password: 'x12345' })).ok, 'duplicate username rejected');
  assert(!(await emit(a, 'auth:login', { username: 'alice_' + sfx, password: 'nope' })).ok, 'wrong password rejected');

  const boot = await emit(a, 'bootstrap');
  assert(boot.ok && boot.chats.some((c) => c.id === 'g:lobby'), 'bootstrap contains lobby');

  const dm = await emit(a, 'dm:open', { username: 'bob_' + sfx });
  assert(dm.ok, 'open DM');
  const got = new Promise((r) => b.once('message', r));
  const typing = new Promise((r) => b.once('typing', r));
  a.emit('typing', { chatId: dm.chat.id, typing: true });
  assert((await typing).typing === true, 'typing indicator delivered');
  const sent = await emit(a, 'send', { chatId: dm.chat.id, text: 'Hello Bob 👋' });
  assert(sent.ok, 'send ack');
  const ev = await got;
  assert(ev.message.text === 'Hello Bob 👋' && ev.chat.unread === 1, 'bob receives message with unread=1');
  assert(ev.message.deliveredTo.includes('bob_' + sfx), 'marked delivered because bob is online');

  const status = new Promise((r) => a.once('msg:status', r));
  await emit(b, 'read', { chatId: dm.chat.id });
  assert((await status).kind === 'read', 'alice gets read receipt');

  const hist = await emit(b, 'history', { chatId: dm.chat.id });
  assert(hist.messages.length === 1 && hist.messages[0].readBy.length === 1, 'history persisted with read state');

  const reply = await emit(b, 'send', { chatId: dm.chat.id, text: 'hi!', replyTo: sent.message.id });
  assert(reply.message.reply && reply.message.reply.text.startsWith('Hello'), 'reply quote attached');

  const lob = await emit(b, 'send', { chatId: 'g:lobby', text: 'hello everyone' });
  assert(lob.ok, 'lobby message');
  const bad = await emit(a, 'send', { chatId: 'dm:' + ['x', 'y'].join('|'), text: 'sneaky' });
  assert(!bad.ok, 'cannot post into chats you are not in');
  const img = await emit(a, 'send', { chatId: dm.chat.id, text: '', image: 'data:text/html;base64,AAAA' });
  assert(!img.ok, 'non-image payload rejected');

  const del = await emit(a, 'delete', { chatId: dm.chat.id, id: sent.message.id });
  assert(del.ok, 'delete own message');
  assert(!(await emit(b, 'delete', { chatId: dm.chat.id, id: reply.message.id + 'x' })).ok, 'cannot delete unknown message');

  const tok = io(URL); await new Promise((r) => tok.on('connect', r));
  assert((await emit(tok, 'auth:token', { username: 'alice_' + sfx, token: ra.token })).ok, 'token re-login works');
  console.log('\nALL TESTS PASSED');
  process.exit(0);
})();
