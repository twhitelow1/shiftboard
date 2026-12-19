// The guided tours: which part of the screen each step points at, page by page. Their words are in
// web/src/i18n/en-tours.js and es-tours.js (tours.<tour>.<step>.title / .body). Web/src/Tour.jsx runs them.
//
// A step's `at` lists CSS selectors, most specific first: the first one showing on screen is spotlighted.
// When none is (a phone layout, an empty list), the step shows in the middle of the screen instead, so a
// tour never gets stuck. A step with `route` opens that page first (the Getting started tour walks the app).

const nav = (key) => [`.sidebar [data-tour="nav-${key}"]`, `.bottomnav [data-tour="nav-${key}"]`];
const TABS = ['.content .tabs'];
const TOOLBAR = ['.content .toolbar'];
const PRIMARY = ['.content .btn.primary'];
const CARD = ['.content .card'];
const PAGE = ['.content'];

/** One page's tour: what it is, its controls, its main action, what's on it. Steps without words are left out. */
const page = (key, steps) => ({ route: key, steps: steps.map(([id, at]) => ({ id, at })) });

export const TOURS = {
  // Getting started: the whole app in a few minutes, as the person's own role (steps for pages they don't have are skipped).
  start: {
    steps: [
      { id: 'welcome', at: [] },
      { id: 'menu', at: ['.sidebar-scroll', '.bottomnav'] },
      { id: 'my', route: 'my', at: CARD },
      { id: 'schedule', route: 'schedule', at: ['.content .sheet-wrap', '.content .sched-wrap', ...TOOLBAR, ...PAGE] },
      { id: 'swaps', route: 'swaps', at: [...TABS, ...CARD] },
      { id: 'timeoff', route: 'timeoff', at: [...PRIMARY, ...TOOLBAR] },
      { id: 'bell', at: ['.topbar-bell'] },
      { id: 'learn', at: ['[data-tour="learn"]'] },
      { id: 'done', at: ['[data-tour="exit-training"]'] },
    ],
  },
  schedule: page('schedule', [['intro', nav('schedule')], ['week', TOOLBAR], ['grid', ['.content .sheet-wrap', '.content .sched-wrap', ...PAGE]], ['shift', ['.content .sheet tbody tr:nth-of-type(3)', '.content .shift', '.content .sheet-wrap', '.content .sched-wrap']], ['publish', TOOLBAR]]),
  my: page('my', [['intro', nav('my')], ['next', CARD], ['list', ['.content .card.list', ...CARD]], ['practice', PAGE]]),
  calendar: page('calendar', [['intro', nav('calendar')], ['controls', TOOLBAR], ['content', CARD]]),
  swaps: page('swaps', [['intro', nav('swaps')], ['tabs', TABS], ['content', CARD], ['practice', PAGE]]),
  timeoff: page('timeoff', [['intro', nav('timeoff')], ['tabs', TABS], ['action', PRIMARY], ['content', ['.content .card.list', ...CARD]]]),
  86: page('86', [['intro', nav('86')], ['tabs', TABS], ['action', PRIMARY], ['content', CARD]]),
  stock: page('stock', [['intro', nav('stock')], ['tabs', TABS], ['action', PRIMARY], ['content', CARD]]),
  recipes: page('recipes', [['intro', nav('recipes')], ['action', PRIMARY], ['content', CARD]]),
  training: page('training', [['intro', nav('training')], ['tabs', TABS], ['content', CARD]]),
  learning: page('learning', [['intro', nav('learning')], ['tabs', TABS], ['content', CARD]]),
  events: page('events', [['intro', nav('events')], ['action', [...PRIMARY, ...TOOLBAR]], ['content', CARD]]),
  announcements: page('announcements', [['intro', nav('announcements')], ['tabs', TABS], ['content', CARD]]),
  tips: page('tips', [['intro', nav('tips')], ['controls', TOOLBAR], ['content', CARD]]),
  team: page('team', [['intro', nav('team')], ['tabs', TABS], ['action', PRIMARY], ['content', ['.content .card.list', ...CARD]]]),
};

/** The tour for a page, when it has one. */
export const tourFor = (route) => (Object.prototype.hasOwnProperty.call(TOURS, route) && route !== 'start' ? route : null);

/**
 * A tour's steps for this person: Getting started skips the pages they don't have (their role, the plan).
 * `available(key)` says whether a page is in their menu.
 */
export function stepsFor(tourId, available = () => true) {
  const tour = TOURS[tourId];
  if (!tour) return [];
  return tour.steps.filter((s) => !s.route || tourId !== 'start' || available(s.route));
}

// Training mode practices as a sample person with the same role, so the screens match what they'll use.
const PERSONA = { super_admin: 'Owner', admin: 'Moe', manager: 'Kelly', supervisor: 'Courtney', events: 'Events Team', employee: 'Styves' };
/** The sample person (a name in core/seed.js) to practice as, for a role. A custom role practices as staff. */
export const trainingPersona = (role) => PERSONA[role] || 'Styves';
