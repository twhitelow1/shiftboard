// Draft with AI, the server side: the model call between core/schedule-plan.js's package and its validator.
//
//   POST /api/rpc/schedulePlan.estimate     { weekStart, instruction? }  what a run would cost, and whether the AI can run
//   POST /api/rpc/schedulePlan.draft        { weekStart, mode: 'ai' | 'rules', instruction?, drafts?, fallback? }
//   POST /api/rpc/schedulePlan.rules.save   { rules: [{ id?, text }] }  new or changed texts are read by the AI first
//   GET  /api/cron/schedule-draft           Vercel Cron, daily (Authorization: Bearer <CRON_SECRET>): the weekly auto-draft
//
// The AI never writes: it answers a JSON plan (structured output), and core/schedule-plan.js validates it, repairs it with
// the greedy filler and stores a preview; a manager applies it as unpublished drafts. Every call goes through
// server/ai/ (aiFor): metered under the purpose 'schedule_draft', against the restaurant's monthly AI cap, plus the
// optional drafting cap in Settings → Scheduling rules. No key, a cap reached, or the AI down: the answer says so and
// offers the rule-based draft (the same pipeline with the filler only), or drafts that way when asked to (fallback).
//
// The planning model is SCHEDULE_AI_MODEL (default below), with adaptive thinking, streaming and medium effort. If the
// restaurant's key can't use it (not found / not allowed), the run falls back to ShiftBoard's default model.
// Only this restaurant's data is ever sent, with short ids; no phone, email, or pay unless the manager can see labor cost.
import { createService, AppError } from '../../core/service.js';
import { aiFor, AiUnavailable, MODEL, costUsd } from '../ai/index.js';
import { monthMeter, monthOf } from '../ai/usage.js';
import { uid } from '../../core/store.js';
import { cronAuthorized } from '../toast-routes.js';
import { DRAFT_SYSTEM, DRAFT_SCHEMA, RULES_SYSTEM, RULES_SCHEMA, draftMessage, rulesMessage } from './prompt.js';

export const PURPOSE = 'schedule_draft';
export const DEFAULT_PLAN_MODEL = 'claude-opus-5-5';
export const SCHEDULE_AI_METHODS = new Set(['schedulePlan.estimate', 'schedulePlan.draft', 'schedulePlan.rules.save']);
const CHUNK_CHARS = 90_000; // a package bigger than this is drafted room by room (calls in parallel)
const MODEL_REFUSED = new Set(['not_found', 'permission', 'bad_request']);

const MSG = {
  en: {
    draft_cap: 'This month’s AI drafting allowance (${cap}) is used up. You can still make a rule-based draft, or raise the cap in Settings → Scheduling rules.',
    refusal: 'The AI couldn’t draft this week. You can make a rule-based draft instead.',
    unreadable: 'The AI’s answer couldn’t be read. You can try again or make a rule-based draft.',
  },
  es: {
    draft_cap: 'Ya se usó la asignación de IA para borradores de este mes (${cap}). Puedes hacer un borrador por reglas o subir el límite en Configuración → Reglas de horario.',
    refusal: 'La IA no pudo hacer el borrador de esta semana. Puedes hacer un borrador por reglas.',
    unreadable: 'No se pudo leer la respuesta de la IA. Inténtalo de nuevo o haz un borrador por reglas.',
  },
};
const say = (key, lang, p = {}) => (MSG[lang === 'es' ? 'es' : 'en'][key] || key).replace(/\$\{(\w+)\}/g, (m, k) => (k in p ? String(p[k]) : m));

/** Roughly how many tokens a text is (3.2 characters a token for this JSON). */
export const tokensFor = (s) => Math.ceil(String(s).length / 3.2);

/** What one draft would cost: input = system + package; output = the assignments, the days, and thinking. */
export function estimateRun(pkg, model, { chunks = 1 } = {}) {
  const input = tokensFor(DRAFT_SYSTEM) * chunks + tokensFor(JSON.stringify(DRAFT_SCHEMA)) * chunks + tokensFor(draftMessage(pkg));
  const need = (pkg.slots || []).reduce((t, s) => t + (s.need || 0), 0);
  const output = need * 45 + 7 * 60 + 6000 * chunks; // ~45 tokens per assignment, a sentence a day, medium-effort thinking
  return { model, inputTokens: input, outputTokens: output, usd: Math.round(costUsd({ inputTokens: input, outputTokens: output }, model) * 100) / 100 };
}

