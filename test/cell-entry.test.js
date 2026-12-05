// Typing a shift into a sheet cell (core/cell-entry.js), room short codes (core/room-codes.js), and shifts in
// other rooms on a person's main row (core/layout.js mirrorShifts): display only, counted once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCellEntry, readTime, cellText, typedTime, cleanNoteStyle, NOTE_COLORS } from '../core/cell-entry.js';
import { suggestCode, roomCodes, roomCode, cleanCode } from '../core/room-codes.js';
import { buildSections, mirrorShifts, cleanLayout } from '../core/layout.js';
import { MemoryStore } from '../core/store.js';
import { createService } from '../core/service.js';
import { translateError } from '../core/errors.js';

const rooms = [{ room: 'Restaurant', code: 'REST' }, { room: 'Rabbit Hole', code: 'RH' }, { room: 'Moon Rabbit', code: 'MR' }, { room: 'Full Buyout', code: 'FB' }];
const tags = ['LIB', 'RH', 'BC', 'BACK HOST', 'CLOSE', 'OPEN'];
const p = (text) => parseCellEntry(text, { rooms, tags });
const shift = (start, end = null, extra = {}) => ({ kind: 'shift', start, end, room: null, tag: null, overnight: false, ...extra });

test('start times: 4, 4p, 4pm, 4 pm, 4P.M., 16, 4:30p, 430p, 16:30, 1630', () => {
  for (const s of ['4', '4p', '4pm', '4 pm', '4 p', '4P.M.', '4 p.m.', '16', '16h', '4PM']) assert.deepEqual(p(s), shift('16:00'), s);
  for (const s of ['4:30p', '430p', '4:30 pm', '16:30', '1630', '4:30']) assert.deepEqual(p(s), shift('16:30'), s);
  assert.deepEqual(p('10a'), shift('10:00'));
  assert.deepEqual(p('10 am'), shift('10:00'));
  assert.deepEqual(p('12a'), shift('00:00'));
  assert.deepEqual(p('12p'), shift('12:00'));
  assert.deepEqual(p('0'), shift('00:00'));
  assert.deepEqual(p('  9  '), shift('09:00'));
});

test('bare hours: 1–6 are PM, 7–11 are AM, 12 is noon, 13–23 are 24-hour', () => {
  for (let h = 1; h <= 6; h++) assert.equal(p(String(h)).start, `${String(h + 12).padStart(2, '0')}:00`, `${h}`);
  for (let h = 7; h <= 11; h++) assert.equal(p(String(h)).start, `${String(h).padStart(2, '0')}:00`, `${h}`);
  assert.equal(p('12').start, '12:00');
  assert.equal(p('13').start, '13:00');
  assert.equal(p('23').start, '23:00');
  assert.equal(p('7p').start, '19:00', 'am/pm wins over the rule');
  assert.equal(p('3a').start, '03:00');
});

test('ranges: 10-5, 10a-5p, 10-530p, 10 to 5, 10 a 5, 10 hasta 5, dashes of every kind', () => {
  for (const s of ['10-5', '10a-5p', '10am-5pm', '10 - 5', '10 to 5', '10 a 5', '10 hasta 5', '10–5', '10—5', '10a 5p', '10:00-17:00', '10-17']) assert.deepEqual(p(s), shift('10:00', '17:00'), s);
  assert.deepEqual(p('10-530p'), shift('10:00', '17:30'));
  assert.deepEqual(p('11:30a-3'), shift('11:30', '15:00'));
  assert.deepEqual(p('4-10'), shift('16:00', '22:00'), 'a bare end is the first one after the start');
  assert.deepEqual(p('8-4'), shift('08:00', '16:00'));
  assert.deepEqual(p('1-9p'), shift('13:00', '21:00'));
  assert.deepEqual(p('12-8'), shift('12:00', '20:00'));
});

test('an end earlier than the start crosses midnight', () => {
  assert.deepEqual(p('6-2'), shift('18:00', '02:00', { overnight: true }));
  assert.deepEqual(p('5p-1a'), shift('17:00', '01:00', { overnight: true }));
  assert.deepEqual(p('9p-12a'), shift('21:00', '00:00', { overnight: true }));
  assert.deepEqual(p('22-3'), shift('22:00', '03:00', { overnight: true }));
  assert.deepEqual(p('4p-4a'), shift('16:00', '04:00', { overnight: true }));
});

