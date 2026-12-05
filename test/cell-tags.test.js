// Tags when typing a shift into a sheet cell: the tags shifts already carry count as known (core/cell-entry.js
// knownTags, the shifts.tags.list RPC), an unknown trailing word becomes a new tag instead of an error, and the
// "what can I type?" list beside the cell (core/cell-help.js). Invented rooms and people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCellEntry, knownTags } from '../core/cell-entry.js';
import { helpItems, lastWord, filterHelp, insertHelp, autoShowHelp, readHelpPref, writeHelpPref, helpKey, placeHelp } from '../core/cell-help.js';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { isViewRead } from '../core/view-as.js';

const rooms = [{ room: 'Cellar Bar', code: 'CB' }, { room: 'Garden Room', code: 'GR' }, { room: 'Main Hall', code: 'MH' }];
const settingsTags = ['LIB', 'OPEN', 'BACK HOST'];
const shift = (start, end = null, extra = {}) => ({ kind: 'shift', start, end, room: null, tag: null, overnight: false, ...extra });

test('knownTags: settings first, then tags in use; case-insensitive, deduped, first spelling kept, blanks dropped', () => {
  assert.deepEqual(knownTags(['LIB', 'Open'], ['open', 'TRAIN', 'lib', 'Train', '  Back   Host '], [null, '', 7, 'TRAIN', '*', '**']), ['LIB', 'Open', 'TRAIN', 'Back Host']);
  assert.deepEqual(knownTags(), []);
  assert.deepEqual(knownTags(undefined, 'not a list', ['A']), ['A']);
  assert.deepEqual(knownTags(['Café'], ['CAFE']), ['Café'], 'accents folded like typing');
});

test('a tag shifts already carry ("3:30PM TRAIN" from an imported schedule) is read as that tag, in its stored spelling', () => {
  const tags = knownTags(settingsTags, ['TRAIN', 'Event']);
  const p = (text) => parseCellEntry(text, { rooms, tags });
  assert.deepEqual(p('3:30p TRAIN'), shift('15:30', null, { tag: 'TRAIN' }));
  assert.deepEqual(p('3:30PM train'), shift('15:30', null, { tag: 'TRAIN' }));
  assert.deepEqual(p('10-5 event'), shift('10:00', '17:00', { tag: 'Event' }));
  assert.deepEqual(p('4p CB TRAIN'), shift('16:00', null, { room: 'Cellar Bar', tag: 'TRAIN' }));
  assert.deepEqual(p('4p TRAIN CB'), shift('16:00', null, { room: 'Cellar Bar', tag: 'TRAIN' }));
  // Before: settings.tags only, so the same text was an error.
  assert.deepEqual(parseCellEntry('3:30p TRAIN', { rooms, tags: settingsTags }), shift('15:30', null, { tag: 'TRAIN', newTag: true }));
});

test('a room code wins over a tag with the same letters, wherever the tag list came from', () => {
  const tags = knownTags(settingsTags, ['CB', 'cb', 'GARDEN ROOM']);
  assert.deepEqual(parseCellEntry('4p CB', { rooms, tags }), shift('16:00', null, { room: 'Cellar Bar' }));
  assert.deepEqual(parseCellEntry('4p garden room', { rooms, tags }), shift('16:00', null, { room: 'Garden Room' }));
  assert.deepEqual(parseCellEntry('4p CB LIB', { rooms, tags }), shift('16:00', null, { room: 'Cellar Bar', tag: 'LIB' }));
  // Without that room, CB is the tag (its stored spelling).
  assert.deepEqual(parseCellEntry('4p cb', { rooms: rooms.filter((r) => r.code !== 'CB'), tags }), shift('16:00', null, { tag: 'CB' }));
});

