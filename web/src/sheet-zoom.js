// The schedule Sheet's zoom (pages/ScheduleSheet.jsx): the levels, the steps the − / + buttons and Ctrl/Cmd + / −
// take, ctrl-wheel and pinch, "Fit", the table's size at a level, and each person's level kept in localStorage.
// Pure functions (no React, no DOM) so they can be tested.

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
/** The − / + steps, like a browser's. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/** Any value → a level between 50% and 200%, to the hundredth. Not a number → 100%. */
export function clampZoom(z) {
  const n = Number(z);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n)) * 100) / 100;
}

/** The next step up (113% → 125%), at most 200%. */
export const zoomIn = (z) => ZOOM_STEPS.find((s) => s > clampZoom(z) + 0.001) ?? ZOOM_MAX;
/** The next step down (113% → 110%), at least 50%. */
export const zoomOut = (z) => [...ZOOM_STEPS].reverse().find((s) => s < clampZoom(z) - 0.001) ?? ZOOM_MIN;

/** "125%" */
export const zoomLabel = (z) => `${Math.round(clampZoom(z) * 100)}%`;

/** Ctrl/Cmd + = / + → 'in', − → 'out', 0 → 'reset', anything else → null (the browser keeps its own zoom). */
export function zoomShortcut(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key, c = e.code;
  if (k === '+' || k === '=' || c === 'NumpadAdd') return 'in';
  if (k === '-' || k === '_' || c === 'NumpadSubtract') return 'out';
  if (k === '0' || c === 'Numpad0' || c === 'Digit0') return 'reset';
  return null;
}

/**
 * Ctrl + wheel (a mouse) or a trackpad pinch (the browser sends it as a ctrl-wheel with small steps).
 * A mouse notch (big deltas, or lines/pages) moves one step; a trackpad zooms smoothly.
 */
export function wheelZoom(z, deltaY, deltaMode = 0) {
  if (!deltaY) return clampZoom(z);
  if (deltaMode !== 0 || Math.abs(deltaY) >= 50) return deltaY < 0 ? zoomIn(z) : zoomOut(z);
  return clampZoom(clampZoom(z) * Math.exp(-deltaY * 0.01));
}

/** Two fingers: the level at the start times how far apart they are now. */
export const pinchZoom = (start, startDist, dist) => (startDist > 0 && dist > 0 ? clampZoom(start * (dist / startDist)) : clampZoom(start));

/** "Fit": the largest level (to the percent) at which the week's natural width fits the space there is. */
export const fitZoom = (available, natural) => (available > 0 && natural > 0 ? clampZoom(Math.floor((available / natural) * 100) / 100) : 1);

/**
 * The table's size at a level. natural: its width at 100% (the space there is, or its minimum width when wider).
 * Zooming in makes it wider (scrolls sideways); zooming out shrinks it but never narrower than the space there is.
 * The width is in the table's own pixels, which CSS zoom then multiplies. 100% → null (the stylesheet's own size).
 */
export function sheetTableStyle(z, available, minWidth) {
  const zz = clampZoom(z);
  if (zz === 1 || !(available > 0)) return null;
  const natural = Math.max(available, minWidth || 0);
  const shown = zz >= 1 ? natural * zz : Math.max(available, natural * zz);
  return { zoom: zz, width: `${Math.round(shown / zz)}px` };
}

/** Keep the point at offset (from the scroller's edge) still while the level changes. */
export const anchorScroll = (scroll, offset, from, to) => Math.max(0, (scroll + offset) * (to / from) - offset);

/** Each person's level on this device. */
export const zoomKey = (userId) => `sb_sheet_zoom:${userId || 'anon'}`;

export function readZoom(userId, storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(zoomKey(userId));
    return v == null ? 1 : clampZoom(parseFloat(v));
  } catch { return 1; } // private mode, blocked storage
}

export function writeZoom(userId, z, storage = globalThis.localStorage) {
  try {
    const zz = clampZoom(z);
    if (zz === 1) storage?.removeItem(zoomKey(userId));
    else storage?.setItem(zoomKey(userId), String(zz));
  } catch { /* kept for this page only */ }
}
