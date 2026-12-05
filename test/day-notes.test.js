// The schedule Sheet's (and the PDF's) automatic day notes (core/programming.js autoNoteLines through dayProgramming):
// rooms double as event space, so a room event never stops REGULAR SERVICE; only a full buyout does. Closed days say
// CLOSED. Invented rooms and events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayProgramming, isRegularService, eventRowParts } from '../core/programming.js';

const roomNames = ['Main Room', 'Cellar Bar', 'Garden Room'];
const settings = { closedDays: [1], hours: { 0: { open: '11:00', close: '23:00' }, 2: { open: '11:00', close: '23:00' }, 3: { open: '11:00', close: '23:00' }, 4: { open: '11:00', close: '23:00' }, 5: { open: '11:00', close: '23:00' }, 6: { open: '11:00', close: '23:00' } } };
const regular = { id: 'p_reg', name: 'Regular service', rooms: ['Main Room'], days: [0, 2, 3, 4, 5, 6], start: '11:00', end: '', dayNote: 'Regular service', pars: [] };
const dj = { id: 'p_dj', name: 'DJ night', rooms: ['Cellar Bar'], days: [6], start: '22:00', end: '', pars: [] };
const SAT = '2026-10-10', TUE = '2026-10-06', MON = '2026-10-05';
const ev = (id, date, room, extra = {}) => ({ id, name: `Party ${id}`, date, start: '10:00', end: '23:30', room, guestCount: 40, status: 'confirmed', ...extra });
const lines = (date, items, events = [], lang = 'en') => dayProgramming({ date, items, events, settings, roomNames, lang, today: '2026-10-01' }).noteLines;

test('a room event keeps REGULAR SERVICE, even an event in the main room for the whole day', () => {
  assert.deepEqual(lines(TUE, [regular], [ev('e1', TUE, 'Garden Room')]), ['REGULAR SERVICE']);
  assert.deepEqual(lines(TUE, [regular], [ev('e2', TUE, 'Main Room')]), ['REGULAR SERVICE'], 'the venue still opens around it');
  assert.deepEqual(lines(SAT, [regular, dj], [ev('e3', SAT, 'Garden Room')]), ['REGULAR SERVICE', 'CELLAR BAR: DJ NIGHT 10PM']);
});

test('a full buyout drops REGULAR SERVICE and the room programming it replaces', () => {
  assert.deepEqual(lines(SAT, [regular, dj], [ev('e4', SAT, 'Full Buyout')]), []);
  assert.deepEqual(lines(SAT, [regular, dj], [ev('e5', SAT, 'Garden Room', { fullBuyout: true })]), [], 'event.fullBuyout');
  // Even an afternoon buyout: the row shows the buyout only.
  assert.deepEqual(lines(SAT, [regular, dj], [ev('e6', SAT, 'Full Buyout', { start: '12:00', end: '18:00' })]), []);
  assert.deepEqual(lines(SAT, [], [ev('e7', SAT, 'whole venue')]), [], 'no programming set up: nothing either');
});

test('closed days say CLOSED; no programming set up still says REGULAR SERVICE on open days; Spanish', () => {
  assert.deepEqual(lines(MON, [regular]), ['CLOSED']);
  assert.deepEqual(lines(MON, []), ['CLOSED']);
  assert.deepEqual(lines(MON, [regular], [ev('e8', MON, 'Garden Room')]), [], 'a closed day with an event shows the event (as before)');
  assert.deepEqual(lines(TUE, []), ['REGULAR SERVICE']);
  assert.deepEqual(lines(TUE, [], [], 'es'), ['SERVICIO REGULAR']);
  assert.deepEqual(lines(SAT, [dj]), ['REGULAR SERVICE', 'CELLAR BAR: DJ NIGHT 10PM'], 'other programming but no regular-service item');
  assert.deepEqual(lines(MON, [], [], 'es'), ['CERRADO']);
});

test('a regular service cancelled for a day says nothing; the item is found by its flag, name or note', () => {
  const cancelled = { ...regular, exceptions: { [TUE]: { cancel: true } } };
  assert.deepEqual(lines(TUE, [cancelled]), []);
  assert.equal(isRegularService({ name: 'Brunch', regular: true }), true);
  assert.equal(isRegularService({ name: 'Servicio regular' }), true);
  assert.equal(isRegularService({ name: 'Dinner', dayNote: 'Regular service' }), true);
  assert.equal(isRegularService({ name: 'DJ night' }), false);
});

test('the events row: REGULAR SERVICE first, room programming next, then the events with their guest count apart', () => {
  const dinner = { id: 'p_din', name: 'Chef dinner', rooms: ['Garden Room'], days: [2], start: '09:00', end: '10:00', pars: [] };
  const evs = [ev('e9', TUE, 'Cellar Bar', { name: 'Rivera & Park reception' }), ev('e10', TUE, '', { name: 'Book club', guestCount: 0 })];
  // Regular service starts later than the 9 AM dinner, and is still first.
  const day = dayProgramming({ date: TUE, items: [dinner, regular], events: evs, settings, roomNames, today: '2026-10-01' });
  const parts = eventRowParts({ events: evs, day });
  assert.deepEqual(parts.map((x) => [x.kind, x.text, x.ppl || '']), [
    ['regular', 'REGULAR SERVICE', ''], ['item', 'GARDEN ROOM: CHEF DINNER 9AM', ''],
    ['event', 'Rivera & Park reception · Cellar Bar', '40 PPL'], ['event', 'Book club', '']]);
  // A full buyout: only the buyout.
  const buy = [ev('e11', SAT, 'Full Buyout', { name: 'Rivera & Park wedding' })];
  const sat = dayProgramming({ date: SAT, items: [regular, dj], events: buy, settings, roomNames, today: '2026-10-01' });
  assert.deepEqual(eventRowParts({ events: buy, day: sat }).map((x) => [x.kind, x.text, x.ppl]), [['event', 'Rivera & Park wedding · Full Buyout', '40 PPL']]);
  // Closed: CLOSED. A manager's note replaces the automatic lines and follows the events. An old answer with autoNote only.
  assert.deepEqual(eventRowParts({ day: dayProgramming({ date: MON, items: [regular], settings, roomNames }) }).map((x) => x.text), ['CLOSED']);
  assert.deepEqual(eventRowParts({ events: evs.slice(1), day, note: 'Staff meeting 3pm' }).map((x) => x.kind), ['event', 'note']);
  assert.deepEqual(eventRowParts({ day: { autoNote: 'A\nB' } }).map((x) => x.text), ['A', 'B']);
  assert.deepEqual(eventRowParts({ events: [{ ...evs[0], status: 'cancelled' }] }), []);
});
