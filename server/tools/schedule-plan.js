// Draft with AI (core/schedule-plan.js, server/schedule-ai/), managers with the scheduleDraft role feature.
//   get_week_plan_inputs   a week's pars per room × position × day × daypart (with where each came from), notes, events,
//                          forecast, scheduling rules
//   set_week_pars          (confirm) change this week's pars and notes; optionally save them as the default
//   draft_week_schedule    draft the week (AI when available, else rule-based): returns the preview, nothing is scheduled
//   apply_week_draft       (confirm) add a preview's shifts as unpublished drafts (never publishes, never touches published shifts)
import { z } from 'zod';
import { defineTool } from './registry.js';
import { lookupOf, findPosition, dateArg, confirmArg } from './helpers.js';
import { resolveDate, resolveWeek } from './dates.js';
import { AppError } from '../../core/service.js';
import { roleAllows } from '../../core/role-features.js';
import { sameArea } from '../../core/areas.js';

const can = (user, info) => roleAllows(user, info.settings || {}).scheduleDraft !== false;
const weekArg = z.string().max(40).optional().describe('Any day in the week (YYYY-MM-DD, "next week", "monday"…); default: next week');
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a 24-hour time like 17:00');

async function weekOf(args, ctx) {
  const look = await lookupOf(ctx);
  const startDow = look.settings.weekStartDow ?? 1;
  return { look, ws: resolveWeek(args.week || 'next week', ctx.today(), startDow) };
}

/** A preview, compact: who works when, the gaps, totals. */
function previewOut(p, look) {
  return {
    runId: p.id, week: p.weekStart, status: p.status, mode: p.mode, ...(p.fallbackReason ? { fallbackReason: p.fallbackReason } : {}),
    shifts: p.people.flatMap((x) => x.shifts.map((s) => `${x.name}: ${s.date} ${s.start}-${s.end || 'close'} ${s.position}${s.room ? ` (${s.room})` : ''}${s.reason ? ` — ${s.reason}` : ''}`)),
    gaps: p.gaps.map((g) => `${g.date} ${g.position}${g.room ? ` (${g.room})` : ''} ${g.daypart}: ${g.missing} missing${g.why ? ` — ${g.why}` : ''}`),
    dropped: p.dropped.length, bentRules: p.bent.length, skillMixFailing: p.skillMix.failing.length,
    totals: p.totals, dayNotes: p.dayNotes, ...(p.summary ? { summary: p.summary } : {}),
    note: 'Nothing is on the schedule yet. Show the user this preview; apply_week_draft adds it as unpublished drafts after they say yes.',
  };
}

