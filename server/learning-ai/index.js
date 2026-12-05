// Learning's AI, the server side: the model call between core's packages and core's own methods.
//
//   POST /api/rpc/quizDrafts.generate  { source, itemIds?, categories?, recipeIds?, pageId?, focus?, title? }  → a quiz draft
//   POST /api/rpc/policies.chat        { id, message }                                                       → the policy, one turn on
//   POST /api/rpc/decks.generate       { source, itemIds?, categories?, recipeIds?, focus?, count?, title? } → a flashcard deck draft
//
// core/quiz-ai.js and core/policies.js build what the AI gets (packageFor: content only, no people, no ids; staff names,
// emails and phone numbers in the text replaced), with the caller's permissions. The AI answers JSON (structured output);
// core validates it and saves a draft (learningInput). Nothing is published by the AI: a manager edits and publishes.
// core/decks.js builds a deck's package the same way (item names, descriptions, ingredients and allergens only).
// Every call goes through server/ai/ (aiFor): metered and capped per restaurant under the purposes 'quiz_generate',
// 'policy_builder' and 'flashcards_generate'. The model is asked outside the write lock. No key, a cap reached, or the AI down: a friendly error.
import { createService, AppError } from '../../core/service.js';
import { QUIZ_PURPOSE, POLICY_PURPOSE } from '../../core/learning.js';
import { DECK_PURPOSE } from '../../core/decks.js';
import { roleRefusal, ROLE_OFF } from '../../core/role-features.js';
import { aiFor, AiUnavailable } from '../ai/index.js';
import { QUIZ_SYSTEM, QUIZ_SCHEMA, quizMessage, POLICY_SYSTEM, POLICY_SCHEMA, policyMessage, DECK_SYSTEM, DECK_SCHEMA, deckMessage } from './prompt.js';

export const LEARNING_AI_METHODS = new Set(['quizDrafts.generate', 'policies.chat', 'decks.generate']);

const MSG = {
  en: { unreadable: 'The AI’s answer couldn’t be read. Try again.', refusal: 'The AI couldn’t help with this one. Try saying it another way.' },
  es: { unreadable: 'No se pudo leer la respuesta de la IA. Inténtalo de nuevo.', refusal: 'La IA no pudo ayudar con esto. Intenta decirlo de otra forma.' },
};
const say = (key, lang) => MSG[lang === 'es' ? 'es' : 'en'][key];

/** @param o { db, env, tenant, now, aiClient (tests: ({ apiKey }) => client) } */
export function createLearningAi({ db, env = {}, tenant = null, now = () => Date.now(), aiClient = null }) {
  const ai = (lang) => aiFor({ db, tenant, env, now, lang, ...(aiClient ? { client: aiClient({ apiKey: env.ANTHROPIC_OWN_API_KEY || env.ANTHROPIC_API_KEY }) } : {}) });
  const actorOf = (store, caller) => {
    const a = store.get('users', caller.id);
    if (!a || a.active === false) throw new AppError(401, 'Please sign in');
    return a;
  };
  // Roles & features first (like createService's call), so a role without Training never reaches the AI.
  const read = (caller, method, opts, fn) => db.run((store) => {
    const s = createService(store, opts);
    const actor = actorOf(store, caller);
    if (roleRefusal(actor, method, s.settings())) throw new AppError(403, ROLE_OFF);
    return fn(s, actor);
  });
  const write = (caller, opts, learningInput, fn) => db.run((store) => fn(createService(store, { ...opts, learningInput }), actorOf(store, caller)),
    { write: true, ...(opts.onCommit ? { onCommit: opts.onCommit } : {}) });

  /** Ask the AI for JSON; AiUnavailable and unreadable answers become friendly errors (AppError). */
  async function ask(lang, caller, { purpose, system, schema, content, maxTokens }) {
    const a = ai(lang);
    if (!a.available) throw new AppError(503, new AiUnavailable(a.reason, { lang }).message);
    let res;
    try {
      res = await a.complete({ purpose, system, messages: [{ role: 'user', content }], maxTokens, user: caller, effort: 'low', format: { type: 'json_schema', schema }, timeoutMs: 120_000 });
    } catch (e) {
      if (e instanceof AiUnavailable) throw new AppError(e.status || 503, e.message);
      throw e;
    }
    if (res.stopReason === 'refusal') throw new AppError(502, say('refusal', lang));
    try {
      const json = JSON.parse(res.text);
      if (!json || typeof json !== 'object') throw new Error('not an object');
      return { json, costUsd: res.usage?.costUsd || 0 };
    } catch {
      throw new AppError(502, say('unreadable', lang));
    }
  }

  async function generateQuiz(caller, args, opts) {
    const prep = await read(caller, 'quizDrafts.generate', opts, (s, actor) => s.learning.quizPackage(actor, args));
    const { json, costUsd } = await ask(prep.lang, caller, { purpose: QUIZ_PURPOSE, system: QUIZ_SYSTEM, schema: QUIZ_SCHEMA, content: quizMessage(prep.pkg), maxTokens: 12_000 });
    return write(caller, opts, { quiz: { ...json, maps: prep.maps, costUsd } }, (s, actor) => s.call(actor, 'quizDrafts.generate', args));
  }

  async function generateDeck(caller, args, opts) {
    const prep = await read(caller, 'decks.generate', opts, (s, actor) => s.decks.deckPackage(actor, args));
    const { json, costUsd } = await ask(prep.lang, caller, { purpose: DECK_PURPOSE, system: DECK_SYSTEM, schema: DECK_SCHEMA, content: deckMessage(prep.pkg), maxTokens: 12_000 });
    return write(caller, opts, { deck: { ...json, maps: prep.maps, costUsd } }, (s, actor) => s.call(actor, 'decks.generate', args));
  }

  async function chatPolicy(caller, args, opts) {
    const prep = await read(caller, 'policies.chat', opts, (s, actor) => s.learning.policyPackage(actor, args));
    const { json } = await ask(prep.lang, caller, { purpose: POLICY_PURPOSE, system: POLICY_SYSTEM, schema: POLICY_SCHEMA, content: policyMessage(prep.pkg), maxTokens: 12_000 });
    return write(caller, opts, { policy: json }, (s, actor) => s.call(actor, 'policies.chat', args));
  }

  return {
    /** The RPCs, as server/app.js routes them. */
    rpc(caller, method, args, opts = {}) {
      if (method === 'quizDrafts.generate') return generateQuiz(caller, args || {}, opts);
      if (method === 'policies.chat') return chatPolicy(caller, args || {}, opts);
      if (method === 'decks.generate') return generateDeck(caller, args || {}, opts);
      throw new AppError(404, `Unknown method ${method}`);
    },
  };
}
