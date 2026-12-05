// The schedule Sheet's zoom (web/src/sheet-zoom.js): levels, steps, shortcuts, wheel/pinch, Fit, the table's size,
// and each person's level in localStorage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZOOM_MIN, ZOOM_MAX, ZOOM_STEPS, clampZoom, zoomIn, zoomOut, zoomLabel, zoomShortcut, wheelZoom, pinchZoom,
  fitZoom, sheetTableStyle, anchorScroll, zoomKey, readZoom, writeZoom,
} from '../web/src/sheet-zoom.js';

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };

test('levels stay between 50% and 200%, to the hundredth', () => {
  assert.equal(ZOOM_MIN, 0.5);
  assert.equal(ZOOM_MAX, 2);
  assert.equal(clampZoom(0.1), 0.5);
  assert.equal(clampZoom(9), 2);
  assert.equal(clampZoom(1.234), 1.23);
  for (const bad of [NaN, 'x', null, undefined, 0, -1, Infinity]) assert.equal(clampZoom(bad), 1);
  assert.equal(clampZoom('1.5'), 1.5);
});

test('− and + walk the steps, stopping at the ends', () => {
  assert.deepEqual(ZOOM_STEPS, [...ZOOM_STEPS].sort((a, b) => a - b));
  assert.ok(ZOOM_STEPS.includes(1));
  assert.equal(zoomIn(1), 1.1);
  assert.equal(zoomOut(1), 0.9);
  assert.equal(zoomIn(1.13), 1.25); // from a pinched level to the next step
  assert.equal(zoomOut(1.13), 1.1);
  assert.equal(zoomIn(2), 2);
  assert.equal(zoomOut(0.5), 0.5);
  let z = 0.5; const up = [z];
  while (z < 2) { z = zoomIn(z); up.push(z); }
  assert.deepEqual(up, ZOOM_STEPS);
  assert.equal(zoomLabel(1.25), '125%');
  assert.equal(zoomLabel(0.67), '67%');
});

test('Ctrl/Cmd + − 0 are the shortcuts; anything else is left to the browser', () => {
  assert.equal(zoomShortcut({ ctrlKey: true, key: '=' }), 'in');
  assert.equal(zoomShortcut({ metaKey: true, key: '+' }), 'in');
  assert.equal(zoomShortcut({ ctrlKey: true, key: 'x', code: 'NumpadAdd' }), 'in');
  assert.equal(zoomShortcut({ ctrlKey: true, key: '-' }), 'out');
  assert.equal(zoomShortcut({ metaKey: true, key: '_' }), 'out');
  assert.equal(zoomShortcut({ ctrlKey: true, key: '0' }), 'reset');
  assert.equal(zoomShortcut({ key: '=' }), null); // typing in a cell
  assert.equal(zoomShortcut({ ctrlKey: true, altKey: true, key: '=' }), null);
  assert.equal(zoomShortcut({ ctrlKey: true, key: 'c' }), null); // copy stays copy
  assert.equal(zoomShortcut(null), null);
});

test('a mouse wheel notch moves a step; a trackpad pinch zooms smoothly', () => {
  assert.equal(wheelZoom(1, -100), 1.1);
  assert.equal(wheelZoom(1, 100), 0.9);
  assert.equal(wheelZoom(1, -3, 1), 1.1); // lines
  const a = wheelZoom(1, -10);
  assert.ok(a > 1 && a < 1.15, String(a));
  assert.ok(wheelZoom(1, 10) < 1);
  assert.equal(wheelZoom(2, -10), 2);
  assert.equal(wheelZoom(1.3, 0), 1.3);
  assert.equal(pinchZoom(1, 100, 150), 1.5);
  assert.equal(pinchZoom(1, 100, 10), 0.5);
  assert.equal(pinchZoom(1.2, 0, 50), 1.2);
});

test('Fit: the week across the space there is', () => {
  assert.equal(fitZoom(1200, 1200), 1);
  assert.equal(fitZoom(540, 720), 0.75);
  assert.equal(fitZoom(326, 720), 0.5); // a 360px phone: as small as it goes
  assert.equal(fitZoom(0, 720), 1);
});

test('the table: wider when zoomed in, never narrower than the space when zoomed out, print size untouched at 100%', () => {
  assert.equal(sheetTableStyle(1, 1200, 860), null);
  assert.equal(sheetTableStyle(1.5, 0, 860), null); // not measured yet
  assert.deepEqual(sheetTableStyle(1.5, 1200, 860), { zoom: 1.5, width: '1200px' }); // shows 1800px wide
  assert.deepEqual(sheetTableStyle(0.5, 1200, 860), { zoom: 0.5, width: '2400px' }); // still fills 1200px
  assert.deepEqual(sheetTableStyle(1.5, 326, 720), { zoom: 1.5, width: '720px' }); // phone: 1080px wide
  assert.deepEqual(sheetTableStyle(0.5, 326, 720), { zoom: 0.5, width: '720px' }); // phone: 360px wide
});

test('the point under the pointer stays put', () => {
  assert.equal(anchorScroll(0, 100, 1, 2), 100);
  assert.equal(anchorScroll(200, 100, 2, 1), 50);
  assert.equal(anchorScroll(0, 100, 2, 1), 0); // never negative
});

test('each person keeps their own level; storage errors fall back to 100%', () => {
  const s = memory();
  assert.equal(readZoom('u1', s), 1);
  writeZoom('u1', 1.5, s);
  writeZoom('u2', 0.75, s);
  assert.equal(readZoom('u1', s), 1.5);
  assert.equal(readZoom('u2', s), 0.75);
  assert.equal(s.m.get(zoomKey('u1')), '1.5');
  writeZoom('u1', 1, s); // 100% leaves nothing behind
  assert.equal(s.m.has(zoomKey('u1')), false);
  s.setItem(zoomKey('u3'), 'garbage');
  assert.equal(readZoom('u3', s), 1);
  s.setItem(zoomKey('u3'), '7');
  assert.equal(readZoom('u3', s), 2);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(readZoom('u1', broken), 1);
  assert.doesNotThrow(() => writeZoom('u1', 1.5, broken));
  assert.notEqual(zoomKey('a'), zoomKey('b'));
});
