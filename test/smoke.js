// End-to-end smoke test: DMs, opt-in groups + leaving, blocking & reporting.
// Run: node test/smoke.js (server must be running)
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
  assert(boot.ok && !boot.chats.some((c) => c.id === 'g:lobby'), 'new user is NOT auto-added to Everyone lobby');
  assert(boot.groups.some((g) => g.id === 'g:lobby'), 'Everyone lobby is available in public groups');

  // Cannot post to lobby before joining, can join, post, and leave
  assert(!(await emit(b, 'send', { chatId: 'g:lobby', text: 'sneak' })).ok, 'cannot post to lobby before joining');
  const joined = await emit(b, 'group:join', { chatId: 'g:lobby' });
  assert(joined.ok && joined.chat.id === 'g:lobby', 'join Everyone lobby');
  const lob = await emit(b, 'send', { chatId: 'g:lobby', text: 'hello everyone' });
  assert(lob.ok, 'post message after joining lobby');
  const leftLobby = await emit(b, 'group:leave', { chatId: 'g:lobby' });
  assert(leftLobby.ok, 'leave Everyone lobby');
  assert(!(await emit(b, 'send', { chatId: 'g:lobby', text: 'after leave' })).ok, 'cannot post after leaving lobby');

  // Custom group create, join, leave
  const grp = await emit(a, 'group:create', { name: 'Testers ' + sfx, about: 'Testing group' });
  assert(grp.ok, 'create custom group');
  assert((await emit(b, 'group:join', { chatId: grp.chat.id })).ok, 'bob joins custom group');
  assert((await emit(a, 'group:leave', { chatId: grp.chat.id })).ok, 'creator leaves custom group');
  const lastLeave = await emit(b, 'group:leave', { chatId: grp.chat.id });
  assert(lastLeave.ok && lastLeave.listed === null, 'empty custom group cleaned up when last member leaves');

  // DM flow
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

  // Report & Block / Unblock
  const rep = await emit(a, 'report', { username: 'bob_' + sfx, chatId: dm.chat.id, messageId: reply.message.id, reason: 'Spam' });
  assert(rep.ok, 'report user/message');
  const blk = await emit(a, 'block', { username: 'bob_' + sfx });
  assert(blk.ok, 'alice blocks bob');
  assert(!(await emit(b, 'send', { chatId: dm.chat.id, text: 'blocked msg' })).ok, 'blocked user cannot send DM');
  assert(!(await emit(a, 'send', { chatId: dm.chat.id, text: 'msg while blocking' })).ok, 'blocker cannot send DM without unblocking');
  const unblk = await emit(a, 'unblock', { username: 'bob_' + sfx });
  assert(unblk.ok, 'alice unblocks bob');
  assert((await emit(b, 'send', { chatId: dm.chat.id, text: 'unblocked!' })).ok, 'DM works again after unblock');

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