test('an unknown trailing word is a new tag (spelled as typed); only broken times and odd words stay errors', () => {
  const p = (text) => parseCellEntry(text, { rooms, tags: settingsTags });
  assert.deepEqual(p('3:30p TRAIN'), shift('15:30', null, { tag: 'TRAIN', newTag: true }));
  assert.deepEqual(p('4-cl Shadow'), shift('16:00', null, { tag: 'Shadow', newTag: true }));
  assert.deepEqual(p('10a-5p new hire'), shift('10:00', '17:00', { tag: 'new hire', newTag: true }));
  assert.deepEqual(p('4 pm TRAIN'), shift('16:00', null, { tag: 'TRAIN', newTag: true }));
  assert.deepEqual(p('4p MH TRAIN'), shift('16:00', null, { room: 'Main Hall', tag: 'TRAIN', newTag: true }));
  assert.deepEqual(p('4p TRAIN MH'), shift('16:00', null, { room: 'Main Hall', tag: 'TRAIN', newTag: true }));
  assert.deepEqual(p('6p-2a TRAIN'), shift('18:00', '02:00', { overnight: true, tag: 'TRAIN', newTag: true }));
  // Still errors.
  assert.deepEqual(p('TRAIN'), { kind: 'error', code: 'word', word: 'TRAIN' }, 'no time');
  assert.deepEqual(p('25 TRAIN'), { kind: 'error', code: 'time' }, 'a broken time');
  assert.deepEqual(p('4p T2'), { kind: 'error', code: 'time' }, 'digits in the word: a broken time');
  assert.deepEqual(p('4p-4p TRAIN'), { kind: 'error', code: 'same' });
  assert.equal(p('4p TRAIN LIB').kind, 'error', 'two tags');
  assert.equal(p('4p off').kind, 'error', 'off is never a tag');
  assert.equal(p('4 to TRAIN').kind, 'error', 'a dangling "to" is not a time');
  assert.equal(p('4p a b c d').kind, 'error', 'four words is not a tag');
  // Known ones aren't new.
  assert.equal(p('4p LIB').newTag, undefined);
  assert.equal(p('4 close').tag, null, 'CLOSE is until close');
});

test('shifts.tags.list: managers get the tags used in recent and upcoming shifts, most used first, most used spelling', () => {
  const store = new MemoryStore();
  store.insert('users', { id: 'u_mgr', name: 'Morgan Test', role: 'manager', active: true, jobCodes: [] });
  store.insert('users', { id: 'u_emp', name: 'Jamie Test', role: 'employee', active: true, jobCodes: [] });
  store.insert('jobCodes', { id: 'j_srv', name: 'Server', department: 'Floor' });
  const add = (date, tag) => store.insert('shifts', { date, start: '16:00', end: null, jobCodeId: 'j_srv', userId: 'u_emp', tag, published: true });
  add('2026-09-20', 'TRAIN'); add('2026-09-30', 'Train'); add('2026-10-05', 'TRAIN'); add('2026-10-06', ' EVENT ');
  add('2026-10-07', ''); add('2026-10-08', 'lib'); add('2026-10-09', '*');
  add('2026-03-01', 'OLD'); add('2027-06-01', 'FAR'); // outside 13 weeks either way
  const svc = createService(store, { now: () => new Date(2026, 8, 27, 12) });
  const r = svc.call(store.get('users', 'u_mgr'), 'shifts.tags.list', {});
  assert.deepEqual(r, { tags: ['TRAIN', 'EVENT', 'lib'] });
  assert.throws(() => svc.call(store.get('users', 'u_emp'), 'shifts.tags.list', {}), (e) => e.status === 403);
  assert.equal(isViewRead('shifts.tags.list'), true, 'a read (View as allows it)');
  // Merged for typing: settings spelling wins.
  assert.deepEqual(knownTags(['LIB', 'OPEN'], r.tags), ['LIB', 'OPEN', 'TRAIN', 'EVENT']);
});

test('the list beside the cell: rooms with codes then tags (a tag spelled like a code left out), filtered by the word typed', () => {
  const items = helpItems({ rooms: [...rooms, { room: 'No Code', code: '' }], tags: ['LIB', 'cb', 'Cocktail', 'TRAIN', 'lib'] });
  assert.deepEqual(items.map((i) => `${i.kind}:${i.value}`), ['room:CB', 'room:GR', 'room:MH', 'tag:LIB', 'tag:Cocktail', 'tag:TRAIN']);
  assert.equal(items[0].label, 'Cellar Bar');
  assert.equal(lastWord('4p C'), 'C');
  assert.equal(lastWord('4p '), '');
  assert.equal(lastWord('4p'), '', 'the time itself is no filter');
  assert.equal(lastWord('4p CB 10'), '');
  assert.equal(lastWord(''), '');
  const c = filterHelp(items, 'c');
  assert.deepEqual(c.items.map((i) => i.value), ['CB', 'Cocktail']);
  assert.equal(c.match, true);
  assert.deepEqual(filterHelp(items, 'gard').items.map((i) => i.value), ['GR'], 'a room name matches too');
  assert.deepEqual(filterHelp(items, 'hall').items.map((i) => i.value), ['MH'], 'any word of the name');
  assert.deepEqual(filterHelp(items, 'zz'), { items: [], match: false });
  assert.deepEqual(filterHelp(items, ''), { items, match: false });
});