/** Split a big package by room: each part gets that room's slots and the people who hold one of its positions. */
export function chunkPackage(pkg) {
  if (JSON.stringify(pkg).length <= CHUNK_CHARS) return [pkg];
  const rooms = [...new Set(pkg.slots.map((s) => s.room))];
  return rooms.map((room) => {
    const slots = pkg.slots.filter((s) => s.room === room);
    const jobs = new Set(slots.map((s) => s.job));
    const staff = pkg.staff.filter((p) => p.pos.some((x) => jobs.has(x[0])));
    const ids = new Set(staff.map((p) => p.id));
    return { ...pkg, slots, staff, positions: pkg.positions.filter((p) => jobs.has(p[0])), lastWeek: pkg.lastWeek.filter((l) => ids.has(l.split(' ')[0])), part: `room ${room}` };
  }).filter((p) => p.slots.length);
}

/** Parse the model's JSON answer (structured output: the text is the JSON). */
function parsePlan(res) {
  if (res.stopReason === 'refusal') return { error: 'refusal' };
  try {
    const j = JSON.parse(res.text);
    if (!j || !Array.isArray(j.assignments)) return { error: 'unreadable' };
    return { plan: j };
  } catch { return { error: 'unreadable' }; }
}

/**
 * @param o { db, env, tenant, now, aiClient (tests: ({ apiKey }) => client) }
 */