export default [
  defineTool({
    name: 'get_week_plan_inputs',
    title: 'Week plan inputs',
    description: 'What a schedule draft for a week has to fill: pars per room × position × day × daypart (from regular programming, '
      + 'BEO/event staffing lines, the forecast\'s suggestion, saved defaults and this week\'s manager overrides), what\'s already filled, '
      + 'the manager notes, events, forecast covers/sales and the plain-language scheduling rules with what was understood. Managers only.',
    input: { week: weekArg },
    role: 'manager', can, consent: 'read',
    async handler(user, args, ctx) {
      const { look, ws } = await weekOf(args, ctx);
      const r = await ctx.read('schedulePlan.inputs.get', { weekStart: ws });
      const pos = (id) => look.jobs[id]?.name || '';
      return {
        summary: `${r.slots.length} slots, ${r.slots.reduce((t, s) => t + s.need, 0)} people still needed for the week of ${ws}.`,
        data: {
          week: ws, dayparts: r.dayparts.map((d) => d.name), notes: r.notes,
          pars: r.slots.map((s) => ({ date: s.date, room: s.room, position: pos(s.jobCodeId), daypart: s.daypart, start: s.start, par: s.count, filled: s.filled,
            ...(s.forecast != null ? { forecastSuggests: s.forecast } : {}), from: s.sources.map((x) => x.name || x.kind).join(', ') || (s.override != null ? 'this week' : s.default != null ? 'default' : 'forecast') })),
          events: r.events.map((e) => ({ date: e.date, name: e.name, start: e.start, guests: e.guests, staffing: e.staffing.map((x) => `${pos(x.jobCodeId)} ${x.count}`) })),
          ...(r.forecast ? { forecast: r.forecast.days.map((d) => ({ date: d.date, covers: d.covers, sales: d.sales })), targetLaborPct: r.forecast.targetLaborPct } : {}),
          rules: r.rules.map((x) => ({ text: x.text, status: x.status, understood: x.understood, confirmed: x.confirmed })),
        },
      };
    },
  }),
  defineTool({
    name: 'set_week_pars',
    title: 'Set the week\'s pars',
    description: 'Change how many of a position a room needs on a day and daypart for one week (and the week\'s notes for the draft, e.g. '
      + '"short-staffed in kitchen"). saveAsDefault makes this week\'s pars the default for those weekdays. Ask the user first; confirm: true saves.',
    input: {
      week: weekArg,
      pars: z.array(z.object({ date: dateArg('The day'), position: z.string().max(60), room: z.string().max(60).optional(), daypart: z.string().max(40).optional(),
        count: z.number().int().min(0).max(99), start: TIME.optional() })).max(200).optional(),
      notes: z.string().max(2000).optional(), saveAsDefault: z.boolean().optional(), confirm: confirmArg,
    },
    role: 'manager', can, write: true, confirm: true, consent: 'drafts', idempotent: true,
    async handler(user, args, ctx) {
      const { look, ws } = await weekOf(args, ctx);
      const cur = await ctx.read('schedulePlan.inputs.get', { weekStart: ws });
      const overrides = {};
      for (const p of args.pars || []) {
        const job = findPosition(look, p.position);
        const date = resolveDate(p.date, ctx.today());
        const hits = cur.slots.filter((s) => s.date === date && s.jobCodeId === job.id && !s.eventId && (!p.room || sameArea(s.room, p.room)) && (!p.daypart || s.daypart.toLowerCase() === p.daypart.toLowerCase()));
        const daypart = p.daypart ? (cur.dayparts.find((d) => d.name.toLowerCase() === p.daypart.toLowerCase())?.name) : hits[0]?.daypart || cur.dayparts[0]?.name;
        if (!daypart) throw new AppError(400, `Unknown daypart “${p.daypart}”. Dayparts: ${cur.dayparts.map((d) => d.name).join(', ')}`);
        const room = p.room ? (cur.rooms.find((r) => sameArea(r, p.room)) || p.room) : hits[0]?.room || '';
        overrides[hits[0] && (!p.room || sameArea(hits[0].room, room)) && hits[0].daypart === daypart ? hits[0].key : [date, room, job.id, daypart].join('|')] = { count: p.count, ...(p.start ? { start: p.start } : {}) };
      }
      const r = await ctx.write('schedulePlan.inputs.save', { weekStart: ws, overrides, ...(args.notes !== undefined ? { notes: args.notes } : {}), saveAsDefault: !!args.saveAsDefault });
      return { summary: `Saved ${Object.keys(overrides).length} pars for the week of ${ws}${args.saveAsDefault ? ' and made them the default' : ''}.`, data: { week: ws, needed: r.slots.reduce((t, s) => t + s.need, 0) } };
    },
  }),
  defineTool({
    name: 'draft_week_schedule',
    title: 'Draft the week',
    description: 'Draft a week\'s schedule from its pars, availability, time off, rules, events and forecast: AI when it\'s available (else rule-based). '
      + 'Every proposal is checked against hard constraints and gaps are refilled; the answer is a PREVIEW with a runId — nothing is on the schedule. '
      + 'instruction: an optional request for this run ("fewer doubles"). rulesOnly: skip the AI.',
    input: { week: weekArg, instruction: z.string().max(500).optional(), rulesOnly: z.boolean().optional(), replaceMyDrafts: z.boolean().optional().describe('Draft as if my unpublished drafts that week were removed') },
    role: 'manager', can, write: true, consent: 'drafts', idempotent: false,
    async handler(user, args, ctx) {
      const { look, ws } = await weekOf(args, ctx);
      const a = { weekStart: ws, instruction: args.instruction || '', drafts: args.replaceMyDrafts ? 'replace' : 'keep', mode: args.rulesOnly ? 'rules' : 'ai', fallback: true };
      const out = ctx.draftWeek ? await ctx.draftWeek(a) : { preview: await ctx.write('schedulePlan.draft', a) };
      if (!out.preview) throw new AppError(503, out.aiUnavailable?.message || 'The draft couldn’t be made');
      const p = out.preview;
      return { summary: `Draft ${p.id}: ${p.totals.shifts} shifts, ${p.totals.gaps} still missing${out.aiUnavailable ? ` (rule-based: ${out.aiUnavailable.message})` : ''}.`, data: previewOut(p, look) };
    },
  }),
  defineTool({
    name: 'apply_week_draft',
    title: 'Apply a draft',
    description: 'Add a draft preview\'s shifts to the schedule as UNPUBLISHED drafts tagged with the run (never publishes, never changes a published shift). '
      + 'replaceMyDrafts removes my other unpublished drafts that week first. Ask the user first; confirm: true applies. Publishing stays the manager\'s normal Publish.',
    input: { runId: z.string().min(3).max(60), replaceMyDrafts: z.boolean().optional(), confirm: confirmArg },
    role: 'manager', can, write: true, confirm: true, consent: 'drafts', idempotent: false,
    async handler(user, args, ctx) {
      const r = await ctx.write('schedulePlan.apply', { runId: args.runId, drafts: args.replaceMyDrafts ? 'replace' : 'keep' });
      return { summary: `Added ${r.created} draft shifts${r.removed ? ` (removed ${r.removed} earlier drafts)` : ''}${r.skipped ? `; ${r.skipped} no longer fit and were skipped` : ''}. Review and publish from the schedule.`, data: { runId: r.runId, created: r.created, removed: r.removed, skipped: r.skipped } };
    },
  }),
];
