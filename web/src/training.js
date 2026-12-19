// Training mode: the whole app runs on practice data in this browser tab, the same in-browser copy of the
// business logic the demo build uses (web/src/api.js), with the guided tours (web/src/Tour.jsx) on top.
// Nothing done here reaches the server: no shift, message or email is real, and a reload starts it fresh.
// It lives in sessionStorage, so it belongs to this tab only and ends when the tab closes.
const KEY = 'sb.training';

function read() {
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; }
}
function write(v) {
  try { if (v) sessionStorage.setItem(KEY, JSON.stringify(v)); else sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}

/** { role, tour } while this tab is in training mode, else null. Read once, when the app starts. */
export const trainingState = () => (typeof window === 'undefined' ? null : read());
export const TRAINING = !!trainingState();

/** Into training mode, as someone with this role, optionally starting a tour (a key of TOURS) on a page. */
export function enterTraining({ role = 'employee', tour = 'start', route = '' } = {}) {
  write({ role, tour, startedAt: Date.now() });
  location.hash = `#/${route}`;
  location.reload();
}
/** Back to the real app, on the same page. */
export function exitTraining(route = '') {
  write(null);
  location.hash = `#/${route}`;
  location.reload();
}
/** The tour asked for when training mode was entered, once (so a reload doesn't start it again). */
export function takePendingTour() {
  const s = read();
  if (!s?.tour) return null;
  write({ ...s, tour: null });
  return s.tour;
}

/**
 * The guarantee that practice stays practice: in training mode every request to this app's own server
 * (/api/…) is answered here with an error, before it leaves the browser, so nothing can read or change
 * real data even from a screen that forgets to check. The message comes back the way the server's errors do.
 */
export function guardServer(message) {
  if (typeof window === 'undefined' || window.__sbTrainingGuard) return;
  window.__sbTrainingGuard = true;
  const real = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input?.url || String(input), location.href);
    if (url.origin === location.origin && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/oauth/'))) {
      return Promise.resolve(new Response(JSON.stringify({ error: message() }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
    }
    return real(input, init);
  };
}
