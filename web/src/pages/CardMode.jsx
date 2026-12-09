// One flashcard on the screen, for every deck: the menu's flashcards (TrainingStudy.jsx Deck), a deck's own cards and
// "What's in it?" (TrainingDecks.jsx Player), spec cards (TrainingAuto.jsx SpecPlayer) and a quiz's missed questions
// (TrainingQuiz.jsx MissedDeck).
//   CardStage   the card in the page (tap to flip, swipe left/right to move) with "Need practice" / "I know it ✓" /
//               "Skip" under it, and Card mode: the card alone over the whole screen (app header, sidebar and bottom
//               bar covered), a tiny "7/24" and × in the corners, swipe up = I know it, down = Need practice, small
//               buttons for each gesture at the card's bottom edge. A phone turned sideways switches to Card mode by
//               itself (and back when it's turned upright); the Full screen button uses the Fullscreen API where there
//               is one (not iPhone Safari: there, Card mode already fills the screen). The screen stays awake while a
//               deck is open (Screen Wake Lock, where supported). Keys: Space flips, ← → move, K = I know it,
//               P = Need practice, Esc leaves Card mode.
// Swipes and keys are read by core/study-phone.js (classifySwipe, keyAction). Words: web/src/i18n/en-cardmode.js.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../ui.jsx';
import { useT } from '../i18n/index.js';
import { TIcon } from './TrainingShared.jsx';
import { classifySwipe, SWIPE_ACTIONS, keyAction, fitFontSize } from '../../../core/study-phone.js';
import '../cardmode.css';

/** A phone held sideways (CSS has the same query in cardmode.css). */
export const PHONE_LANDSCAPE = '(orientation: landscape) and (max-height: 540px) and (pointer: coarse)';

const media = (q) => { try { return window.matchMedia(q); } catch { return null; } };
/** Is this media query true now (and re-render when it changes)? */
export function useMedia(q) {
  const [on, setOn] = useState(() => !!media(q)?.matches);
  useEffect(() => {
    const m = media(q);
    if (!m) return undefined;
    const f = () => setOn(m.matches);
    f();
    m.addEventListener?.('change', f);
    return () => m.removeEventListener?.('change', f);
  }, [q]);
  return on;
}

/** Keep the screen on while studying (where the browser has a wake lock); let it go when leaving. */
export function useWakeLock(active = true) {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || !navigator.wakeLock?.request) return undefined;
    let lock = null, gone = false;
    const take = async () => {
      if (gone || document.visibilityState !== 'visible') return;
      try { lock = await navigator.wakeLock.request('screen'); if (gone) lock.release().catch(() => {}); } catch { /* battery saver, or not allowed */ }
    };
    const onVis = () => { if (document.visibilityState === 'visible' && (!lock || lock.released)) take(); };
    take();
    document.addEventListener('visibilitychange', onVis);
    return () => { gone = true; document.removeEventListener('visibilitychange', onVis); lock?.release?.().catch(() => {}); };
  }, [active]);
}

const canFullscreen = () => { try { return !!(document.fullscreenEnabled && document.documentElement.requestFullscreen); } catch { return false; } };
const isFullscreen = () => { try { return !!document.fullscreenElement; } catch { return false; } };

/** The card's text as big as it can be while it fits (then the card scrolls). */
function useFitText(ref, deps, on) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) { if (el) { el.style.fontSize = ''; el.classList.remove('cm-scrolls'); } return undefined; }
    const fit = () => {
      // The face's own size (its flip animation's transform doesn't count, as it would on the body's scroll size).
      const face = el.firstElementChild || el;
      const fits = (s) => { el.style.fontSize = `${s}px`; return face.scrollHeight <= el.clientHeight + 1 && face.scrollWidth <= el.clientWidth + 1; };
      const short = Math.min(window.innerWidth, window.innerHeight);
      el.style.fontSize = `${fitFontSize(fits, { max: Math.max(18, Math.round(short / 9)), min: 15 })}px`;
      el.classList.toggle('cm-scrolls', face.scrollHeight > el.clientHeight + 1); // too long even small: it scrolls, up/down too
    };
    fit();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
    ro?.observe(el.parentElement || el);
    window.addEventListener('resize', fit);
    return () => { ro?.disconnect(); window.removeEventListener('resize', fit); };
  }, [...deps, on]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Is the touch inside something that scrolls up and down (a long spec card)? Then up and down scroll it. */
function inScroller(target, stop) {
  for (let el = target; el && el !== stop; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return true;
  }
  if (stop && stop.scrollHeight > stop.clientHeight + 2) return true;
  return false;
}

/**
 * card: { key, top, front, back } or null when the deck is done (done: what to show then). n, total: "7/24".
 * open / onFlip: the back is showing. onNext, onPrev, onKnow, onPractice, onSkip. startFull: open in Card mode
 * (onClose then also leaves the deck).
 */