test('until close: 4-cl, 4 cl, 4cl, 4-close, 4 closing, 4 al cierre, 4 hasta el cierre, 4-cierre', () => {
  for (const s of ['4-cl', '4 cl', '4cl', '4-close', '4 close', '4pm-close', '4 closing', '4 al cierre', '4 hasta el cierre', '4-cierre', '4p cl.', '4 CL']) {
    assert.deepEqual(p(s), shift('16:00'), s);
  }
  assert.deepEqual(p('4:30p-cl'), shift('16:30'));
});

test('a trailing room code or name puts the shift in that room; a room code wins over a tag with the same letters', () => {
  assert.deepEqual(p('4p RH'), shift('16:00', null, { room: 'Rabbit Hole' }));
  assert.deepEqual(p('4p rh'), shift('16:00', null, { room: 'Rabbit Hole' }));
  assert.deepEqual(p('10-5 MR'), shift('10:00', '17:00', { room: 'Moon Rabbit' }));
  assert.deepEqual(p('4-cl RH'), shift('16:00', null, { room: 'Rabbit Hole' }));
  assert.deepEqual(p('4 Rabbit Hole'), shift('16:00', null, { room: 'Rabbit Hole' }));
  assert.deepEqual(p('4 moon rabbit'), shift('16:00', null, { room: 'Moon Rabbit' }));
  assert.deepEqual(p('5 restaurant'), shift('17:00', null, { room: 'Restaurant' }));
  assert.deepEqual(p('4p RH LIB'), shift('16:00', null, { room: 'Rabbit Hole', tag: 'LIB' }));
  assert.deepEqual(p('4p LIB RH'), shift('16:00', null, { room: 'Rabbit Hole', tag: 'LIB' }));
  // Without a Rabbit Hole room, RH is the tag.
  assert.deepEqual(parseCellEntry('4p RH', { rooms: rooms.filter((r) => r.code !== 'RH'), tags }), shift('16:00', null, { tag: 'RH' }));
});

test('a trailing tag from settings.tags (any case, several words); CLOSE is until close, never the tag', () => {
  assert.deepEqual(p('4p LIB'), shift('16:00', null, { tag: 'LIB' }));
  assert.deepEqual(p('4p bc'), shift('16:00', null, { tag: 'BC' }));
  assert.deepEqual(p('5 back host'), shift('17:00', null, { tag: 'BACK HOST' }));
  assert.deepEqual(p('4 close'), shift('16:00'));
  assert.deepEqual(p('4-close BC'), shift('16:00', null, { tag: 'BC' }));
  assert.deepEqual(p('10-5 open'), shift('10:00', '17:00', { tag: 'OPEN' }));
});

test('day off: off, x, day off, libre, día libre, descanso (any case)', () => {
  for (const s of ['off', 'OFF', 'x', 'X', 'day off', 'Day  Off', 'dayoff', 'libre', 'LIBRE', 'día libre', 'dia libre', 'descanso']) assert.deepEqual(p(s), { kind: 'off' }, s);
});

test('empty clears', () => {
  assert.deepEqual(p(''), { kind: 'clear' });
  assert.deepEqual(p('   '), { kind: 'clear' });
  assert.deepEqual(p(null), { kind: 'clear' });
});

test('what can’t be read says so: a word with no time, a bad time, the same start and end', () => {
  assert.deepEqual(p('4p XYZ'), shift('16:00', null, { tag: 'XYZ', newTag: true }), 'an unknown trailing word is a new tag (test/cell-tags.test.js)');
  assert.deepEqual(p('banana'), { kind: 'error', code: 'word', word: 'BANANA' });
  assert.deepEqual(p('25'), { kind: 'error', code: 'time' });
  assert.deepEqual(p('4:75'), { kind: 'error', code: 'time' });
  assert.deepEqual(p('13p'), { kind: 'error', code: 'time' });
  assert.deepEqual(p('4-5-6'), { kind: 'error', code: 'time' });
  assert.deepEqual(p('4p-4p'), { kind: 'error', code: 'same' });
  assert.deepEqual(p('16-16'), { kind: 'error', code: 'same' });
  assert.deepEqual(p('4-4'), shift('16:00', '04:00', { overnight: true }), 'a bare end is never the start itself');
  assert.deepEqual(p('RH'), { kind: 'error', code: 'word', word: 'RH' }, 'a room alone is not a time');
  assert.equal(readTime('99999'), null);
});