export function createScheduleAi({ db, env = {}, tenant = null, now = () => Date.now(), aiClient = null }) {
  const planModel = String(env.SCHEDULE_AI_MODEL || DEFAULT_PLAN_MODEL).trim() || DEFAULT_PLAN_MODEL;
  const ai = (lang) => aiFor({ db, tenant, env, now, lang, ...(aiClient ? { client: aiClient({ apiKey: env.ANTHROPIC_OWN_API_KEY || env.ANTHROPIC_API_KEY }) } : {}) });
  const actorOf = (store, caller) => {
    const a = store.get('users', caller.id);
    if (!a || a.active === false) throw new AppError(401, 'Please sign in');
    return a;
  };
  const svc = (store, opts, extra = {}) => createService(store, { ...opts, ...extra });
  const read = (caller, opts, fn) => db.run((store) => { const s = svc(store, opts); return fn(s, actorOf(store, caller), store); });
  const write = (caller, opts, extra, fn) => db.run((store) => { const s = svc(store, opts, extra); return fn(s, actorOf(store, caller), store); }, { write: true, ...(opts.onCommit ? { onCommit: opts.onCommit } : {}) });

  /** Can the AI draft right now? { available, reason?, message?, model, capUsd, usedUsd, draftCapUsd, draftUsedUsd }. */
  function status(lang, draftCapUsd) {
    const a = ai(lang);
    const m = monthMeter(db.store, monthOf(now()));
    const draftUsed = Number(m.purposes?.[PURPOSE] || 0);
    const base = { model: planModel, capUsd: a.capUsd, usedUsd: a.usage().usedUsd, draftCapUsd: draftCapUsd ?? null, draftUsedUsd: Math.round(draftUsed * 100) / 100, billedTo: a.billedTo };
    if (!a.available) return { ...base, available: false, reason: a.reason, message: new AiUnavailable(a.reason, { lang }).message };
    if (draftCapUsd != null && draftUsed >= draftCapUsd) return { ...base, available: false, reason: 'draft_cap', message: say('draft_cap', lang, { cap: `$${Number(draftCapUsd).toFixed(2)}` }) };
    return { ...base, available: true };
  }

  async function estimate(caller, args = {}, opts = {}) {
    const prep = await read(caller, opts, (s, actor) => ({ ...s.schedulePlan.package(actor, args), lang: s.langOf(actor) }));
    const chunks = chunkPackage(prep.pkg).length;
    return { ...estimateRun(prep.pkg, planModel, { chunks }), chunks, counts: prep.counts, ai: status(prep.lang, prep.draftCapUsd) };
  }

  /** The rule-based draft (and the fallback): core's own schedulePlan.draft. */
  const rulesDraft = (caller, args, opts, meta = {}) => write(caller, opts, { planInput: { proposal: null, meta } }, (s, actor) => ({ preview: s.call(actor, 'schedulePlan.draft', { weekStart: args.weekStart, instruction: args.instruction || '', drafts: args.drafts || 'keep' }) }));

  /** One model call for a package part, falling back to the default model if the planning model isn't allowed. */
  async function callModel(a, pkg, user) {
    const base = { purpose: PURPOSE, system: DRAFT_SYSTEM, messages: [{ role: 'user', content: draftMessage(pkg) }], maxTokens: 32_000, user,
      effort: 'medium', thinking: { type: 'adaptive' }, format: { type: 'json_schema', schema: DRAFT_SCHEMA }, timeoutMs: 240_000 };
    try {
      return { res: await a.stream({ ...base, model: planModel }, {}), model: planModel };
    } catch (e) {
      if (!(e instanceof AiUnavailable) || !MODEL_REFUSED.has(e.code) || planModel === MODEL) throw e;
      return { res: await a.stream({ ...base, model: MODEL }, {}), model: MODEL, fallbackFrom: planModel };
    }
  }

  async function draft(caller, args = {}, opts = {}) {
    if (args.mode === 'rules') return rulesDraft(caller, args, opts, { auto: !!args.auto });
    const prep = await read(caller, opts, (s, actor) => ({ ...s.schedulePlan.package(actor, args), lang: s.langOf(actor) }));
    const st = status(prep.lang, prep.draftCapUsd);
    const fallback = (reason, message) => (args.fallback
      ? rulesDraft(caller, args, opts, { fallbackReason: reason, auto: !!args.auto }).then((r) => ({ ...r, aiUnavailable: { reason, message } }))
      : { aiUnavailable: { reason, message }, estimate: estimateRun(prep.pkg, planModel) });
    if (!st.available) return fallback(st.reason, st.message);
    if (!prep.counts.need) return rulesDraft(caller, args, opts, { auto: !!args.auto }); // nothing to fill: no call
    const parts = chunkPackage(prep.pkg);
    const est = estimateRun(prep.pkg, planModel, { chunks: parts.length });
    const a = ai(prep.lang);
    let answers;
    try {
      answers = await Promise.all(parts.map((p) => callModel(a, p, caller)));
    } catch (e) {
      if (e instanceof AiUnavailable) return fallback(e.reason, e.message);
      throw e;
    }
    const merged = { assignments: [], gaps: [], days: [], summary: '' };
    const dayText = new Map();
    let cost = 0;
    for (const { res } of answers) {
      cost += res.usage?.costUsd || 0;
      const p = parsePlan(res);
      if (p.error) return fallback(p.error, say(p.error, prep.lang));
      merged.assignments.push(...p.plan.assignments);
      merged.gaps.push(...(p.plan.gaps || []));
      for (const d of p.plan.days || []) dayText.set(d.date, [dayText.get(d.date), d.summary].filter(Boolean).join(' '));
      merged.summary = [merged.summary, p.plan.summary].filter(Boolean).join(' ');
    }
    merged.days = [...dayText].map(([date, summary]) => ({ date, summary }));
    const meta = { model: answers[0].model, fallbackFrom: answers[0].fallbackFrom || '', costUsd: Math.round(cost * 10000) / 10000, estimateUsd: est.usd, chunks: parts.length, auto: !!args.auto };
    return write(caller, opts, { planInput: { proposal: { ...merged, maps: prep.maps }, meta } },
      (s, actor) => ({ preview: s.call(actor, 'schedulePlan.draft', { weekStart: args.weekStart, instruction: args.instruction || '', drafts: args.drafts || 'keep' }) }));
  }

  /** Save the rules: new or changed texts are read by the AI into structured rules first (when it can run). */
  async function saveRules(caller, args = {}, opts = {}) {
    const list = Array.isArray(args.rules) ? args.rules.map((r) => ({ id: r?.id ? String(r.id) : uid('srl'), text: String(r?.text ?? '').trim().slice(0, 300) })).filter((r) => r.text) : null;
    if (!list) throw new AppError(400, 'Send the rules');
    const ctx = await read(caller, opts, (s, actor) => ({ ...s.schedulePlan.ruleContext(actor), lang: s.langOf(actor), cap: s.schedulePlan.config().draftCapUsd }));
    const cur = new Map(ctx.current.map((r) => [r.id, r]));
    const fresh = list.filter((r) => cur.get(r.id)?.text !== r.text);
    const st = status(ctx.lang, ctx.cap);
    let parsed = {};
    let aiNote = null;
    if (fresh.length && st.available) {
      try {
        const res = await ai(ctx.lang).complete({
          purpose: PURPOSE, system: RULES_SYSTEM, user: caller, maxTokens: 8000, effort: 'low', format: { type: 'json_schema', schema: RULES_SCHEMA },
          messages: [{ role: 'user', content: rulesMessage({ rules: fresh, people: ctx.people, positions: ctx.positions, rooms: ctx.rooms, dayparts: ctx.dayparts }) }],
        });
        const j = res.stopReason === 'refusal' ? null : JSON.parse(res.text);
        for (const r of j?.results || []) {
          if (!fresh.some((f) => f.id === r.id)) continue;
          parsed[r.id] = r.status === 'understood' && r.type !== 'none'
            ? { status: 'understood', structured: { type: r.type, hard: r.hard, userIds: r.userIds, jobCodeIds: r.jobCodeIds, rooms: r.rooms, days: r.days, dates: r.dates, dayparts: r.dayparts, hours: r.hours, count: r.count } }
            : { status: 'unclear', question: r.question || r.understood || '' };
        }
      } catch (e) {
        if (!(e instanceof AiUnavailable) && !(e instanceof SyntaxError)) throw e;
        parsed = {};
        aiNote = { reason: e.reason || 'unreadable', message: e instanceof AiUnavailable ? e.message : say('unreadable', ctx.lang) };
      }
    } else if (fresh.length) aiNote = { reason: st.reason, message: st.message };
    const out = await write(caller, opts, { planInput: { parsed } }, (s, actor) => s.call(actor, 'schedulePlan.rules.save', { rules: list }));
    return { ...out, ...(aiNote ? { aiUnavailable: aiNote } : {}) };
  }

  /** The weekly auto-draft for this restaurant, when it's due: drafts (AI, else rules) and tells the managers. Never publishes. */
  async function autoDraft({ opts = {}, budgetMs = null } = {}) {
    await db.sync();
    opts = { ...opts, now: () => new Date(now()) }; // the server's clock decides whether it's due
    const due = await db.run((store) => { const d = createService(store, opts).schedulePlan.autoDue(); return d.due ? { weekStart: d.weekStart, actorId: d.actor.id } : d; });
    if (!due.weekStart) return { skipped: due.reason || 'not due' };
    const caller = { id: due.actorId };
    // A cron run with little time left (the platform shares one function's time between restaurants) drafts by rules.
    const mode = budgetMs != null && budgetMs < 90_000 ? 'rules' : 'ai';
    const out = await draft(caller, { weekStart: due.weekStart, fallback: true, auto: true, mode }, opts);
    const runId = out.preview?.id;
    if (runId) await db.run((store) => createService(store, opts).schedulePlan.autoDone(due.weekStart, runId), { write: true, ...(opts.onCommit ? { onCommit: opts.onCommit } : {}) });
    return { ok: !!runId, weekStart: due.weekStart, runId: runId || null, mode: out.preview?.mode || null };
  }

  return {
    status, estimate, draft, saveRules, autoDraft, planModel,
    /** The RPCs, as server/app.js routes them. */
    rpc(caller, method, args, opts) {
      if (method === 'schedulePlan.estimate') return estimate(caller, args || {}, opts);
      if (method === 'schedulePlan.draft') return draft(caller, args || {}, opts);
      if (method === 'schedulePlan.rules.save') return saveRules(caller, args || {}, opts);
      throw new AppError(404, `Unknown method ${method}`);
    },
  };
}

/** The cron route for one restaurant (the platform runs every restaurant's from server/platform/). */
export function mountScheduleAi(app, { env, scheduleAi, ready }) {
  app.get('/api/cron/schedule-draft', async (req, res) => {
    if (!cronAuthorized(req.get('authorization'), env.CRON_SECRET)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      await ready();
      const result = await scheduleAi.autoDraft();
      res.status(result.ok === false ? 502 : 200).json({ result });
    } catch (e) {
      console.error('Schedule auto-draft failed:', e.message);
      res.status(502).json({ error: 'The auto-draft failed' });
    }
  });
}
