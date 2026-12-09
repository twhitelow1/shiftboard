// Screen rotation for the deck player, without crashing builds that don't have the native module yet.
// expo-screen-orientation is native: an app binary built before it was added (installed builds receiving an
// over-the-air update) doesn't have it, and importing it there throws. So it's loaded lazily, inside a try,
// and every call is a no-op when it isn't there.
type SO = typeof import('expo-screen-orientation');
let mod: SO | null | undefined;
function load(): SO | null {
  if (mod !== undefined) return mod;
  try { mod = require('expo-screen-orientation') as SO; } catch { mod = null; }
  return mod;
}
/** Keep the app upright (startup, and after leaving a deck). */
export function lockPortrait(): void {
  const so = load();
  so?.lockAsync(so.OrientationLock.PORTRAIT_UP).catch(() => {});
}
/** Let the phone turn sideways (while a deck is open). */
export function unlockRotation(): void {
  load()?.unlockAsync().catch(() => {});
}
