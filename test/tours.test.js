// Training mode and the guided tours (web/src/tours.js): every step has words in both languages, every
// page tour is for a real page, Getting started skips pages a person doesn't have, and training practices
// as a sample person whose role matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOURS, stepsFor, tourFor, trainingPersona } from '../web/src/tours.js';
import en from '../web/src/i18n/en.js';
import es from '../web/src/i18n/es.js';
import { MemoryStore } from '../core/store.js';
import { seedDemo } from '../core/seed.js';

const at = (o, path) => path.split('.').reduce((v, k) => v?.[k], o);

test('every tour step has a title and a body in English and Spanish', () => {
  for (const [id, tour] of Object.entries(TOURS)) {
    assert.ok(tour.steps.length >= 2, `${id}: a tour has more than one step`);
    for (const s of tour.steps) {
      for (const cat of [en, es]) {
        for (const part of ['title', 'body']) assert.equal(typeof at(cat, `tours.${id}.${s.id}.${part}`), 'string', `tours.${id}.${s.id}.${part}`);
      }
      assert.ok(Array.isArray(s.at), `${id}.${s.id}: selectors`);
    }
    // and no words for steps that no longer exist
    assert.deepEqual(Object.keys(en.tours[id]).sort(), tour.steps.map((s) => s.id).sort(), `${id}: words match the steps`);
  }
  assert.deepEqual(Object.keys(en.tours).sort(), Object.keys(TOURS).sort());
});

test('page tours are for pages in the menu, and only they get Learn this feature', () => {
  const main = fs.readFileSync(new URL('../web/src/main.jsx', import.meta.url), 'utf8');
  for (const key of Object.keys(TOURS)) {
    if (key === 'start') { assert.equal(tourFor('start'), null); continue; }
    assert.ok(main.includes(`key: '${key}'`), `${key} is a page`);
    assert.equal(tourFor(key), key);
    assert.equal(TOURS[key].route, key);
  }
  assert.equal(tourFor('settings'), null);
  assert.equal(tourFor('constructor'), null);
});

test('Getting started skips the pages a person does not have', () => {
  const all = stepsFor('start').map((s) => s.id);
  assert.ok(all.includes('schedule') && all.includes('timeoff'));
  const noSchedule = stepsFor('start', (k) => k !== 'schedule').map((s) => s.id);
  assert.ok(!noSchedule.includes('schedule'));
  assert.equal(noSchedule.length, all.length - 1);
  assert.deepEqual(stepsFor('nope'), []);
  // A page's own tour never skips its steps
  assert.equal(stepsFor('schedule', () => false).length, TOURS.schedule.steps.length);
});

test('training practices as a sample person with the same role', () => {
  const store = new MemoryStore();
  const ids = seedDemo(store, { now: new Date(2026, 8, 27, 12) });
  for (const role of ['admin', 'manager', 'supervisor', 'events', 'employee']) {
    const name = trainingPersona(role);
    const u = store.get('users', ids.userId[name]);
    assert.ok(u, `${role}: ${name} is in the sample data`);
    assert.equal(u.role, role, `${role}: practices as ${name}`);
  }
  assert.equal(trainingPersona('super_admin'), 'Owner'); // added by web/src/api.js for the demo
  assert.equal(trainingPersona('bar_lead'), 'Styves'); // a custom role: staff
});

test('training mode keeps every request to the server inside the browser', async () => {
  const src = fs.readFileSync(new URL('../web/src/api.js', import.meta.url), 'utf8');
  assert.match(src, /IS_DEMO = __DEMO__ \|\| IS_TRAINING/);
  assert.match(src, /if \(IS_TRAINING\) guardServer\(/);
  // The guard answers /api/ and /oauth/ itself and lets everything else through.
  const seen = [];
  const g = globalThis;
  const saved = { window: g.window, location: g.location };
  g.location = new URL('https://app.example.test/#/schedule');
  g.window = { fetch: async (u) => { seen.push(String(u)); return new Response('ok'); } };
  try {
    const { guardServer } = await import('../web/src/training.js');
    guardServer(() => 'Not available in training mode. Nothing you do here is saved.');
    const blocked = await g.window.fetch('/api/rpc/shifts.create', { method: 'POST' });
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /training mode/);
    assert.equal((await g.window.fetch('https://app.example.test/oauth/authorize')).status, 403);
    assert.equal(await (await g.window.fetch('https://fonts.example.test/a.css')).text(), 'ok');
    assert.deepEqual(seen, ['https://fonts.example.test/a.css']);
  } finally {
    g.window = saved.window; g.location = saved.location;
  }
});