test('picking an item replaces the word typed or follows the time, and leaves a space to keep typing', () => {
  assert.equal(insertHelp('4p C', 'CB'), '4p CB ');
  assert.equal(insertHelp('4p', 'CB'), '4p CB ');
  assert.equal(insertHelp('4p ', 'CB'), '4p CB ');
  assert.equal(insertHelp('4p   ', 'CB'), '4p CB ');
  assert.equal(insertHelp('4p CB tr', 'TRAIN'), '4p CB TRAIN ');
  assert.equal(insertHelp('', 'CB'), 'CB ');
  assert.equal(parseCellEntry(insertHelp('4p C', 'CB').trim(), { rooms }).room, 'Cellar Bar');
});

test('the list opens by itself after a time and a space', () => {
  assert.equal(autoShowHelp('4p '), true);
  assert.equal(autoShowHelp('10-5 '), true);
  assert.equal(autoShowHelp('4p'), false);
  assert.equal(autoShowHelp('off '), false);
  assert.equal(autoShowHelp('banana '), false);
  assert.equal(autoShowHelp(' '), false);
});

test('the "?" choice is kept per person, and missing or blocked storage is fine', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  assert.equal(readHelpPref('u1', storage), null);
  writeHelpPref('u1', 'on', storage);
  assert.equal(readHelpPref('u1', storage), 'on');
  assert.equal(readHelpPref('u2', storage), null, 'per person');
  writeHelpPref('u1', 'off', storage);
  assert.equal(mem.get(helpKey('u1')), 'off');
  writeHelpPref('u1', null, storage);
  assert.equal(readHelpPref('u1', storage), null);
  mem.set(helpKey('u3'), 'weird');
  assert.equal(readHelpPref('u3', storage), null);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.equal(readHelpPref('u1', blocked), null);
  assert.doesNotThrow(() => writeHelpPref('u1', 'on', blocked));
  assert.equal(readHelpPref('u1', undefined), null);
});

test('placing the list: right of the cell, else left; moved up near the bottom; a strip on narrow windows', () => {
  const view = { width: 1280, height: 800 };
  const size = { width: 240, height: 300 };
  const cell = (left, top, w = 100, h = 22) => ({ left, top, right: left + w, bottom: top + h });
  let r = placeHelp(cell(300, 200), size, view);
  assert.deepEqual([r.mode, r.left, r.top], ['side', 406, 200]);
  r = placeHelp(cell(1100, 200), size, view);
  assert.deepEqual([r.mode, r.left], ['side', 1100 - 6 - 240], 'flips left near the right edge');
  r = placeHelp(cell(1100, 760), size, view);
  assert.equal(r.top, 800 - 8 - 300, 'moved up near the bottom-right');
  assert.ok(r.top + 300 <= 800 - 8 && r.left >= 8 && r.left + 240 <= 1280 - 8, 'inside the window');
  r = placeHelp(cell(10, 10), { width: 240, height: 2000 }, view);
  assert.equal(r.maxHeight, 320, 'a long list scrolls, near the cell');
  r = placeHelp(cell(10, 10), { width: 240, height: 2000 }, { width: 1280, height: 200 });
  assert.equal(r.maxHeight, 200 - 16, 'never taller than the window');
  r = placeHelp(cell(100, 200), size, { width: 360, height: 640 });
  assert.equal(r.mode, 'strip');
  assert.deepEqual([r.left, r.width], [16, 360 - 32], '16px gutter');
  assert.ok(r.top >= 222, 'under the cell and its hint');
  r = placeHelp(cell(100, 590), size, { width: 360, height: 640 });
  assert.ok(r.top + Math.min(300, r.maxHeight) <= 590, 'above the cell when there is no room under it');
});