test('cellText: what an edited cell starts with reads back as the same shift', () => {
  assert.equal(typedTime('16:00'), '4p');
  assert.equal(typedTime('10:30'), '10:30a');
  assert.equal(typedTime('00:00'), '12a');
  const cases = [
    [{ start: '16:00', end: null, tag: '' }, {}, '4p'],
    [{ start: '10:00', end: '17:00', tag: 'BC' }, {}, '10a-5p BC'],
    [{ start: '16:00', end: null, tag: 'LIB' }, { code: 'RH', otherRoom: true }, '4p RH LIB'],
    [{ start: '18:00', end: '02:00', tag: '' }, {}, '6p-2a'],
  ];
  for (const [s, o, text] of cases) {
    assert.equal(cellText(s, o), text);
    const r = p(text);
    assert.equal(r.start, s.start);
    assert.equal(r.end, s.end);
    assert.equal(r.tag, s.tag || null);
    if (o.otherRoom) assert.equal(r.room, 'Rabbit Hole');
  }
  assert.equal(cellText(null), '');
});

test('note style: palette colors and bold only, null when default', () => {
  assert.equal(NOTE_COLORS.length, 8);
  assert.deepEqual(cleanNoteStyle({ color: '#D40000', bold: true }), { color: '#d40000', bold: true });
  assert.deepEqual(cleanNoteStyle({ color: '#123456', bold: true }), { bold: true });
  assert.equal(cleanNoteStyle({ color: '', bold: false }), null);
  assert.equal(cleanNoteStyle('red'), null);
});

test('room codes: initials, four letters for one word, saved ones win, unique, cleaned', () => {
  assert.equal(suggestCode('Rabbit Hole'), 'RH');
  assert.equal(suggestCode('Moon Rabbit'), 'MR');
  assert.equal(suggestCode('Restaurant'), 'REST');
  assert.equal(suggestCode('Patio'), 'PATI');
  assert.equal(suggestCode('Salón Principal'), 'SP');
  assert.equal(cleanCode(' r-h! '), 'RH');
  assert.equal(cleanCode('ABCDEFGH'), 'ABCDEF');
  const names = ['Restaurant', 'Rabbit Hole', 'Moon Rabbit', 'Rooftop Hall'];
  assert.deepEqual(roomCodes(names, {}), { Restaurant: 'REST', 'Rabbit Hole': 'RH', 'Moon Rabbit': 'MR', 'Rooftop Hall': 'RH2' });
  assert.deepEqual(roomCodes(names, { roomCodes: { 'rooftop hall': 'RH' } }), { Restaurant: 'REST', 'Rabbit Hole': 'RH2', 'Moon Rabbit': 'MR', 'Rooftop Hall': 'RH' });
  assert.equal(roomCode('Moon Rabbit', names, { roomCodes: { 'Moon Rabbit': 'moon' } }), 'MOON');
  assert.equal(roomCode('', names, {}), '');
});

