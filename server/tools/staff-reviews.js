// Staff performance reviews (core/perf-reviews.js), for managers only: employees never get these tools, and the RPCs
// behind them refuse anyone without the reviewsView / reviewsEdit role features anyway.
//   get_reviews   a cycle's reviews: who's done, drafts, overdue, scores by section; or one person's reviews
//   draft_review  start (or update) a DRAFT review with scores and comments. Previews first; confirm: true saves the
//                 draft. It never finalizes: a manager does that in ShiftBoard after checking every score.
import { z } from 'zod';
import { defineTool } from './registry.js';
import { lookupOf, findPerson, confirmArg } from './helpers.js';
import { AppError } from '../../core/service.js';
import { roleAllows } from '../../core/role-features.js';
import { atLeast } from '../../core/roles.js';
import { scoreReview, labelIn } from '../../core/perf-reviews.js';

const canView = (user, info) => atLeast(user, 'supervisor') && roleAllows(user, info.settings || {}).reviewsView === true;
const canEdit = (user, info) => canView(user, info) && roleAllows(user, info.settings || {}).reviewsEdit === true;

const findCycle = (cycles, q) => {
  if (!q) return null;
  const k = String(q).toLowerCase();
  return cycles.find((c) => c.id === q || c.key === q) || cycles.find((c) => labelIn(c.label, 'en').toLowerCase().includes(k) || labelIn(c.label, 'es').toLowerCase().includes(k)) || null;
};

