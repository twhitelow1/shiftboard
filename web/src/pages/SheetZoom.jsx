// Zoom on the schedule Sheet (ScheduleSheet.jsx): − / the level (back to 100%) / + / Fit above the sheet,
// Ctrl/Cmd + and − (0 resets) while the sheet has focus, ctrl-wheel and trackpad pinch over it, and two-finger pinch
// on touch screens. Only the sheet's grid scales; the app around it, dialogs and the PDF/print stay as they are.
// The level is kept per person on this device (sheet-zoom.js).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../ui.jsx';
import { useT } from '../i18n/index.js';
import { clampZoom, zoomIn, zoomOut, zoomLabel, zoomShortcut, wheelZoom, pinchZoom, fitZoom, anchorScroll, readZoom, writeZoom, ZOOM_MIN, ZOOM_MAX } from '../sheet-zoom.js';

/** The table's minimum width at 100% (styles.css: table.sheet). */
const minWidth = () => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 900px)').matches ? 720 : 860);

/**
 * useSheetZoom(userId, enabled, wrapRef): { level, set(z, anchor?), zoomIn, zoomOut, reset, fit, onKeyDown, available, minWidth }.
 * wrapRef is the sheet's scroller: its width sizes the table, and wheel/pinch listen on it.
 */
export function useSheetZoom(userId, enabled, wrapRef) {
  const [level, setLevel] = useState(() => (enabled ? readZoom(userId) : 1));
  const [available, setAvailable] = useState(0);
  const pending = useRef(null); // { x, y, from, to, left, top }: keep this point still after the change
  const live = useRef(level);
  live.current = enabled ? level : 1;

  useEffect(() => { setLevel(enabled ? readZoom(userId) : 1); }, [userId, enabled]);

  const set = (z, anchor) => {
    const el = wrapRef.current;
    const from = live.current, to = clampZoom(z);
    if (to === from) return;
    if (el) {
      const x = anchor?.x ?? el.clientWidth / 2, y = anchor?.y ?? 0;
      pending.current = { x, y, from, to, left: el.scrollLeft, top: el.scrollTop };
    }
    live.current = to;
    setLevel(to);
    writeZoom(userId, to);
  };

  // After the table resizes, scroll so the point under the pointer (or the middle) stays put.
  useLayoutEffect(() => {
    const p = pending.current, el = wrapRef.current;
    pending.current = null;
    if (!p || !el) return;
    el.scrollLeft = anchorScroll(p.left, p.x, p.from, p.to);
    el.scrollTop = anchorScroll(p.top, p.y, p.from, p.to);
  }, [level]);

  // The scroller's width (the table fills it at 100%), and where it starts on the page: its height reaches the
  // bottom of the screen (styles.css .sheet-scroll), so the whole box shows without scrolling the page first.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!enabled || !el) return undefined;
    const measure = () => {
      setAvailable(el.clientWidth);
      el.style.setProperty('--sheet-top', `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.parentElement) ro?.observe(el.parentElement); // banners or the Copied pill above it
    return () => { window.removeEventListener('resize', measure); ro?.disconnect(); };
  }, [enabled]);

  // Ctrl-wheel / trackpad pinch, Safari's gesture events and two-finger pinch: only over the sheet.
  useEffect(() => {
    const el = wrapRef.current;
    if (!enabled || !el) return undefined;
    const at = (cx, cy) => { const r = el.getBoundingClientRect(); return { x: cx - r.left, y: cy - r.top }; };
    const onWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault(); // not the browser's page zoom
      set(wheelZoom(live.current, e.deltaY, e.deltaMode), at(e.clientX, e.clientY));
    };
    let pinch = null;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onTouchStart = (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches), z: live.current }; };
    const onTouchMove = (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const mid = at((e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
      set(pinchZoom(pinch.z, pinch.d, dist(e.touches)), mid);
    };
    const onTouchEnd = (e) => { if (e.touches.length < 2) pinch = null; };
    let gesture = null; // Safari on a Mac trackpad
    const onGestureStart = (e) => { e.preventDefault(); gesture = live.current; };
    const onGestureChange = (e) => { if (gesture == null) return; e.preventDefault(); set(gesture * e.scale, at(e.clientX, e.clientY)); };
    const onGestureEnd = (e) => { e.preventDefault(); gesture = null; };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGestureChange);
    el.addEventListener('gestureend', onGestureEnd);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
    };
  }, [enabled, userId]);

  const api = {
    enabled, level: enabled ? level : 1, available, minWidth: minWidth(), set,
    zoomIn: () => set(zoomIn(live.current)),
    zoomOut: () => set(zoomOut(live.current)),
    reset: () => set(1),
    fit: () => set(fitZoom(available, Math.max(available, minWidth()))),
    /** Ctrl/Cmd + / − / 0 while focus is in the sheet or its zoom bar. */
    onKeyDown: (e) => {
      const k = enabled ? zoomShortcut(e) : null;
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      if (k === 'in') api.zoomIn(); else if (k === 'out') api.zoomOut(); else api.reset();
    },
  };
  return api;
}

/** − 100% + Fit, above the sheet (never printed). */
export function SheetZoomBar({ zoom }) {
  const t = useT();
  const z = zoom.level;
  const fit = fitZoom(zoom.available, Math.max(zoom.available, zoom.minWidth));
  return (
    <div className="sheet-zoombar no-print" role="toolbar" aria-label={t('sheetZoom.toolbar')} onKeyDown={zoom.onKeyDown}>
      <button type="button" className="btn icon sm ghost" onClick={zoom.zoomOut} disabled={z <= ZOOM_MIN} aria-label={t('sheetZoom.out')} title={t('sheetZoom.outTitle')}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
      </button>
      <button type="button" className="btn sm ghost sheet-zoom-level" onClick={zoom.reset} aria-label={t('sheetZoom.reset', { level: zoomLabel(z) })} title={t('sheetZoom.resetTitle')}>
        {zoomLabel(z)}
      </button>
      <button type="button" className="btn icon sm ghost" onClick={zoom.zoomIn} disabled={z >= ZOOM_MAX} aria-label={t('sheetZoom.in')} title={t('sheetZoom.inTitle')}>
        <Icon name="plus" size={16} />
      </button>
      <button type="button" className="btn sm ghost" onClick={zoom.fit} disabled={Math.abs(z - fit) < 0.005} aria-label={t('sheetZoom.fitLabel')} title={t('sheetZoom.fitTitle')}>{t('sheetZoom.fit')}</button>
    </div>
  );
}
