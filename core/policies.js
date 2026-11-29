// The AI policy builder (core/learning.js): an admin picks a topic (uniform, call-outs, time off, employee discount,
// drinking as a patron, or their own), answers the AI's questions in a chat (server/learning-ai/ asks it), and gets a
// draft in English and Spanish to edit. Every change is a version (restore any). Publishing puts it in the employee
// manual (a page in "Policies") that everyone has to sign (core/signoffs.js); publishing a new version asks again.
//
// Collection policyDrafts:
//   { id, topic, title: { en, es }, messages: [{ role: 'admin'|'ai', text, at }], questions: [text] (the AI's latest),
//     body: { en, es }, version, versions: [{ v, title, body, at, by, via: 'ai'|'edit'|'restore' }],
//     status: draft|published, pageId, publishedVersion, publishedAt, dueDays, createdAt, createdBy, updatedAt }
//
// Sent to the AI (packageFor): the topic and its checklist, the conversation and the current English draft, with any
// staff name, email or phone number replaced (core/learning-util.js redact). Never anyone's id, nor the restaurant's
// people, schedule or pay.
import { uid } from './store.js';
import { text, para, has, AI_MISSING } from './learning-util.js';
import { DEFAULT_DUE_DAYS } from './signoffs.js';

export const POLICY_COL = 'policyDrafts';
export const LIMITS = Object.freeze({ message: 2000, body: 30000, title: 120, messages: 60, versions: 40, sentMessages: 20, sentBody: 12000 });

/**
 * The topics, with what a good policy covers (the AI's checklist) and the first questions the builder asks (no AI call
 * needed to start). key 'custom' is the admin's own topic.
 */
export const POLICY_TOPICS = [
  { key: 'uniform', title: { en: 'Uniform & appearance', es: 'Uniforme y presentación' },
    covers: 'what to wear by position (front and back of house), shoes, aprons, name tags, hair, jewelry and piercings, tattoos, hygiene, who provides and cleans uniforms, what happens when someone arrives out of uniform',
    ask: { en: 'Let’s write your uniform policy. What does each position wear (for example servers, bartenders, hosts, kitchen)? Who provides the uniform, and are there rules on shoes, hair, jewelry or tattoos?',
      es: 'Escribamos tu política de uniforme. ¿Qué usa cada puesto (por ejemplo meseros, bartenders, hosts, cocina)? ¿Quién da el uniforme y hay reglas sobre zapatos, cabello, joyería o tatuajes?' } },
  { key: 'callOut', title: { en: 'Calling out (sick or late)', es: 'Avisar ausencias (enfermedad o retraso)' },
    covers: 'how far ahead to call out, who to contact and how (call vs text, the manager on duty), finding a cover, what counts as a no-call/no-show, being late, doctor notes, consequences, paid sick leave where the law requires it',
    ask: { en: 'Let’s write your call-out procedure. How much notice do you need, and should people call or text (and whom: the manager on duty)? Do they have to find their own cover? What happens after a no-call/no-show?',
      es: 'Escribamos tu procedimiento para avisar ausencias. ¿Con cuánta anticipación deben avisar y deben llamar o mandar mensaje (¿a quién?: al gerente en turno)? ¿Tienen que buscar quién los cubra? ¿Qué pasa si alguien falta sin avisar?' } },
  { key: 'timeOff', title: { en: 'Requesting time off', es: 'Solicitar días libres' },
    covers: 'how to request (in the app), how far ahead, blackout dates and busy seasons, how many people can be off at once, approval and who decides, changes and cancellations, vacation or PTO if any',
    ask: { en: 'Let’s write your time-off procedure. How far ahead should people ask, and are there blackout dates (holidays, big events)? How many people can be off at once, and who approves?',
      es: 'Escribamos tu procedimiento de días libres. ¿Con cuánta anticipación deben pedirlos y hay fechas bloqueadas (días festivos, eventos grandes)? ¿Cuántas personas pueden faltar a la vez y quién aprueba?' } },
  { key: 'discount', title: { en: 'Employee discount & shift meals', es: 'Descuento de empleado y comida del turno' },
    covers: 'the discount amount, when it applies (on shift, off shift, guests of employees), shift meals, what is excluded (alcohol, specials), how to ring it in, manager approval, misuse',
    ask: { en: 'Let’s write your employee discount policy. What’s the discount, and does it apply on shift, off shift and to friends or family? Is there a shift meal? Anything excluded, like alcohol?',
      es: 'Escribamos tu política de descuento para empleados. ¿Cuál es el descuento y aplica en turno, fuera de turno y para amigos o familia? ¿Hay comida del turno? ¿Hay algo excluido, como el alcohol?' } },
  { key: 'drinking', title: { en: 'Drinking as a guest', es: 'Consumo de alcohol como cliente' },
    covers: 'whether staff may drink at the restaurant off shift, waiting time after a shift, uniform off, where they may sit, limits, never on shift, the shift drink if any, discount on alcohol, behavior, driving home safely, the law on serving staff',
    ask: { en: 'Let’s write your policy on staff drinking as guests. Can people drink here when they’re off? Do they have to wait after a shift or change out of uniform? Is there a shift drink? Any limits or areas that are off limits?',
      es: 'Escribamos tu política sobre el personal que consume alcohol como cliente. ¿Pueden tomar aquí cuando no están trabajando? ¿Tienen que esperar después del turno o quitarse el uniforme? ¿Hay bebida del turno? ¿Hay límites o áreas prohibidas?' } },
  { key: 'custom', title: { en: 'Another policy', es: 'Otra política' }, covers: 'whatever the admin describes',
    ask: { en: 'What policy would you like to write? Tell me what it’s about and the rules you already have in mind.',
      es: '¿Qué política quieres escribir? Dime de qué trata y las reglas que ya tienes en mente.' } },
];
const TOPIC = Object.fromEntries(POLICY_TOPICS.map((t) => [t.key, t]));

