// The guided tours (steps in web/src/tours.js, words in i18n/en-tours.js) and the buttons that start them:
// "Learn this feature" on every page that has a tour, and Training mode in the menu. A tour spotlights one
// part of the screen at a time with a card beside it; the page stays usable, so people can click through it.
import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui.jsx';
import { useT } from './i18n/index.js';
import { stepsFor, tourFor } from './tours.js';
import { enterTraining } from './training.js';
import { IS_DEMO } from './api.js';

const PAD = 6; // room around the spotlighted part

/** The first of these selectors that is on screen, or null. */
function findTarget(selectors) {
  for (const sel of selectors || []) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !el.closest('.tour-pop')) return el;
    }
  }
  return null;
}

/** Where the card goes: below the spotlight, else above it, else docked at the bottom (phones, tall parts). */
function placeCard(rect) {
  const vw = window.innerWidth; const vh = window.innerHeight;
  const w = Math.min(340, vw - 24);
  if (!rect) return { left: (vw - w) / 2, width: w, top: Math.max(12, vh / 2 - 110) };
  // Phones: docked at the bottom, or at the top when the spotlight is low on the screen (the bottom menu).
  if (vw < 600) return { left: (vw - w) / 2, width: w, ...((rect.top + rect.bottom) / 2 > vh / 2 ? { top: 12 } : { bottom: 12 }) };
  const left = Math.min(Math.max(12, rect.left), vw - w - 12);
  if (rect.bottom + PAD + 190 < vh) return { left, width: w, top: rect.bottom + PAD + 10 };
  if (rect.top - PAD - 190 > 0) return { left, width: w, bottom: vh - rect.top + PAD + 10 };
  return { left: (vw - w) / 2, width: w, bottom: 12 };
}

/**
 * Runs one tour. `available(routeKey)` says which pages this person has (Getting started skips the rest);
 * `go(routeKey)` opens a page.
 */
export function Tour({ tourId, available, go, onClose }) {
  const t = useT();
  const steps = stepsFor(tourId, available);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState(null);
  const step = steps[i];

  // Open the step's page, then find its part of the screen (pages can take a moment to load their data).
  useEffect(() => {
    if (!step) return undefined;
    if (step.route) go(step.route);
    let tries = 0; let el = null; let stop = false;
    const look = () => {
      if (stop) return;
      el = findTarget(step.at);
      if (!el && step.at.length && tries++ < 15) { setTimeout(look, 120); return; }
      if (el) {
        const r = el.getBoundingClientRect();
        // Bring it into view at once (a smooth scroll would leave the spotlight behind); a part taller than the screen shows its top.
        if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: r.height > window.innerHeight * 0.6 ? 'start' : 'center' });
      }
      setRect(el ? el.getBoundingClientRect() : null);
    };
    setRect(null);
    look();
    // Keep the spotlight on it while the page scrolls or resizes.
    const follow = () => { if (el && el.isConnected) setRect(el.getBoundingClientRect()); };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    const tick = setInterval(follow, 400);
    return () => { stop = true; window.removeEventListener('scroll', follow, true); window.removeEventListener('resize', follow); clearInterval(tick); };
  }, [tourId, i]); // eslint-disable-line react-hooks/exhaustive-deps

  const last = i === steps.length - 1;
  const next = useCallback(() => (last ? onClose() : setI((n) => n + 1)), [last, onClose]);
  const back = useCallback(() => setI((n) => Math.max(0, n - 1)), []);
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [next, back, onClose]);

  if (!step) return null;
  const words = (part) => t(`tours.${tourId}.${step.id}.${part}`);
  const spot = rect && { top: rect.top - PAD, left: rect.left - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2 };
  return createPortal(
    <div className="tour no-print">
      {spot ? <div className="tour-spot" style={spot} /> : <div className="tour-dim" />}
      <div className="tour-pop card" role="dialog" aria-live="polite" aria-label={words('title')} style={placeCard(rect)}>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="tour-step">{t('trainingMode.step', { n: i + 1, total: steps.length })}</span>
          <span className="spacer" />
          <button className="btn ghost icon sm" onClick={onClose} aria-label={t('trainingMode.end')} title={t('trainingMode.end')}><Icon name="x" /></button>
        </div>
        <h3 className="tour-title">{words('title')}</h3>
        <p className="tour-body">{words('body')}</p>
        <div className="tour-dots" aria-hidden="true">{steps.map((s, n) => <span key={s.id} className={n === i ? 'on' : ''} />)}</div>
        <div className="row" style={{ gap: 8 }}>
          {i > 0 && <button className="btn sm" onClick={back}>{t('trainingMode.back')}</button>}
          <span className="spacer" />
          <button className="btn primary sm" onClick={next} autoFocus>{last ? t('trainingMode.done') : t('trainingMode.next')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The role to practice as: the person's own, or the nearest built-in one for a custom role. */
export const practiceRole = (me, isMgr) => (['super_admin', 'admin', 'manager', 'supervisor', 'events', 'employee'].includes(me?.role) ? me.role : (isMgr ? 'manager' : 'employee'));

/**
 * "Learn this feature" in the header, on pages that have a tour. Outside training mode it opens training
 * mode on this page with the tour running; in it (and in the demo) it starts the tour right away.
 */
export function LearnButton({ route, me, isMgr, onStart }) {
  const t = useT();
  const tour = tourFor(route);
  if (!tour) return null;
  const start = () => (IS_DEMO ? onStart(tour) : enterTraining({ role: practiceRole(me, isMgr), tour, route }));
  return (
    <span className="learn-wrap">
      <button className="btn ghost sm learn-btn" data-tour="learn" onClick={start} aria-describedby="learn-tip">
        <Icon name="help" /><span className="desktop-only">{t('trainingMode.learn')}</span>
      </button>
      <span className="learn-tip" id="learn-tip" role="tooltip">{t('trainingMode.learnTip')}</span>
    </span>
  );
}

