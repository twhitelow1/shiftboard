// "Suggest scores with AI" on a staff performance review (core/perf-reviews.js).
//
//   POST /api/staff-reviews/suggest   { id } → { suggestions: { <question id>: { score, reason } } }
//                                     or { error: 'ai_unavailable', reason } (503) when the AI can't run
//
// Reads the draft and the facts for its dates through the service (staffReviews.get: the reviewsEdit role feature,
// never your own review), asks Claude for a 1–5 score and a reason per question (purpose 'review_suggest', metered
// and capped per restaurant like every AI call: server/ai/), and returns them. NOTHING is saved here: the manager
// picks every score on the form, and finalizing stays a separate, manual step. Sent to the AI: the person's first
// name, the questions, and the facts (counts, quiz scores, kudos and guest-review snippets). Never their ratings,
// last name, contact details, or anything from the feedback box.
import { createService, AppError } from '../core/service.js';
import { buildSuggestPrompt, parseSuggestions, AI_PURPOSE, labelIn } from '../core/perf-reviews.js';
import { aiFor, AiUnavailable } from './ai/index.js';

/** @param d { db, env, tenant, now, userOf(req), aiClient? } */
export function mountStaffReviewAi(app, d) {
  app.post('/api/staff-reviews/suggest', async (req, res) => {
    try {
      await d.db.sync();
      const user = d.userOf(req);
      if (!user) return res.status(401).json({ error: 'Please sign in' });
      const svc = createService(d.db.store);
      const review = svc.call(user, 'staffReviews.get', { id: String(req.body?.id || '') });
      if (!review.canEdit) return res.status(403).json({ error: 'Your role doesn’t include this' });
      if (review.status !== 'draft') return res.status(409).json({ error: 'This review is finalized and locked' });
      const settings = svc.settings();
      const lang = user.language === 'es' || user.language === 'en' ? user.language : settings.language === 'es' ? 'es' : 'en';
      const ai = aiFor({ db: d.db, tenant: d.tenant, env: d.env, now: d.now, lang, ...(d.aiClient ? { client: d.aiClient({ apiKey: d.env.ANTHROPIC_OWN_API_KEY || d.env.ANTHROPIC_API_KEY }) } : {}) });
      if (!ai.available) return res.status(503).json({ error: 'ai_unavailable', reason: ai.reason });
      const prompt = buildSuggestPrompt({ firstName: String(review.name || '').split(/\s+/)[0], cycleLabel: labelIn(review.cycle?.label, 'en'),
        start: review.start, end: review.end, sections: review.sections, facts: review.facts, lang });
      let reply;
      try {
        reply = await ai.complete({ purpose: AI_PURPOSE, system: prompt.system, messages: prompt.messages, maxTokens: 2000, user, lang });
      } catch (e) {
        if (e instanceof AiUnavailable) return res.status(503).json({ error: 'ai_unavailable', reason: e.reason });
        throw e;
      }
      const suggestions = parseSuggestions(reply.text, review.sections);
      res.set('Cache-Control', 'no-store');
      res.json({ result: { suggestions } });
    } catch (e) {
      if (e instanceof AppError || e?.status) return res.status(e.status || 400).json({ error: e.message });
      console.error('Review suggestions failed:', e);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
}