test('room codes in the layout: cleaned, unique, saved in settings.roomCodes, kept on rename, Spanish error', () => {
  const fail = (s, m) => { const e = new Error(m); e.status = s; throw e; };
  const c = cleanLayout([{ room: 'Rabbit Hole', code: 'rh', positions: [] }, { room: 'Moon Rabbit', positions: [] }], { jobExists: () => true, fail });
  assert.deepEqual(c.codes, { 'Rabbit Hole': 'RH' });
  assert.throws(() => cleanLayout([{ room: 'A Room', code: 'X', positions: [] }, { room: 'B Room', code: 'x', positions: [] }], { jobExists: () => true, fail }),
    (e) => e.status === 400 && translateError(e.message, 'es') === 'Dos salones no pueden tener el mismo código corto (X)');

  const store = new MemoryStore();
  store.insert('users', { id: 'u_admin', name: 'Pat Admin', role: 'super_admin', active: true, jobCodes: [] });
  store.insert('jobCodes', { id: 'j_bar', name: 'Bartender', department: 'Bar' });
  const svc = createService(store, { now: () => new Date(2026, 8, 27, 12) });
  const admin = store.get('users', 'u_admin');
  const lay = svc.call(admin, 'layout.save', { rooms: [{ room: 'Rabbit Hole', positions: [{ jobCodeId: 'j_bar' }] }, { room: 'Moon Rabbit', positions: [{ jobCodeId: 'j_bar' }] }] });
  assert.equal(lay.rooms[0].code, undefined, 'no code saved: layout.get answers as before');
  const saved = svc.call(admin, 'layout.save', { rooms: [{ room: 'Rabbit Hole', code: 'RH', positions: [{ jobCodeId: 'j_bar' }] }, { room: 'Moon Rabbit', code: 'MR', positions: [{ jobCodeId: 'j_bar' }] }] });
  assert.deepEqual(saved.rooms.map((r) => r.code), ['RH', 'MR']);
  assert.deepEqual(svc.settings().roomCodes, { 'Rabbit Hole': 'RH', 'Moon Rabbit': 'MR' });
  svc.call(admin, 'layout.renameRoom', { from: 'Moon Rabbit', to: 'Moon Room' });
  assert.deepEqual(svc.settings().roomCodes, { 'Rabbit Hole': 'RH', 'Moon Room': 'MR' });
  svc.call(admin, 'layout.save', { rooms: [{ room: 'Rabbit Hole', code: '', positions: [{ jobCodeId: 'j_bar' }] }, { room: 'Moon Room', positions: [{ jobCodeId: 'j_bar' }] }] });
  assert.deepEqual(svc.settings().roomCodes, { 'Moon Room': 'MR' }, "'' clears a code; a room that sends none keeps its own");
  // The setting for shifts in other rooms, and the note style on a shift.
  svc.call(admin, 'settings.update', { crossRoomRows: false });
  assert.equal(svc.settings().crossRoomRows, false);
  const r = svc.call(admin, 'shifts.save', { date: '2026-10-01', start: '16:00', jobCodeId: 'j_bar', area: 'Rabbit Hole', notes: 'Wine tasting', noteStyle: { color: '#d40000', bold: true } });
  assert.deepEqual(r.shift.noteStyle, { color: '#d40000', bold: true });
  const plain = svc.call(admin, 'shifts.save', { date: '2026-10-01', start: '17:00', jobCodeId: 'j_bar', area: 'Rabbit Hole' });
  assert.equal('noteStyle' in plain.shift, false, 'no noteStyle unless sent');
  const moved = svc.call(admin, 'shifts.move', { id: r.shift.id, noteStyle: null });
  assert.equal(moved.shift.noteStyle, null);
});

/** A small restaurant: a Moon Rabbit bartender, a bartender who works both rooms, and a Rabbit Hole bartender. */
function crossRoom() {
  const jobs = { j_bar: { id: 'j_bar', name: 'Bartender', department: 'Bar' }, j_srv: { id: 'j_srv', name: 'Server', department: 'Restaurant' } };
  const layout = { rooms: [
    { room: 'Restaurant', positions: [{ jobCodeId: 'j_srv' }] },
    { room: 'Rabbit Hole', positions: [{ jobCodeId: 'j_bar' }] },
    { room: 'Moon Rabbit', positions: [{ jobCodeId: 'j_bar' }] },
  ] };
  const settings = { areas: ['Restaurant', 'Rabbit Hole', 'Moon Rabbit'] };
  const employees = [
    { id: 'u_moon', name: 'Rory Vale', active: true, jobCodes: [{ jobCodeId: 'j_bar', areas: ['Moon Rabbit'], primaryRoom: 'Moon Rabbit' }] },
    { id: 'u_both', name: 'Sam Quill', active: true, jobCodes: [{ jobCodeId: 'j_bar', areas: ['Moon Rabbit', 'Rabbit Hole'], primaryRoom: 'Moon Rabbit' }, { jobCodeId: 'j_srv', areas: ['Restaurant'] }] },
    { id: 'u_hole', name: 'Kit Arden', active: true, jobCodes: [{ jobCodeId: 'j_bar', areas: ['Rabbit Hole'] }] },
  ];
  const shifts = [
    { id: 's1', userId: 'u_moon', date: '2026-10-01', start: '16:00', end: null, jobCodeId: 'j_bar', area: 'Rabbit Hole' }, // a Moon Rabbit bartender in Rabbit Hole
    { id: 's2', userId: 'u_moon', date: '2026-10-02', start: '16:00', end: null, jobCodeId: 'j_bar', area: 'Moon Rabbit' },
    { id: 's3', userId: 'u_both', date: '2026-10-01', start: '17:00', end: '23:00', jobCodeId: 'j_bar', area: 'Rabbit Hole' },
    { id: 's4', userId: 'u_hole', date: '2026-10-01', start: '18:00', end: null, jobCodeId: 'j_bar', area: 'Rabbit Hole' },
  ];
  return { jobs, layout, settings, employees, shifts };
}

