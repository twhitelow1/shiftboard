// Remove from team (employees.remove): sign-in gone for good (email, phone, password, devices cleared, signed out
// everywhere), hidden via employees.removed.list, history kept; not yourself, only a higher role, never the last
// Super Admin; audited; Spanish errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { translateError } from '../core/errors.js';

function setup() {
  const store = new MemoryStore();
  const now = () => new Date('2026-12-01T18:00:00Z');
  store.insert('settings', { id: 'settings', restaurantName: 'Test Bistro' });
  store.insert('jobCodes', { id: 'job_srv', name: 'Server', order: 1 });
  const person = (id, role) => store.insert('users', { id, name: `${id} Person`, role, email: `${id}@test.local`, phone: '555-0100', passwordHash: 'x', sessionVersion: 2, active: true, availability: {}, jobCodes: [{ jobCodeId: 'job_srv' }] });
  person('usr_e', 'employee'); person('usr_e2', 'employee'); person('usr_m', 'manager'); person('usr_m2', 'manager'); person('usr_sa', 'super_admin');
  store.insert('shifts', { id: 'sh1', userId: 'usr_e', date: '2026-11-20', start: '17:00', jobCodeId: 'job_srv', published: true });
  store.insert('deviceTokens', { id: 'dt1', userId: 'usr_e', token: 't' });
  store.insert('pushSubscriptions', { id: 'ps1', userId: 'usr_e', endpoint: 'e' });
  store.insert('deviceTokens', { id: 'dt2', userId: 'usr_e2', token: 't2' });
  const svc = createService(store, { now });
  const call = (id, method, args = {}) => svc.call(store.get('users', id), method, args);
  const refused = (fn, status) => assert.throws(fn, (e) => e.status === status);
  return { store, call, refused };
}

test('a manager removes an employee: sign-in cleared, devices gone, history kept, audited, hidden', () => {
  const { store, call } = setup();
  assert.deepEqual(call('usr_m', 'employees.remove', { userId: 'usr_e' }), { ok: true, id: 'usr_e' });
  const u = store.get('users', 'usr_e');
  assert.equal(u.active, false); assert.equal(u.removed, true);
  assert.equal(u.email, ''); assert.equal(u.phone, ''); assert.equal(u.passwordHash, null);
  assert.equal(u.sessionVersion, 3);
  assert.equal(u.name, 'usr_e Person');
  assert.equal(store.list('deviceTokens', (d) => d.userId === 'usr_e').length, 0);
  assert.equal(store.list('pushSubscriptions', (d) => d.userId === 'usr_e').length, 0);
  assert.equal(store.list('deviceTokens').length, 1, 'other people keep their devices');
  assert.equal(store.get('shifts', 'sh1').userId, 'usr_e', 'past shifts stay');
  assert.equal(store.list('auditLog', (a) => a.action === 'employees.removed' && a.targetId === 'usr_e').length, 1);
  assert.deepEqual(call('usr_m', 'employees.removed.list'), ['usr_e']);
});

test('limits: not yourself, not a peer or higher, employees cannot, the last Super Admin stays', () => {
  const { call, refused } = setup();
  refused(() => call('usr_m', 'employees.remove', { userId: 'usr_m' }), 400);
  refused(() => call('usr_m', 'employees.remove', { userId: 'usr_m2' }), 403);
  refused(() => call('usr_e', 'employees.remove', { userId: 'usr_e2' }), 403);
  refused(() => call('usr_e', 'employees.removed.list'), 403);
  refused(() => call('usr_m', 'employees.remove', { userId: 'nobody' }), 404);
  refused(() => call('usr_sa', 'employees.remove', { userId: 'usr_sa' }), 400);
});

test('Spanish errors for remove', () => {
  assert.equal(translateError('You can’t remove yourself.', 'es'), 'No puedes quitarte a ti mismo del equipo.');
  assert.match(translateError('Only a higher role can remove a Manager', 'es'), /^Solo alguien con un rol más alto puede quitar del equipo/);
});
