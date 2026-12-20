// Team chat (core/chat.js): direct messages stay between the two people, position chats follow who holds the
// position, groups (who adds, removes, renames, leaves), unread counts and the badge, one alert per chat until it's
// read (never a text), deleting and moderation, the admins' switches, the rate limit, Spanish errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { dmId, positionId } from '../core/chat.js';
import { translateError } from '../core/errors.js';

function setup() {
  const store = new MemoryStore();
  let clock = new Date('2026-12-01T18:00:00Z').getTime();
  const now = () => new Date(clock);
  const tick = (ms = 1000) => { clock += ms; };
  store.insert('settings', { id: 'settings', restaurantName: 'Test Bistro' });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', order: 1 });
  store.insert('jobCodes', { id: 'job_bar', name: 'Bartender', order: 2 });
  const person = (id, role, jobs = []) => store.insert('users', { id, name: `${id} Person`, role, email: `${id}@test.local`, active: true, availability: {}, jobCodes: jobs.map((j) => ({ jobCodeId: j })) });
  person('usr_a', 'employee', ['job_srv']);
  person('usr_b', 'employee', ['job_srv']);
  person('usr_c', 'employee', ['job_bar']);
  person('usr_m', 'manager', []);
  person('usr_adm', 'admin', []);
  const svc = createService(store, { now });
  const call = (id, method, args = {}) => { tick(); return svc.call(store.get('users', id), method, args); };
  const refused = (fn, status, message) => assert.throws(fn, (e) => e.status === status && (!message || e.message === message));
  const notes = (id) => store.list('notifications', (n) => n.userId === id && n.chatId);
  return { store, call, refused, notes, tick };
}

test('direct messages: made on the first message, unread for the other person, private from managers', () => {
  const { call, refused, notes } = setup();
  const id = dmId('usr_a', 'usr_b');
  assert.equal(call('usr_a', 'chat.get', { id }).messages.length, 0, 'an empty direct message opens before anything is sent');
  const r = call('usr_a', 'chat.send', { to: 'usr_b', text: '  Can you cover Friday?  ' });
  assert.equal(r.chat.id, id);
  assert.equal(r.message.text, 'Can you cover Friday?');
  assert.deepEqual(call('usr_b', 'chat.summary'), { on: true, unread: 1, chats: 1 });
  assert.equal(call('usr_a', 'chat.summary').unread, 0, 'your own messages are read');
  const row = call('usr_b', 'chat.list').find((c) => c.id === id);
  assert.equal(row.name, 'usr_a Person', 'a direct message is named after the other person');
  assert.equal(row.unread, 1);

  // One alert per chat until it's read; never texted.
  call('usr_a', 'chat.send', { id, text: 'Or Saturday' });
  assert.equal(notes('usr_b').length, 1);
  assert.equal(notes('usr_b')[0].noText, true);
  assert.equal(notes('usr_b')[0].link, `#/chat/${id}`);
  assert.match(notes('usr_b')[0].text, /^usr_a: Can you cover Friday\?$/);
  call('usr_b', 'chat.read', { id });
  assert.equal(call('usr_b', 'chat.summary').unread, 0);
  assert.ok(notes('usr_b').every((n) => n.read), 'reading the chat reads its notification');
  call('usr_a', 'chat.send', { id, text: 'Thanks!' });
  assert.equal(notes('usr_b').filter((n) => !n.read).length, 1, 'a new alert once the old one was read');

  // Nobody else reads it, managers included; nobody else can post in it.
  for (const who of ['usr_c', 'usr_m', 'usr_adm']) {
    refused(() => call(who, 'chat.get', { id }), 404, 'Chat not found');
    refused(() => call(who, 'chat.send', { id, text: 'hi' }), 404);
    assert.ok(!call(who, 'chat.list').some((c) => c.id === id));
  }
  refused(() => call('usr_a', 'chat.send', { to: 'usr_a', text: 'me' }), 400, 'Pick someone else');
  refused(() => call('usr_a', 'chat.send', { id, text: '   ' }), 400, 'Write a message');
});

test('position chats: whoever holds the position, plus managers (muted by default until they post)', () => {
  const { call, refused, notes, store } = setup();
  const srv = positionId('job_srv');
  assert.deepEqual(call('usr_a', 'chat.list').map((c) => c.id), [srv], 'a server sees the Server chat from the start');
  assert.deepEqual(call('usr_m', 'chat.list').map((c) => c.id), [], 'a manager’s list leaves out empty position chats');
  assert.deepEqual(call('usr_m', 'chat.list', { all: true }).map((c) => c.id).sort(), [positionId('job_bar'), srv].sort());
  refused(() => call('usr_c', 'chat.get', { id: srv }), 404, 'Chat not found');

  call('usr_a', 'chat.send', { id: srv, text: 'Who has the walk-in key?' });
  assert.equal(notes('usr_b').length, 1, 'the other server hears');
  assert.equal(notes('usr_m').length, 0, 'a manager not in the position isn’t alerted');
  const mrow = call('usr_m', 'chat.list').find((c) => c.id === srv);
  assert.equal(mrow.muted, true);
  assert.equal(mrow.unread, 1);
  assert.equal(call('usr_m', 'chat.summary').unread, 0, 'muted chats stay out of the badge');

  call('usr_m', 'chat.send', { id: srv, text: 'In the office' });
  assert.equal(call('usr_m', 'chat.list').find((c) => c.id === srv).muted, false, 'posting turns alerts on for the replies');
  call('usr_a', 'chat.send', { id: srv, text: 'Thanks' });
  assert.equal(notes('usr_m').length, 1);

  // Membership follows the position.
  store.update('users', 'usr_c', { jobCodes: [{ jobCodeId: 'job_bar' }, { jobCodeId: 'job_srv' }] });
  assert.equal(call('usr_c', 'chat.get', { id: srv }).messages.length, 3, 'someone who starts working as a server reads the history');
  store.update('users', 'usr_b', { active: false });
  assert.ok(!call('usr_a', 'chat.get', { id: srv }).members.some((m) => m.id === 'usr_b'), 'inactive people drop out');
});