export function CardStage({ card, done = null, n, total, open, onFlip, onNext, onPrev, onKnow, onPractice, onSkip, startFull = false, onClose = null }) {
  const t = useT();
  const sideways = useMedia(PHONE_LANDSCAPE);
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [full, setFull] = useState(startFull);
  const [fs, setFs] = useState(false);
  const [flash, setFlash] = useState(null); // { kind, id }: the brief "I know it ✓" / "Need practice" / moved
  const [said, setSaid] = useState(''); // aria-live
  const auto = useRef(false); // Card mode because the phone turned sideways
  const touch = useRef(null);
  const swiped = useRef(0);
  const bodyRef = useRef(null);
  useWakeLock(true);

  // Sideways: Card mode by itself; upright again: back to the page (unless it was opened by hand).
  useEffect(() => {
    if (sideways && !full) { auto.current = true; setFull(true); }
    if (!sideways && full && auto.current) { auto.current = false; if (!startFull) setFull(false); }
  }, [sideways]); // eslint-disable-line react-hooks/exhaustive-deps

  const overlayRef = useRef(null);
  useEffect(() => {
    if (!full) return undefined;
    overlayRef.current?.focus({ preventScroll: true }); // keys and screen readers start in Card mode
    document.documentElement.classList.add('sb-cardmode');
    return () => document.documentElement.classList.remove('sb-cardmode');
  }, [full]);
  useEffect(() => {
    const f = () => setFs(isFullscreen());
    document.addEventListener('fullscreenchange', f);
    return () => { document.removeEventListener('fullscreenchange', f); };
  }, []);
  // Leaving the deck leaves full screen too.
  useEffect(() => () => { if (isFullscreen()) document.exitFullscreen?.().catch(() => {}); }, []);
  useEffect(() => { if (!flash) return undefined; const id = setTimeout(() => setFlash(null), reduced ? 500 : 700); return () => clearTimeout(id); }, [flash, reduced]);

  const close = () => {
    auto.current = false;
    if (isFullscreen()) document.exitFullscreen?.().catch(() => {});
    if (onClose) onClose(); else setFull(false);
  };
  const toggleFs = async () => {
    try { if (isFullscreen()) await document.exitFullscreen(); else await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* refused: Card mode still fills the window */ }
  };

  const act = (what) => {
    if (what === 'flip') { if (!card) return; onFlip(!open); setSaid(open ? t('cardMode.showingFront') : t('cardMode.showingBack')); return; }
    if (!card && what !== 'prev') return;
    const id = Date.now();
    if (what === 'know') { setFlash({ kind: 'know', id }); setSaid(t('cardMode.markedKnow')); onKnow(); return; }
    if (what === 'practice') { setFlash({ kind: 'practice', id }); setSaid(t('cardMode.markedPractice')); onPractice(); return; }
    if (what === 'next') { setFlash({ kind: 'next', id }); onNext(); return; }
    if (what === 'prev') { setFlash({ kind: 'prev', id }); onPrev(); }
  };

  // Keys (not while typing, and not on a focused button, where Space presses it).
  useEffect(() => {
    const onKey = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Escape' && full) { e.preventDefault(); close(); return; }
      if (e.target.closest?.('input, select, textarea, [contenteditable]')) return;
      const what = keyAction(e.key);
      if (!what || (what === 'flip' && e.target.closest?.('button, a'))) return; // Space on a button presses it
      if (!full && document.querySelector('.modal, [role="dialog"]:not(.cm-overlay)')) return; // a dialog over the page has the keys
      e.preventDefault();
      act(what);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onTouchStart = (e) => {
    if (e.touches.length !== 1) { touch.current = null; return; }
    const p = e.touches[0];
    touch.current = { x: p.clientX, y: p.clientY, at: Date.now(), scroller: inScroller(e.target, bodyRef.current), on: e.target };
  };
  const onTouchEnd = (e) => {
    const s = touch.current;
    touch.current = null;
    if (!s || !e.changedTouches?.length) return;
    if (s.on?.closest?.('button, a, input, select, textarea')) return;
    const p = e.changedTouches[0];
    const dir = classifySwipe({ dx: p.clientX - s.x, dy: p.clientY - s.y, ms: Date.now() - s.at }, { vertical: full && !s.scroller });
    if (!dir || dir === 'tap') return; // a tap flips through the click
    swiped.current = Date.now();
    act(SWIPE_ACTIONS[dir]);
  };
  const onCardClick = (e) => {
    if (Date.now() - swiped.current < 450) return;
    if (e.target.closest?.('button, a, input, select, textarea, label')) return;
    if (window.getSelection?.()?.toString()) return; // selecting text to copy
    act('flip');
  };

  useFitText(bodyRef, [card?.key, open], full);

  const pos = card ? t('flashcards.position', { n, total }) : '';
  const flashText = flash?.kind === 'know' ? t('flashcards.knowIt') : flash?.kind === 'practice' ? t('flashcards.needPractice') : '';
  const live = <div className="cm-sr" aria-live="polite" role="status">{said}</div>;
  const cardBody = (inFull) => (
    <div className={`st-card cm-card ${open ? 'open' : ''} ${flash && !reduced ? `cm-anim-${flash.kind}` : ''}`} key={inFull ? `full-${flash?.id || 0}` : `in-${flash?.id || 0}`}
      onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onClick={onCardClick}
      role="group" aria-roledescription={t('cardMode.card')} aria-label={pos}>
      {!inFull && (
        <div className="st-card-top">
          {card.top}
          <span className="spacer" />
          <span className="small muted num">{pos}</span>
          <button type="button" className="btn ghost sm icon cm-open" onClick={() => { auto.current = false; setFull(true); }} aria-label={t('cardMode.open')} title={t('cardMode.open')}><TIcon name="expand" size={16} /></button>
        </div>
      )}
      <div className={`cm-body ${open ? 'is-open' : ''}`} ref={inFull ? bodyRef : null}>
        <div className={`cm-face ${reduced ? '' : 'cm-flip'}`} key={open ? 'back' : 'front'}>
          <div className={`st-front ${open && inFull ? 'cm-front-small' : ''}`}>{card.front}</div>
          {open && <div className="st-back">{card.back}</div>}
        </div>
      </div>
      {!inFull && <button type="button" className={`btn ${open ? '' : 'primary'} st-reveal`} onClick={() => act('flip')} aria-expanded={open}>{open ? t('flashcards.hide') : t('flashcards.reveal')}</button>}
      {flashText && <div className={`cm-flash ${flash.kind}`} aria-hidden="true">{flashText}</div>}
    </div>
  );

  const fullView = full && createPortal(
    <div ref={overlayRef} tabIndex={-1} className={`cm-overlay ${sideways ? 'sideways' : ''}`} role="dialog" aria-modal="true" aria-label={t('cardMode.title')}>
      <div className="cm-corner cm-left"><span className="num">{pos}</span></div>
      <div className="cm-corner cm-right">
        {canFullscreen() && <button type="button" className="cm-mini" onClick={toggleFs} aria-label={fs ? t('cardMode.exitFullScreen') : t('cardMode.fullScreen')} title={fs ? t('cardMode.exitFullScreen') : t('cardMode.fullScreen')}><TIcon name="expand" size={16} /></button>}
        <button type="button" className="cm-mini" onClick={close} aria-label={t('cardMode.close')} title={t('cardMode.close')}><Icon name="x" size={18} /></button>
      </div>
      <div className="cm-stage">
        {card ? cardBody(true) : <div className="st-card cm-card cm-done">{done}</div>}
      </div>
      {card && (
        <div className="cm-bar" role="toolbar" aria-label={t('cardMode.controls')}>
          <button type="button" className="cm-btn" onClick={() => act('prev')} disabled={n <= 1} aria-label={t('cardMode.prev')}><Icon name="left" size={18} /></button>
          <button type="button" className="cm-btn warn" onClick={() => act('practice')} aria-label={t('flashcards.needPractice')}><Icon name="down" size={16} /><span>{t('flashcards.needPractice')}</span></button>
          <button type="button" className="cm-btn flip" onClick={() => act('flip')} aria-expanded={open} aria-label={t('cardMode.flip')}><TIcon name="cards" size={16} /><span>{t('cardMode.flip')}</span></button>
          <button type="button" className="cm-btn ok" onClick={() => act('know')} aria-label={t('flashcards.knowIt')}><Icon name="up" size={16} /><span>{t('flashcards.knowIt')}</span></button>
          <button type="button" className="cm-btn" onClick={() => act('next')} aria-label={t('cardMode.next')}><Icon name="right" size={18} /></button>
        </div>
      )}
      {card && <div className="cm-hint" aria-hidden="true">{t('cardMode.swipeHelp')}</div>}
      {live}
    </div>,
    document.body,
  );

  if (startFull) return fullView || null;
  if (!card) return <>{done}{fullView}</>;
  return (
    <>
      {cardBody(false)}
      <div className="st-actions">
        <button className="btn st-practice" onClick={() => act('practice')}>{t('flashcards.needPractice')}</button>
        <button className="btn st-know" onClick={() => act('know')}>{t('flashcards.knowIt')}</button>
        <button className="btn ghost st-skip" onClick={onSkip}>{t('flashcards.skip')}<Icon name="right" size={14} /></button>
      </div>
      <div className="help st-help">{t('cardMode.keysHelp')}</div>
      <div className="help cm-phone-help">{t('cardMode.phoneHelp')}</div>
      {!full && live}
      {fullView}
    </>
  );
}
