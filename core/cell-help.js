// The "what can I type?" list beside a sheet cell while it's typed in (web/src/pages/SheetEdit.jsx): the room short
// codes ("CB · Cellar Bar") and the tags core/cell-entry.js reads, filtered by the word being typed, and what picking
// one does to the text. Pure functions (no React, no DOM) so they can be tested.
import { parseCellEntry } from './cell-entry.js';

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const looksTime = (w) => /\d/.test(w);

/**
 * Everything that can follow a time: rooms with a code first (in the layout's order), then tags. A tag spelled like a
 * room's code is left out (the code wins when typed, core/cell-entry.js).
 *   rooms  [{ room, code }]   tags  [string] (core/cell-entry.js knownTags)
 * → [{ kind: 'room' | 'tag', value, label }]
 */
export function helpItems({ rooms = [], tags = [] } = {}) {
  const items = [];
  const codes = new Set();
  for (const r of rooms) {
    if (!r?.code || codes.has(fold(r.code))) continue;
    codes.add(fold(r.code));
    items.push({ kind: 'room', value: r.code, label: r.room });
  }
  const seen = new Set();
  for (const tg of tags) {
    const k = fold(tg).trim();
    if (!k || codes.has(k) || seen.has(k)) continue;
    seen.add(k);
    items.push({ kind: 'tag', value: tg, label: '' });
  }
  return items;
}

/** The word being typed: the text after the last space ('' right after a space, or when it's the time itself). */
export function lastWord(text) {
  const s = String(text ?? '');
  if (/\s$/.test(s)) return '';
  const toks = s.trim().split(/\s+/);
  if (toks.length < 2) return '';
  const w = toks[toks.length - 1];
  return looksTime(w) ? '' : w;
}

/**
 * The items for the word being typed: the ones whose code, tag or room name starts with it (any case, accents
 * ignored). No word: all of them. → { items, match } (match: there's a word and something starts with it).
 */
export function filterHelp(items, word) {
  const w = fold(word).trim();
  if (!w) return { items, match: false };
  const starts = (v) => fold(v).startsWith(w) || fold(v).split(/\s+/).some((p) => p.startsWith(w));
  const hit = items.filter((it) => starts(it.value) || (it.label && starts(it.label)));
  return { items: hit, match: hit.length > 0 };
}

/**
 * The text after picking an item: it replaces the word being typed ("4p C" + CB → "4p CB "), or follows the text
 * ("4p" + CB → "4p CB "). Always ends with a space, so typing carries on.
 */
export function insertHelp(text, value) {
  const s = String(text ?? '');
  const w = lastWord(s);
  const base = w ? s.slice(0, s.length - w.length) : s.replace(/\s*$/, s.trim() ? ' ' : '');
  return `${base}${value} `;
}

/** Open the list by itself: a time was typed and then a space ("4p ", "10-5 "). */
export function autoShowHelp(text, opts = {}) {
  const s = String(text ?? '');
  if (!/\S\s+$/.test(s)) return false;
  const p = parseCellEntry(s.trim(), opts);
  return p.kind === 'shift';
}

/** The person's choice from the "?" button, kept in localStorage: 'on' (always open), 'off' (only when asked), or null. */
export const helpKey = (userId) => `sb.cellHelp.${userId || 'anon'}`;
export function readHelpPref(userId, storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(helpKey(userId));
    return v === 'on' || v === 'off' ? v : null;
  } catch { return null; } // private mode, blocked storage
}
export function writeHelpPref(userId, v, storage = globalThis.localStorage) {
  try {
    if (v === 'on' || v === 'off') storage?.setItem(helpKey(userId), v);
    else storage?.removeItem(helpKey(userId));
  } catch { /* nothing to keep it in */ }
}

/**
 * Where the list goes (viewport pixels, position: fixed), next to the cell's box. To the right of the cell, else to
 * its left; top-aligned with the cell, moved up to stay on screen, at most `tallest` high (then it scrolls). Narrow windows (or no room on either side): a strip
 * under the cell, the window's width less a 16px gutter, above it when there's no room below.
 *   cell {left, top, right, bottom}   size {width, height} of the list   view {width, height}
 * → { mode: 'side' | 'strip', left, top, width?, maxHeight }
 */
export function placeHelp(cell, size, view, { gap = 6, margin = 8, narrow = 600, under: hintRoom = 26, tallest = 320 } = {}) {
  const w = size.width, h = size.height;
  const fitsRight = cell.right + gap + w <= view.width - margin;
  const fitsLeft = cell.left - gap - w >= margin;
  if (view.width >= narrow && (fitsRight || fitsLeft)) {
    const left = fitsRight ? cell.right + gap : cell.left - gap - w;
    const maxHeight = Math.max(80, Math.min(tallest, view.height - 2 * margin)); // scrolls past that, stays near the cell
    let top = cell.top;
    if (top + Math.min(h, maxHeight) > view.height - margin) top = Math.max(margin, view.height - margin - Math.min(h, maxHeight));
    return { mode: 'side', left: Math.round(left), top: Math.round(Math.max(margin, top)), maxHeight: Math.round(maxHeight) };
  }
  const gutter = 16;
  const width = Math.max(120, view.width - 2 * gutter);
  const below = view.height - margin - (cell.bottom + hintRoom); // under the "how it was read" hint
  const above = cell.top - gap - margin;
  const under = below >= Math.min(h, 160) || below >= above;
  const maxHeight = Math.max(60, Math.min(220, under ? below : above));
  const top = under ? cell.bottom + hintRoom : cell.top - gap - Math.min(h, maxHeight);
  return { mode: 'strip', left: gutter, top: Math.round(Math.max(margin, top)), width: Math.round(width), maxHeight: Math.round(maxHeight) };
}
