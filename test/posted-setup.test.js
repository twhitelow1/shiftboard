import test from 'node:test';
import assert from 'node:assert/strict';
import { postedSetupList } from '../server/notify-email.js';
import { signInHint } from '../core/email-templates.js';

const storeOf = (users) => ({ get: (col, id) => users.find((u) => u.id === id) });
const note = (userId) => ({ userId, kind: 'schedulePosted', args: { en: ['Dec 14', 'Dec 20'], es: ['14 dic', '20 dic'] } });
const NOW = new Date('2026-12-13T12:00:00Z');

test('who gets the setup email when a week is posted', () => {
  const users = [
    { id: 'new', name: 'Rae Moss', email: 'rae@testbistro.co' },
    { id: 'in', name: 'Kai Lund', email: 'kai@testbistro.co', lastLoginAt: '2026-12-01T00:00:00Z' },
    { id: 'gone', name: 'Pat Old', email: 'pat@testbistro.co', active: false },
    { id: 'noMail', name: 'Lee Grant', email: '' },
    { id: 'justInvited', name: 'Ana Ruiz', email: 'ana@testbistro.co', invitedAt: '2026-12-13T05:00:00Z' },
    { id: 'oldInvite', name: 'Bo Hart', email: 'bo@testbistro.co', invitedAt: '2026-12-01T05:00:00Z', language: 'es' },
  ];
  const notes = users.map((u) => note(u.id)).concat([{ userId: 'new', kind: 'newShift' }, note('new')]);
  const list = postedSetupList({ notes, store: storeOf(users), now: NOW });
  assert.deepEqual(list.map((x) => x.user.id), ['new', 'oldInvite']);
  assert.equal(list[0].week, 'Dec 14 – Dec 20');
  assert.equal(list[1].week, '14 dic al 20 dic');
  assert.deepEqual(postedSetupList({ notes, store: storeOf(users), now: NOW, settings: { publishInvites: false } }), [], 'the restaurant turned it off');
});

test('the email button carries the address for the sign-in screen', () => {
  assert.equal(signInHint('https://a.test/#/my', 'kai+1@example.com'), 'https://a.test/#/my?e=kai%2B1%40example.com');
  assert.equal(signInHint('https://a.test/#/tips?w=1', 'k@e.co'), 'https://a.test/#/tips?w=1&e=k%40e.co');
  assert.equal(signInHint('https://a.test/#/my', ''), 'https://a.test/#/my');
});