export default [
  defineTool({
    name: 'get_reviews',
    title: 'Staff reviews',
    description: 'Managers: staff performance reviews. Without a person: a review cycle (quarterly, mid-season, end-of-season or custom) with who is done, '
      + 'drafts, overdue, completion and average scores by section and position. With a person: their reviews with section averages, points and the overall '
      + 'score (1–5). Reviews are confidential: never share another person\'s review with staff.',
    input: {
      cycle: z.string().max(80).optional().describe('The cycle\'s name or id (default: the current one)'),
      person: z.string().max(80).optional().describe('A person\'s name or id: list their reviews'),
    },
    can: canView, consent: 'read',
    async handler(user, args, ctx) {
      const cfg = await ctx.read('staffReviews.config.get', {});
      const cycle = findCycle(cfg.cycles, args.cycle);
      if (args.cycle && !cycle) throw new AppError(404, 'Cycle not found');
      if (args.person) {
        const look = await lookupOf(ctx);
        const who = findPerson(look, args.person);
        const list = await ctx.read('staffReviews.list', { userId: who.id, ...(cycle ? { cycleId: cycle.id } : {}) });
        const out = [];
        for (const r of list) {
          const full = await ctx.read('staffReviews.get', { id: r.id });
          out.push({ cycle: labelIn(r.cycle?.label, 'en'), status: r.status, overall: full.score.overall, points: `${full.score.points}/${full.score.maxPoints}`,
            sections: full.sections.map((s, i) => ({ section: s.title.en, average: full.score.sections[i].avg, weight: s.weight })), reviewer: r.reviewer, finalizedAt: r.finalizedAt, signed: !!r.ack });
        }
        return { summary: `${who.name}: ${out.length} review(s). Confidential.`, data: { person: who.name, reviews: out } };
      }
      const o = await ctx.read('staffReviews.overview.get', cycle ? { cycleId: cycle.id } : {});
      if (!o.cycle) return { summary: 'No review cycles yet. A manager adds one in Staff reviews.', data: { cycles: [] } };
      const c = o.cycles.find((x) => x.id === o.cycle.id);
      const sec = Object.fromEntries(o.sections.map((s) => [s.id, s.title.en]));
      return {
        summary: `${labelIn(o.cycle.label, 'en')} (${o.cycle.start}–${o.cycle.end}, due ${o.cycle.due}): ${c?.done ?? 0} of ${c?.people ?? 0} finalized (${c?.pct ?? 0}%)${c?.overdue ? ', overdue' : ''}.`,
        data: {
          cycle: { name: labelIn(o.cycle.label, 'en'), start: o.cycle.start, end: o.cycle.end, due: o.cycle.due },
          cycles: o.cycles.map((x) => ({ name: labelIn(x.label, 'en'), due: x.due, done: x.done, people: x.people, pct: x.pct, overdue: x.overdue })),
          people: o.rows.map((r) => ({ name: r.name, status: r.status, overdue: r.overdue, overall: r.overall, signed: r.acknowledged })),
          bySection: o.bySection.map((s) => ({ section: sec[s.id] || s.title.en, average: s.avg, reviews: s.count })),
          overall: o.overall,
        },
      };
    },
  }),
  defineTool({
    name: 'draft_review',
    title: 'Draft a staff review',
    description: 'Managers: start or update a DRAFT performance review for one person in a cycle, with scores 1–5 per question and comments. '
      + 'First call WITHOUT confirm: nothing is saved; you get the questions (with ids), the facts for the period, and what the draft would look like '
      + '(section averages, points, overall). Ask the user, then call again with confirm: true to save the draft. This never finalizes or shares a review: '
      + 'the manager checks every score and finalizes it in ShiftBoard.',
    input: {
      person: z.string().min(1).max(80).describe('Their name or id'),
      cycle: z.string().max(80).optional().describe('The cycle\'s name or id (default: the current one)'),
      scores: z.record(z.string(), z.number().int().min(1).max(5)).optional().describe('Question id → score 1–5'),
      comments: z.record(z.string(), z.string().max(2000)).optional().describe('Section id → comment'),
      overallComment: z.string().max(2000).optional(),
      confirm: confirmArg,
    },
    write: true, preview: true, idempotent: true, can: canEdit, consent: 'staffReviews',
    async handler(user, args, ctx) {
      const look = await lookupOf(ctx);
      const who = findPerson(look, args.person);
      const cfg = await ctx.read('staffReviews.config.get', {});
      const today = ctx.today();
      const cycle = findCycle(cfg.cycles, args.cycle) || (!args.cycle ? cfg.cycles.find((c) => c.start <= today && c.due >= today) || cfg.cycles[0] : null);
      if (!cycle) throw new AppError(404, args.cycle ? 'Cycle not found' : 'No review cycles yet. A manager adds one in Staff reviews.');
      const existing = (await ctx.read('staffReviews.list', { userId: who.id, cycleId: cycle.id }))[0];
      if (existing?.status === 'final') throw new AppError(409, 'This review is finalized and locked');
      const current = existing ? await ctx.read('staffReviews.get', { id: existing.id }) : null;
      const sections = current?.sections || cfg.sections;
      const answers = { ...(current?.answers || {}), ...(args.scores || {}) };
      const score = scoreReview(sections, answers);
      const shape = sections.map((s, i) => ({ id: s.id, section: s.title.en, weight: s.weight, average: score.sections[i].avg, points: score.sections[i].points,
        questions: s.questions.map((q) => ({ id: q.id, question: q.text.en, score: answers[q.id] ?? null })) }));
      if (args.confirm !== true) {
        const facts = current?.facts || await ctx.read('staffReviews.facts.get', { userId: who.id, start: cycle.start, end: cycle.end });
        return { summary: `Preview only, nothing saved: ${who.name}, ${labelIn(cycle.label, 'en')}: ${score.answered}/${score.count} answered, overall ${score.overall ?? '—'}. Ask the user; call again with confirm: true to save the draft (it stays a draft).`,
          data: { person: who.name, cycle: labelIn(cycle.label, 'en'), sections: shape, points: `${score.points}/${score.maxPoints}`, overall: score.overall, facts } };
      }
      const draft = existing ? current : await ctx.write('staffReviews.start', { userId: who.id, cycleId: cycle.id });
      const saved = await ctx.write('staffReviews.save', { id: draft.id, answers: args.scores || {}, ...(args.comments ? { comments: { ...(draft.comments || {}), ...args.comments } } : {}),
        ...(args.overallComment !== undefined ? { overallComment: args.overallComment } : {}) });
      return { summary: `Draft saved for ${who.name} (${labelIn(cycle.label, 'en')}): ${saved.score.answered}/${saved.score.count} answered, overall ${saved.score.overall ?? '—'}. It is NOT finalized; a manager finalizes it in ShiftBoard → Staff reviews.`,
        data: { id: saved.id, status: saved.status, overall: saved.score.overall, points: `${saved.score.points}/${saved.score.maxPoints}` } };
    },
  }),
];