test('cross-room rows: a shift in another room also shows on the person’s rows where they hold a position, display only', () => {
  const d = crossRoom();
  const { sections } = buildSections({ layout: d.layout, jobs: d.jobs, employees: d.employees, shifts: d.shifts, settings: d.settings });
  const sec = (room) => sections.find((x) => x.room === room);
  const m = mirrorShifts({ sections, settings: d.settings });
  // The Moon Rabbit bartender's Rabbit Hole shift: on their Moon Rabbit row, and still in Rabbit Hole's section.
  assert.deepEqual(m.get(`${sec('Moon Rabbit').key}|u_moon`).map((x) => [x.shift.id, x.room]), [['s1', 'Rabbit Hole']]);
  assert.ok(sec('Rabbit Hole').rows.find((r) => r.user.id === 'u_moon').shifts.some((s) => s.id === 's1'));
  // Listed in Rabbit Hole only because of that shift: their Moon Rabbit shift doesn't show there.
  assert.equal(m.get(`${sec('Rabbit Hole').key}|u_moon`), undefined);
  // Several rooms: the Rabbit Hole shift shows on each of their other rows (Moon Rabbit bar, Restaurant server), not on Rabbit Hole's.
  assert.deepEqual(m.get(`${sec('Moon Rabbit').key}|u_both`).map((x) => x.shift.id), ['s3']);
  assert.deepEqual(m.get(`${sec('Restaurant').key}|u_both`).map((x) => x.shift.id), ['s3']);
  assert.equal(m.get(`${sec('Rabbit Hole').key}|u_both`), undefined);
  // Someone who works only one room gets nothing.
  assert.equal([...m.keys()].some((k) => k.endsWith('|u_hole')), false);
  // Counted once: the sections hold every shift exactly once; mirrors are extra references to the same shifts, no copies.
  const counted = sections.flatMap((x) => [...x.rows.flatMap((r) => r.shifts), ...x.open]);
  assert.equal(counted.length, d.shifts.length);
  assert.equal(new Set(counted.map((s) => s.id)).size, d.shifts.length);
  const mirrored = [...m.values()].flat().map((x) => x.shift);
  assert.ok(mirrored.every((s) => d.shifts.includes(s)), 'the same shift objects (editing either edits the one shift)');
  const hours = (list) => list.reduce((t, s) => t + (s.end ? 6 : 0), 0);
  assert.equal(hours(counted), hours(d.shifts), 'hours count each shift once');
  // A room filter on the sheet still finds shifts in the other rooms (pool).
  const onlyMoon = sections.filter((x) => x.room === 'Moon Rabbit');
  assert.equal(mirrorShifts({ sections: onlyMoon, pool: sections, settings: d.settings }).get(`${sec('Moon Rabbit').key}|u_moon`).length, 1);
  // Off in Settings: nothing mirrored.
  assert.equal(mirrorShifts({ sections, settings: { ...d.settings, crossRoomRows: false } }).size, 0);
});

test('cross-room rows: manager-on-duty shifts (a manager position, e.g. a Leadership block) are not copied onto other rows', () => {
  const jobs = { j_bar: { id: 'j_bar', name: 'Bartender', department: 'Bar' }, j_mgr: { id: 'j_mgr', name: 'Manager', department: 'Leadership', defaultRole: 'manager' } };
  const layout = { rooms: [{ room: 'Leadership', positions: [{ jobCodeId: 'j_mgr' }] }, { room: 'Restaurant', positions: [{ jobCodeId: 'j_bar' }] }, { room: 'Rabbit Hole', positions: [{ jobCodeId: 'j_bar' }] }] };
  const settings = { areas: ['Leadership', 'Restaurant', 'Rabbit Hole'] };
  const employees = [{ id: 'u_lead', name: 'Robin Hale', active: true, jobCodes: [{ jobCodeId: 'j_bar', areas: ['Restaurant', 'Rabbit Hole'], primaryRoom: 'Restaurant' }, { jobCodeId: 'j_mgr', areas: ['Leadership'] }] }];
  const shifts = [
    { id: 'm1', userId: 'u_lead', date: '2026-10-01', start: '10:00', end: '17:00', jobCodeId: 'j_mgr', area: 'Leadership' },
    { id: 'b1', userId: 'u_lead', date: '2026-10-02', start: '16:00', end: null, jobCodeId: 'j_bar', area: 'Rabbit Hole' },
  ];
  const { sections } = buildSections({ layout, jobs, employees, shifts, settings });
  const rest = sections.find((x) => x.room === 'Restaurant');
  const m = mirrorShifts({ sections, settings });
  assert.deepEqual((m.get(`${rest.key}|u_lead`) || []).map((x) => x.shift.id), ['b1'], 'the Rabbit Hole bar shift shows, the manager shift does not');
});