export function policyApi(c) {
  const { store, fail, needAuth, can, iso } = c;
  const needBuilder = (a) => { needAuth(a); if (!can(a, 'policyBuilder')) fail(403, 'Your role doesn’t include this'); };
  const byId = (id) => { const d = store.get(POLICY_COL, String(id || '')); if (!d) fail(404, 'Policy not found'); return d; };
  const cleanTitle = (t, cur = {}) => ({ en: text(t?.en ?? cur.en, LIMITS.title), es: text(t?.es ?? cur.es, LIMITS.title) });
  const cleanBody = (b, cur = {}) => ({ en: para(b?.en ?? cur.en, LIMITS.body), es: para(b?.es ?? cur.es, LIMITS.body) });

  function view(d, actor) {
    const page = d.pageId ? store.get('manualPages', d.pageId) : null;
    const sign = page?.signoff?.required ? (() => {
      const signers = c.signers();
      const signed = signers.filter((u) => c.signoffs.currentSig(page, u.id)).length;
      return { signed, total: signers.length, due: c.signoffs.dueOf(page) };
    })() : null;
    const t = TOPIC[d.topic] || TOPIC.custom;
    return {
      id: d.id, topic: d.topic, topicTitle: t.title, title: d.title, body: d.body, messages: d.messages, questions: d.questions || [],
      version: d.version || 0, versions: (d.versions || []).map(({ v, at, by, via, title }) => ({ v, at, by: c.nameOf(by), via, title })),
      status: d.status, pageId: page ? page.id : null, publishedVersion: d.publishedVersion || null, publishedAt: d.publishedAt || null,
      changedSincePublish: !!d.publishedVersion && d.publishedVersion !== d.version, dueDays: d.dueDays ?? DEFAULT_DUE_DAYS, sign,
      createdAt: d.createdAt, updatedAt: d.updatedAt, createdBy: c.nameOf(d.createdBy), lang: c.lang(actor),
    };
  }
  /** A new version when the title or text changed (the list keeps the last LIMITS.versions). */
  function versioned(d, title, body, via, actor) {
    const same = title.en === (d.title?.en || '') && title.es === (d.title?.es || '') && body.en === (d.body?.en || '') && body.es === (d.body?.es || '');
    if (same) return { title, body };
    const v = (d.version || 0) + 1;
    const versions = [...(d.versions || []), { v, title, body, at: iso(), by: actor.id, via }].slice(-LIMITS.versions);
    return { title, body, version: v, versions };
  }

  /** What the AI gets for one chat turn: no people, no ids. */
  function packageFor(actor, { id, message } = {}) {
    needBuilder(actor);
    const d = byId(id);
    const msg = para(message, LIMITS.message);
    if (!msg) fail(400, 'Write a message');
    const scrub = c.scrubber();
    const t = TOPIC[d.topic] || TOPIC.custom;
    const pkg = {
      topic: t.key === 'custom' ? text(d.title?.en, LIMITS.title) || 'custom' : t.title.en,
      covers: t.covers,
      lang: c.lang(actor),
      conversation: (d.messages || []).slice(-LIMITS.sentMessages).map((m) => ({ role: m.role === 'ai' ? 'assistant' : 'admin', text: scrub(m.text) })),
      draft: { title: scrub(d.title?.en || ''), text: scrub(para(d.body?.en, LIMITS.sentBody)) },
      message: scrub(msg),
    };
    return { pkg, lang: pkg.lang };
  }

  const methods = {
    'policies.list': (actor) => {
      needBuilder(actor);
      return {
        topics: POLICY_TOPICS.map(({ key, title }) => ({ key, title })),
        policies: store.list(POLICY_COL).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map((d) => {
          const v = view(d, actor);
          return { id: v.id, topic: v.topic, topicTitle: v.topicTitle, title: v.title, status: v.status, version: v.version, publishedVersion: v.publishedVersion,
            changedSincePublish: v.changedSincePublish, updatedAt: v.updatedAt, sign: v.sign, pageId: v.pageId };
        }),
      };
    },
    'policies.get': (actor, { id } = {}) => {
      needBuilder(actor);
      return view(byId(id), actor);
    },
    // Start a policy on a topic: the builder's first questions come with it.
    'policies.start': (actor, { topic, title } = {}) => {
      needBuilder(actor);
      const t = TOPIC[topic];
      if (!t) fail(400, 'Pick a topic');
      const l = c.lang(actor);
      const own = text(title, LIMITS.title);
      const d = store.insert(POLICY_COL, {
        id: uid('pol'), topic: t.key, title: { en: own || (t.key === 'custom' ? '' : t.title.en), es: own ? '' : t.key === 'custom' ? '' : t.title.es },
        messages: [{ role: 'ai', text: t.ask[l] || t.ask.en, at: iso() }], questions: [], body: { en: '', es: '' }, version: 0, versions: [],
        status: 'draft', pageId: null, publishedVersion: null, dueDays: DEFAULT_DUE_DAYS, createdAt: iso(), createdBy: actor.id, updatedAt: iso(),
      });
      return view(d, actor);
    },
    // One chat turn (server/learning-ai/ asks the AI, then calls this with learningInput.policy).
    'policies.chat': (actor, { id, message } = {}) => {
      const prep = packageFor(actor, { id, message });
      const input = c.learningInput?.policy;
      if (!input) fail(503, AI_MISSING);
      const d = byId(id);
      const reply = para(input.reply, 4000) || (prep.lang === 'es' ? 'Listo.' : 'Done.');
      const questions = (Array.isArray(input.questions) ? input.questions : []).map((q) => text(q, 300)).filter(Boolean).slice(0, 5);
      const messages = [...(d.messages || []), { role: 'admin', text: para(message, LIMITS.message), at: iso() },
        { role: 'ai', text: reply, at: iso(), ...(questions.length ? { questions } : {}) }].slice(-LIMITS.messages);
      const patch = { messages, questions, updatedAt: iso() };
      if (has(input.policy_en)) {
        const title = cleanTitle({ en: has(input.title_en) ? input.title_en : d.title?.en, es: has(input.title_es) ? input.title_es : d.title?.es });
        const body = cleanBody({ en: input.policy_en, es: has(input.policy_es) ? input.policy_es : d.body?.es });
        Object.assign(patch, versioned(d, title, body, 'ai', actor));
      }
      return view(store.update(POLICY_COL, d.id, patch), actor);
    },
    // The admin's own edits (a new version when anything changed).
    'policies.save': (actor, { id, title, body, dueDays } = {}) => {
      needBuilder(actor);
      const d = byId(id);
      const t = cleanTitle(title, d.title);
      const b = cleanBody(body, d.body);
      const days = dueDays === undefined ? d.dueDays : Math.round(Number(dueDays));
      if (!(days >= 0 && days <= 90)) fail(400, 'Pick 0 to 90 days to sign');
      return view(store.update(POLICY_COL, d.id, { ...versioned(d, t, b, 'edit', actor), dueDays: days, updatedAt: iso() }), actor);
    },
    // Back to an earlier version (as a new version, so nothing is lost).
    'policies.restore': (actor, { id, v } = {}) => {
      needBuilder(actor);
      const d = byId(id);
      const old = (d.versions || []).find((x) => x.v === Number(v));
      if (!old) fail(404, 'Version not found');
      return view(store.update(POLICY_COL, d.id, { ...versioned(d, cleanTitle(old.title), cleanBody(old.body), 'restore', actor), updatedAt: iso() }), actor);
    },
    // Into the employee manual (section "Policies"), and everyone signs. A new version asks everyone again.
    'policies.publish': (actor, { id, requireSignature = true } = {}) => {
      needBuilder(actor);
      const d = byId(id);
      if (!has(d.title?.en)) fail(400, 'Give the policy a title');
      if (!has(d.body?.en)) fail(400, 'The policy has no text yet');
      let page = d.pageId ? store.get('manualPages', d.pageId) : null;
      const before = page ? { version: page.version || 1, ackVersion: page.ackVersion || 1 } : null;
      let sectionId = page?.sectionId;
      if (!sectionId) {
        const sec = store.list('manualSections').find((s) => /^(policies|pol[ií]ticas)$/i.test(String(s.title).trim()))
          || c.api['manual.saveSection'](actor, { title: 'Policies', es: { title: 'Políticas' } });
        sectionId = sec.id;
      }
      const saved = c.api['manual.savePage'](actor, { ...(page ? { id: page.id } : {}), sectionId, title: d.title.en, body: d.body.en, es: { title: d.title.es || '', body: d.body.es || '' } });
      page = store.get('manualPages', saved.id);
      const changed = !before || page.version !== before.version;
      if (changed) page = store.update('manualPages', page.id, { ackVersion: page.version || 1, policyId: d.id });
      else if (page.policyId !== d.id) page = store.update('manualPages', page.id, { policyId: d.id });
      const was = !!page.signoff?.required;
      if (requireSignature) page = c.signoffs.setRequired(page, { required: true, dueDays: d.dueDays ?? DEFAULT_DUE_DAYS, since: changed || !was ? iso() : page.signoff.since });
      else if (was) page = c.signoffs.setRequired(page, { required: false, dueDays: d.dueDays ?? DEFAULT_DUE_DAYS });
      const told = requireSignature && (changed || !was) ? c.signoffs.announce(page, actor, { updated: !!before && changed }) : 0;
      const out = store.update(POLICY_COL, d.id, { status: 'published', pageId: page.id, publishedVersion: d.version || 0, publishedAt: iso(), updatedAt: iso() });
      return { ...view(out, actor), told };
    },
    // Delete the builder's draft. A published page stays in the manual (delete it there).
    'policies.delete': (actor, { id } = {}) => {
      needBuilder(actor);
      byId(id);
      store.remove(POLICY_COL, String(id));
      return { ok: true };
    },
  };

  return { methods, packageFor };
}
