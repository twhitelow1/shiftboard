// A programming sheet or a lineup read from a file (Ask ShiftBoard's file import → programming.fileImport.*,
// core/calendar-import.js): weekly items become programming in their rooms, dated nights become events, a night with
// no time takes the hours of that room's programming that weekday (not an après set), what's already there is skipped,
// and only people who edit programming may use it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';

function setup() {
  const store = new MemoryStore();
  const now = () => new Date('2026-11-20T18:00:00Z');
  store.insert('settings', { id: 'settings', restaurantName: 'Test Bistro', rooms: ['Dining Room', 'Lounge', 'Cellar Bar'] });
  store.insert('users', { id: 'usr_m', name: 'Manager Person', role: 'manager', email: 'm@test.local', active: true, availability: {}, jobCodes: [] });
  store.insert('users', { id: 'usr_e', name: 'Staff Person', role: 'employee', email: 'e@test.local', active: true, availability: {}, jobCodes: [] });
  const svc = createService(store, { now });
  const call = (id, method, args = {}) => svc.call(store.get('users', id), method, args);
  return { store, call };
}

const SHEET = [
  { title: 'Regular service', days: [0, 1, 2, 3, 4, 5, 6], start: '17:00', end: '', room: 'Dining Room' },
  { title: 'Jazz Live Music', days: [4], start: '19:00', end: '21:00', room: 'Lounge' },
  { title: 'DJ Night', days: [5, 6], start: '21:00', end: '02:00', room: 'Cellar Bar' },
];
const LINEUP = [
  { title: 'DJ Example', date: '2026-12-04', room: 'Cellar Bar' },
  { title: 'Band Sample (Après)', date: '2026-12-05', room: 'Cellar Bar' },
  { title: 'Band Sample', date: '2026-12-05', room: 'Cellar Bar' },
];

test('a weekly sheet becomes programming in its rooms; a dated lineup becomes events with that room’s hours', () => {
  const { store, call } = setup();
  const p = call('usr_m', 'programming.fileImport.get', { events: SHEET });
  assert.equal(p.recurring.length, 3);
  const dj = p.recurring.find((r) => r.name === 'DJ Night');
  assert.deepEqual(dj.days, [5, 6]);
  assert.equal(dj.room, 'Cellar Bar');
  assert.equal(store.list('programming').length, 0, 'previewing saves nothing');

  call('usr_m', 'programming.fileImport.apply', { events: SHEET });
  const items = store.list('programming');
  assert.deepEqual(items.map((x) => x.name).sort(), ['DJ Night', 'Jazz Live Music', 'Regular service']);
  assert.deepEqual(items.find((x) => x.name === 'Jazz Live Music').rooms, ['Lounge']);

  const again = call('usr_m', 'programming.fileImport.get', { events: SHEET });
  assert.equal(again.recurring.filter((r) => r.include).length, 0, 'what is already there is skipped');

  const l = call('usr_m', 'programming.fileImport.get', { events: LINEUP });
  assert.equal(l.oneOffs.length, 3, 'two rows of one act on one date stay two');
  const night = l.oneOffs.find((o) => o.name === 'DJ Example');
  assert.equal(night.start, '21:00', 'a Friday night in the bar takes DJ Night’s hours');
  assert.equal(night.end, '02:00');
  assert.equal(l.oneOffs.find((o) => o.name === 'Band Sample (Après)').start, '', 'an après set keeps no guessed time');
  call('usr_m', 'programming.fileImport.apply', { events: LINEUP });
  const evs = store.list('events');
  assert.equal(evs.length, 3);
  assert.ok(evs.every((e) => e.room === 'Cellar Bar' && e.status === 'confirmed'));
});

test('only people who edit programming; nothing readable is refused', () => {
  const { call } = setup();
  assert.throws(() => call('usr_e', 'programming.fileImport.get', { events: SHEET }), (e) => e.status === 403);
  assert.throws(() => call('usr_m', 'programming.fileImport.apply', { events: [{ title: '' }] }), (e) => e.status === 400);
});
