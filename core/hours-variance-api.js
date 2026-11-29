// RPC methods for Reports → Scheduled vs. actual (core/hours-variance.js). Spread into the api object in core/service.js.
//   reports.hoursVariance       { start, end, roomId?, jobCodeId?, userId? }  the report (managers and up, core/reports.js)
//   reports.hoursVarianceGrace  { grace, earlyGrace }                       save the grace windows (managers and up)
// The plan needs Reports and Forecast & labor (server/platform/plans.js PREFIX_FEATURES); the role needs `reports`
// (core/role-features.js, managers and up only). Pay figures only for people who see labor cost in Labor review.
import { addDays, daysBetween, todayStr, weekStart as weekStartOf } from './time.js';
import { hoursVariance, withoutCost, graceOf, MAX_RANGE_DAYS } from './hours-variance.js';
import { clockEntries } from './clock.js';
import { canSeeReports } from './reports.js';
import { integration as toastIntegration } from './toast.js';
import { integration as adpIntegration, payPeriodStart } from './adp.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The pay period today falls in, from ADP's (Settings → Integrations → ADP), or null when there isn't one. */
export function payPeriodOf(anchor, today) {
  const start = payPeriodStart(today, anchor);
  if (!start) return null;
  let end = start;
  for (let i = 1; i <= 31; i++) {
    const d = addDays(start, i);
    if (payPeriodStart(d, anchor) !== start) break;
    end = d;
  }
  return { start, end };
}

export function hoursVarianceMethods({ store, settings, fail, isMgr, now = () => new Date() }) {
  const today = () => todayStr(now());
  function need(actor) {
    if (!actor) fail(401, 'Please sign in');
    const u = store.get('users', actor.id) || actor;
    if (!canSeeReports(u)) fail(403, 'Managers only');
    return u;
  }

  return {
    'reports.hoursVariance': (actor, { start, end, roomId = '', jobCodeId = '', userId = '' } = {}) => {
      const u = need(actor);
      if (!DAY.test(String(start || '')) || !DAY.test(String(end || ''))) fail(400, 'Pick a start and end date');
      const [a, b] = start <= end ? [start, end] : [end, start];
      if (daysBetween(a, b) + 1 > MAX_RANGE_DAYS) fail(400, 'Pick up to 62 days at a time');
      const st = settings();
      // The whole weeks around the range, so overtime counts the days before it in its first week.
      const from = weekStartOf(a, st.weekStartDow ?? 1);
      const to = addDays(weekStartOf(b, st.weekStartDow ?? 1), 6);
      const inSpan = (x) => x.date >= from && x.date <= to;
      const clock = clockEntries(store, st, inSpan);
      const rep = hoursVariance({
        start: a, end: b,
        shifts: store.list('shifts', inSpan),
        entries: clock.entries,
        users: store.list('users').map(({ id, name, jobCodes }) => ({ id, name, jobCodes })),
        jobCodes: store.list('jobCodes'),
        settings: st,
        filter: { room: String(roomId || ''), jobCodeId: String(jobCodeId || ''), userId: String(userId || '') },
      });
      const canSeeCost = isMgr(u); // Labor review's rule: whoever opens it (managers and up) sees the cost
      const t = toastIntegration(store);
      const adp = adpIntegration(store);
      return {
        ...(canSeeCost ? rep : withoutCost(rep)),
        canSeeCost,
        anyEntries: store.list('timeEntries', (x) => x.date <= b).length > 0,
        clock: { source: clock.source, setting: clock.setting, ignored: clock.ignored },
        toast: { lastSync: t.lastSync || null },
        adp: { lastSync: adp.lastSync || null, lastImport: adp.lastImport || null },
        payPeriod: adp.payPeriod ? payPeriodOf(adp.payPeriod, today()) : null,
        today: today(),
        maxDays: MAX_RANGE_DAYS,
      };
    },

    'reports.hoursVarianceGrace': (actor, { grace, earlyGrace } = {}) => {
      need(actor);
      const ok = (v) => v === undefined || (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 120 && v !== '' && v !== null);
      if (!ok(grace) || !ok(earlyGrace)) fail(400, 'Grace is a number of minutes from 0 to 120');
      const patch = {};
      if (grace !== undefined) patch.hoursVarianceGrace = Number(grace);
      if (earlyGrace !== undefined) patch.hoursVarianceEarlyGrace = Number(earlyGrace);
      if (store.get('settings', 'settings')) store.update('settings', 'settings', patch);
      else store.insert('settings', { id: 'settings', ...patch });
      return graceOf({ ...settings(), ...patch });
    },
  };
}
