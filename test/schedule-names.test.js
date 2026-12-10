import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleNames, nameOn } from '../core/names.js';

const names = (list) => Object.fromEntries(scheduleNames(list));

test('schedule shows first names only when they are unique', () => {
  assert.deepEqual(names([{ id: 'a', name: 'Sam Lee' }, { id: 'b', name: 'Dana Fox' }, { id: 'c', name: 'Kai' }]), { a: 'Sam', b: 'Dana', c: 'Kai' });
});

test('a shared first name gets the last initial, more letters if those match too', () => {
  assert.deepEqual(names([{ id: 'a', name: 'Alex Rivera' }, { id: 'b', name: 'Alex Torres' }, { id: 'c', name: 'Chris Park' }, { id: 'd', name: 'Chris Pena' }]),
    { a: 'Alex R.', b: 'Alex T.', c: 'Chris Pa.', d: 'Chris Pe.' });
});

test('the name set for the schedule wins; one that is just the full name counts as none', () => {
  assert.deepEqual(names([{ id: 'a', name: 'Jo Smith', sheetName: 'MOE' }, { id: 'b', name: 'Lee Grant', sheetName: 'Lee Grant' }]), { a: 'MOE', b: 'Lee' });
});

test('inactive people do not force an initial', () => {
  assert.deepEqual(names([{ id: 'a', name: 'Pat Old', active: false }, { id: 'b', name: 'Pat New' }]), { a: 'Pat', b: 'Pat' });
});

test('nameOn falls back to the full name', () => {
  assert.equal(nameOn(new Map(), { id: 'x', name: 'Rae Moss' }), 'Rae Moss');
});
