// What a swipe on a flashcard means: a typed copy of classifySwipe from ../core/study-phone.js (the app can't import
// ../core). Keep the two in step; test/study-phone.test.js checks the numbers are the same.
export const SWIPE = { min: 50, ratio: 1.4, tap: 10, tapMs: 400, flickPx: 30, flickMs: 250 };

export type Swipe = 'left' | 'right' | 'up' | 'down' | 'tap' | null;

/** dx, dy (px; down is +), ms → a swipe, a tap, or null. vertical: false leaves up and down to scrolling. */
export function classifySwipe({ dx = 0, dy = 0, ms = 0 }: { dx?: number; dy?: number; ms?: number }, { vertical = true }: { vertical?: boolean } = {}): Swipe {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax <= SWIPE.tap && ay <= SWIPE.tap) return ms <= SWIPE.tapMs ? 'tap' : null;
  const quick = ms > 0 && ms <= SWIPE.flickMs;
  const far = (d: number) => d >= SWIPE.min || (quick && d >= SWIPE.flickPx);
  if (ax >= ay * SWIPE.ratio && far(ax)) return dx < 0 ? 'left' : 'right';
  if (vertical && ay >= ax * SWIPE.ratio && far(ay)) return dy < 0 ? 'up' : 'down';
  return null;
}
