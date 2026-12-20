// Telling staff when the schedule goes out: the Publish dialog's "Notify staff" (the same choice and helper as
// Unpublish, core/notify-choice.js) and the schedule PDF attached to the publish email.
//
//   const { notify: tell, attach } = publishOptions(args, settings())  // the Publish dialog's choices
//   scheduleNotice(ctx, { shifts, start, end, notify: tell, attach })  // the notifications, or none at all
//
// With notify off nothing goes out on any channel (in-app, email, phone, text): every channel follows the
// notifications this writes. The PDF option only marks the notifications; the server attaches the PDF to the
// publish email for the people who get notification emails (server/notify-email.js), never anyone else.
import { cleanPdfOptions } from './pdf-options.js';
import { wantsNotify, staffNotifier } from './notify-choice.js';
import { offSchedule, atLeast } from './roles.js';

/** The publish email's PDF, remembered per restaurant (settings.publishPdf). On by default, on tabloid (11×17). */
export const PUBLISH_PDF_DEFAULT = { attach: true, paper: 'tabloid', orientation: 'landscape', fit: 'fit' };

/**
 * Everyone a week's posting goes to: every active person on the schedule (whether or not they have a shift that
 * week) and every active manager and up, plus anyone with a shift in it.
 */
export function weekAudience(users, shifts) {
  const ids = new Set(shifts.map((s) => s.userId).filter(Boolean));
  for (const u of users) if (u.active !== false && (!offSchedule(u) || atLeast(u, 'manager'))) ids.add(u.id);
  return [...ids];
}

/**
 * What a publish (or unpublish) asked for: notify (on unless false), and the PDF to attach (null for none).
 * Attaching only happens when people are notified. `remember` is what to save as the restaurant's choice.
 */
/** The manager's message to the team when posting: trimmed, plain text, up to 1000 characters ('' for none). */
export const cleanPublishNote = (note) => String(note ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000);

export function publishOptions(args = {}, settings = {}) {
  const notify = wantsNotify(args);
  const saved = { ...PUBLISH_PDF_DEFAULT, ...(settings.publishPdf || {}) };
  const asked = 'attachPdf' in args ? !!args.attachPdf : !!saved.attach;
  const pdf = cleanPdfOptions({ ...saved, ...(args.pdf || {}) });
  const remember = 'attachPdf' in args ? { attach: asked, paper: pdf.paper, orientation: pdf.orientation, fit: pdf.fit } : null;
  return { notify, attach: notify && asked ? { paper: pdf.paper, orientation: pdf.orientation, fit: pdf.fit } : null, remember };
}

/**
 * The notifications for shifts that were just posted (or taken down).
 * @param {object} ctx   { notify(userIds, text, link, extra), users(), say, day, store }
 * @param {object} o
 * @param {object[]} o.shifts      the shifts that changed
 * @param {string} [o.start]       the week (or range) they're in
 * @param {string} [o.end]
 * @param {string} [o.eventId]     an event's shifts only
 * @param {boolean} [o.notify]     false: tell nobody
 * @param {object|null} [o.attach] attach the week's PDF to the email ({ paper, orientation, fit })
 * @param {Function} [o.text]      the message, (lang) => text (default: "The schedule for … is posted")
 * @param {boolean} [o.openShifts] tell qualified people about open shifts (default true)
 * @param {boolean} [o.wholeTeam] a week's posting (default): everyone on the schedule and every manager, shift or not
 * @param {Set<string>} [o.skip]   people already told another way (e.g. "what changed for you" after an unpublish)
 * @param {string} [o.note]       the manager's message to the team, typed when posting: kept on each notification
 *                                 (publishNote), shown under it in the app and put in the email ({note})
 * @returns {{ notified: number, openNotified: number }}
 */
export function scheduleNotice(ctx, { shifts, start, end, eventId, notify = true, attach = null, text, openShifts = true, skip = null, wholeTeam = true, note = '' }) {
  const { say, day } = ctx;
  const publishNote = cleanPublishNote(note);
  const extra = { ...(attach && !eventId && start ? { attach: { kind: 'schedulePdf', weekStart: start, ...attach } } : {}), ...(publishNote ? { publishNote } : {}) };
  const tell = staffNotifier((ids, msgText, link) => ctx.notify(ids, msgText, link, Object.keys(extra).length ? extra : null), { notify });
  const tellOpen = staffNotifier(ctx.notify, { notify });
  const byUser = new Set(shifts.map((s) => s.userId).filter(Boolean));
  const message = text || (eventId ? say('eventShiftsPosted', ctx.store.get('events', eventId)?.name) : say('schedulePosted', day(start, { dow: false }), day(end, { dow: false })));
  // A week goes to everyone on the schedule and every manager, shift or not; an event's shifts only to those on them.
  const audience = !wholeTeam || eventId || !start || !shifts.length ? [...byUser] : weekAudience(ctx.users(), shifts);
  const notified = tell(audience.filter((id) => !skip?.has(id)), message, '#/my');
  let openNotified = 0;
  const open = openShifts ? shifts.filter((s) => !s.userId) : [];
  if (open.length) {
    const jobs = new Set(open.map((s) => s.jobCodeId));
    const eligible = ctx.users().filter((u) => u.active !== false && u.jobCodes?.some((j) => jobs.has(j.jobCodeId)) && !byUser.has(u.id)).map((u) => u.id);
    openNotified = tellOpen(eligible, say('openShiftsPosted', open.length), '#/my');
  }
  return { notified: notify === false ? 0 : notified + (skip?.size || 0), openNotified };
}