test('groups: anyone in it adds people; the maker and managers rename and remove; anyone leaves', () => {
  const { call, refused } = setup();
  refused(() => call('usr_a', 'chat.create', { name: '', members: ['usr_b'] }), 400, 'Name the group');
  refused(() => call('usr_a', 'chat.create', { name: 'Solo', members: [] }), 400, 'Add at least one person');
  const g = call('usr_a', 'chat.create', { name: '  Brunch   crew ', members: ['usr_b', 'usr_b', 'usr_nobody'] });
  assert.equal(g.name, 'Brunch crew');
  assert.equal(g.memberCount, 2);
  call('usr_b', 'chat.update', { id: g.id, add: ['usr_c'] });
  assert.equal(call('usr_c', 'chat.get', { id: g.id }).members.length, 3);
  refused(() => call('usr_b', 'chat.update', { id: g.id, name: 'Mine' }), 403);
  refused(() => call('usr_b', 'chat.update', { id: g.id, remove: ['usr_c'] }), 403);
  refused(() => call('usr_m', 'chat.update', { id: g.id, name: 'x' }), 404, 'Chat not found');
  call('usr_a', 'chat.update', { id: g.id, name: 'Sunday brunch', remove: ['usr_c'] });
  refused(() => call('usr_c', 'chat.get', { id: g.id }), 404);
  assert.equal(call('usr_b', 'chat.get', { id: g.id }).chat.name, 'Sunday brunch');
  call('usr_b', 'chat.leave', { id: g.id });
  refused(() => call('usr_b', 'chat.get', { id: g.id }), 404);
  refused(() => call('usr_a', 'chat.leave', { id: positionId('job_srv') }), 400, 'You can leave group chats only');
});

test('deleting: your own anywhere; managers any in groups and position chats, never in direct messages', () => {
  const { call, refused } = setup();
  const srv = positionId('job_srv');
  const m1 = call('usr_a', 'chat.send', { id: srv, text: 'Something rude' }).message;
  refused(() => call('usr_b', 'chat.deleteMessage', { id: m1.id }), 403, 'You can delete your own messages only');
  call('usr_m', 'chat.deleteMessage', { id: m1.id });
  const got = call('usr_b', 'chat.get', { id: srv });
  assert.equal(got.messages[0].deleted, true);
  assert.equal(got.messages[0].text, '', 'the words are gone for everyone');
  assert.equal(got.chat.lastText, '');

  const dm = call('usr_a', 'chat.send', { to: 'usr_b', text: 'Private' }).message;
  refused(() => call('usr_m', 'chat.deleteMessage', { id: dm.id }), 404, 'Message not found');
  const reply = call('usr_b', 'chat.send', { id: dm.chatId, text: 'ok', replyTo: dm.id }).message;
  assert.equal(reply.replyTo, dm.id);
  call('usr_a', 'chat.deleteMessage', { id: dm.id });
  const thread = call('usr_b', 'chat.get', { id: dm.chatId });
  assert.equal(thread.messages[1].reply.text, '', 'a reply to a deleted message doesn’t quote it');
});

test('admins: chat off, and group chats for managers only; the rate limit; Spanish errors', () => {
  const { call, refused, tick } = setup();
  refused(() => call('usr_m', 'chat.saveSettings', { on: false }), 403);
  assert.deepEqual(call('usr_adm', 'chat.saveSettings', { staffGroups: false }), { on: true, staffGroups: false });
  assert.equal(call('usr_a', 'chat.config.get').canGroup, false);
  refused(() => call('usr_a', 'chat.create', { name: 'G', members: ['usr_b'] }), 403, 'Only managers can start group chats here');
  assert.ok(call('usr_m', 'chat.create', { name: 'Managers', members: ['usr_adm'] }).id);
  call('usr_adm', 'chat.saveSettings', { on: false });
  assert.deepEqual(call('usr_a', 'chat.summary'), { on: false, unread: 0, chats: 0 });
  refused(() => call('usr_a', 'chat.list'), 403, 'Chat is turned off for this restaurant');
  assert.equal(translateError('Chat is turned off for this restaurant', 'es'), 'El chat está desactivado en este restaurante');
  call('usr_adm', 'chat.saveSettings', { on: true });

  for (let i = 0; i < 20; i++) call('usr_a', 'chat.send', { to: 'usr_b', text: `m${i}` });
  refused(() => call('usr_a', 'chat.send', { to: 'usr_b', text: 'one more' }), 429);
  tick(61_000);
  assert.ok(call('usr_a', 'chat.send', { to: 'usr_b', text: 'later' }).message);
  // Paging: the newest 50, then earlier ones.
  for (let i = 0; i < 40; i++) { tick(4000); call('usr_b', 'chat.send', { to: 'usr_a', text: `r${i}` }); }
  const page = call('usr_a', 'chat.get', { id: dmId('usr_a', 'usr_b') });
  assert.equal(page.messages.length, 50);
  assert.equal(page.more, true);
  const earlier = call('usr_a', 'chat.get', { id: dmId('usr_a', 'usr_b'), before: page.messages[0].at });
  assert.equal(earlier.messages.length, 11);
  assert.equal(earlier.more, false);
});
