// Projected Covers on the schedule Sheet and in the PDF: the restaurant's own covers (forecast.sheetCovers.list), event
// guests never added; managers type them in (forecast.override with coversOnly), read back, then clear them.
// Invented restaurant and people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../core/store.js';
import { createService, DEFAULT_SETTINGS } from '../core/service.js';
import { addDays } from '../core/time.js';
import { isViewRead } from '../core/view-as.js';
import { translateError } from '../core/errors.js';

const WS = '2026-10-05'; // a Monday
function fixture() {
  const store = new MemoryStore();
  store.insert('settings', { ...DEFAULT_SETTINGS, restaurantName: 'Test Bistro', closedDays: [] });
  const mgr = store.insert('users', { id: 'u_mgr', name: 'Mara Lead', role: 'manager', active: true, availability: {}, jobCodes: [] });
  const emp = store.insert('users', { id: 'u_emp', name: 'Eli Floor', role: 'employee', active: true, availability: {}, jobCodes: [] });
  // Eight weeks of history: 100 covers and $5,000 on every day (a $50 average check).
  for (let w = 1; w <= 8; w++) for (let i = 0; i < 7; i++) store.insert('sales', { id: `s_${w}_${i}`, date: addDays(WS, i - 7 * w), covers: 100, sales: 5000 });
  // An event on Wednesday: 40 guests on top of the restaurant's covers.
  store.insert('events', { id: 'evt_1', name: 'Book club', date: addDays(WS, 2), start: '18:00', guestCount: 40, status: 'confirmed', staffing: [] });
  const svc = createService(store, { now: () => new Date(2026, 9, 1, 12) });
  return { store, svc, mgr, emp };
}
const day = (r, date) => r.days.find((d) => d.date === date);

test('the sheet\'s Projected Covers are the restaurant\'s own: event guests are not added (they\'re in the events row)', () => {
  const { svc, mgr, emp } = fixture();
  const wed = addDays(WS, 2);
  const sum = svc.call(mgr, 'forecast.summary', { weekStart: WS });
  assert.equal(day(sum, wed).totalCovers, day(sum, wed).covers + 40, 'the forecast\'s total still has the event guests');
  const mine = svc.call(mgr, 'forecast.sheetCovers.list', { weekStart: WS });
  assert.equal(day(mine, wed).covers, day(sum, wed).covers);
  assert.equal(day(mine, wed).eventGuests, 40);
  const staff = svc.call(emp, 'forecast.sheetCovers.list', { weekStart: WS });
  assert.deepEqual(day(staff, wed), { date: wed, covers: day(sum, wed).covers, closed: false }, 'staff: covers only, no edit details');
  assert.equal(isViewRead('forecast.sheetCovers.list'), true);
  assert.throws(() => svc.call(emp, 'forecast.sheetCovers.list', {}), (e) => e.status === 400);
  assert.throws(() => svc.call(null, 'forecast.sheetCovers.list', { weekStart: WS }), (e) => e.status === 401);
});

test('Projected Covers round trip: typed in the sheet, read back with sales at the average check, cleared to the forecast', () => {
  const { svc, mgr, emp, store } = fixture();
  const tue = addDays(WS, 1), wed = addDays(WS, 2);
  const before = svc.call(mgr, 'forecast.summary', { weekStart: WS });
  const auto = day(before, tue).totalCovers;
  assert.ok(auto > 0);
  let ov = svc.call(mgr, 'forecast.sheetCovers.list', { weekStart: WS });
  assert.deepEqual(day(ov, tue), { date: tue, covers: auto, closed: false, eventGuests: 0, override: false, forecastCovers: auto });

  // Typed 250 on Tuesday.
  svc.call(mgr, 'forecast.override', { date: tue, covers: 250, coversOnly: true });
  assert.deepEqual(store.get('forecastOverrides', tue), { id: tue, date: tue, covers: 250, sales: null, source: 'sheet' });
  const after = svc.call(mgr, 'forecast.summary', { weekStart: WS });
  assert.equal(day(after, tue).totalCovers, 250);
  assert.equal(day(after, tue).sales, 250 * 50, 'sales follow at the usual average check');
  assert.equal(after.totals.covers, before.totals.covers - auto + 250, 'the week line above the sheet follows');
  assert.equal(day(svc.call(emp, 'forecast.covers', { weekStart: WS }), tue).totalCovers, 250, 'staff see the new number (read only)');
  ov = svc.call(mgr, 'forecast.sheetCovers.list', { weekStart: WS });
  assert.deepEqual(day(ov, tue), { date: tue, covers: 250, closed: false, eventGuests: 0, override: true, forecastCovers: auto }, 'marked edited, with the forecast it replaced');

  // Wednesday has 40 event guests: what's typed is the restaurant's covers, the guests stay apart.
  svc.call(mgr, 'forecast.override', { date: wed, covers: 300, coversOnly: true });
  assert.equal(day(svc.call(mgr, 'forecast.sheetCovers.list', { weekStart: WS }), wed).covers, 300);
  assert.equal(day(svc.call(mgr, 'forecast.summary', { weekStart: WS }), wed).totalCovers, 340);

  // Cleared: back to the forecast.
  svc.call(mgr, 'forecast.override', { date: tue, clear: true });
  assert.equal(day(svc.call(mgr, 'forecast.summary', { weekStart: WS }), tue).totalCovers, auto);
  assert.equal(day(svc.call(mgr, 'forecast.sheetCovers.list', { weekStart: WS }), tue).override, false);
});

test('Projected Covers: managers only, a real day and a number; the old call works as before', () => {
  const { svc, mgr, emp, store } = fixture();
  const tue = addDays(WS, 1);
  assert.throws(() => svc.call(emp, 'forecast.override', { date: tue, covers: 10, coversOnly: true }), (e) => e.status === 403);

  assert.throws(() => svc.call(mgr, 'forecast.override', { date: 'tuesday', covers: 10, coversOnly: true }), (e) => e.status === 400 && e.message === 'Pick a day');
  for (const covers of [-1, 'lots', undefined]) {
    assert.throws(() => svc.call(mgr, 'forecast.override', { date: tue, covers, coversOnly: true }), (e) => e.status === 400 && e.message === 'Enter a number of covers', String(covers));
  }
  assert.equal(translateError('Enter a number of covers', 'es'), 'Escribe un número de cubiertos');
  // The Forecast page's call (covers and sales) is unchanged.
  svc.call(mgr, 'forecast.override', { date: tue, covers: 90, sales: 4000 });
  assert.deepEqual(store.get('forecastOverrides', tue), { id: tue, date: tue, covers: 90, sales: 4000 });
  assert.equal(day(svc.call(mgr, 'forecast.summary', { weekStart: WS }), tue).sales, 4000);
});
