// What Learning asks the AI (server/learning-ai/index.js): the system prompts, the JSON shapes it answers in (structured
// output), and the user messages built from core's packages (core/quiz-ai.js packageFor, core/policies.js packageFor),
// which hold content only: no people, no ids.

const STR = { type: 'string' };
const ARR = (items) => ({ type: 'array', items });

export const QUIZ_SYSTEM = `You write training quizzes for restaurant staff (servers, bartenders, hosts, cooks).
From the content you are given (menu items, recipes, or a policy from the employee manual), write multiple-choice questions that check what a staff member needs to know on shift: ingredients, allergens, dietary tags, how a dish or drink is made, what to tell a guest, and the rules and steps of a policy.
Rules:
- Use ONLY facts in the content. Never invent ingredients, prices, rules or numbers.
- Each question has exactly 4 answers and one right answer; "correct" is its index (0-3). Wrong answers are plausible but clearly wrong from the content. Vary where the right answer is.
- One short sentence explains why the right answer is right.
- Questions are short and plain. No "all of the above", no trick questions, no questions about prices unless the content has them and they matter.
- Write each question, its answers and the explanation in English (the _en fields) and in neutral Latin American Spanish using "tú" (the _es fields). Keep dish and drink names as written.
- "ref" is the ref of the content item the question is about (m1, r2, p1...).
- Also give the quiz a short title in English and Spanish.
Return ONLY the JSON.`;

export const QUIZ_SCHEMA = {
  type: 'object',
  properties: {
    title_en: STR,
    title_es: STR,
    questions: ARR({
      type: 'object',
      properties: {
        ref: STR, q_en: STR, choices_en: ARR(STR), q_es: STR, choices_es: ARR(STR), correct: { type: 'integer' }, explain_en: STR, explain_es: STR,
      },
      required: ['ref', 'q_en', 'choices_en', 'q_es', 'choices_es', 'correct', 'explain_en', 'explain_es'],
      additionalProperties: false,
    }),
  },
  required: ['title_en', 'title_es', 'questions'],
  additionalProperties: false,
};

const SOURCE_WORDS = { menu: 'menu items', recipes: 'recipes', policy: 'a page of the employee manual (a policy or procedure)' };

/** The user message for one quiz: how many, the focus, and the content as JSON. */
export function quizMessage(pkg) {
  return [
    `Write ${pkg.count} questions from these ${SOURCE_WORDS[pkg.source] || 'items'}.`,
    pkg.focus ? `The manager wants the quiz to focus on: ${pkg.focus}` : '',
    'Some names may show as [name], [email] or [phone]; never ask about those.',
    `Content (JSON):\n${JSON.stringify(pkg.content)}`,
  ].filter(Boolean).join('\n\n');
}

export const POLICY_SYSTEM = `You help a restaurant owner or admin write a staff policy for their employee manual, in a short chat.
How to work:
- Ask clarifying questions (at most 3 at a time) until you know the restaurant's actual rules for the topic. Use the checklist of what a good policy covers, but only ask about what matters and isn't answered yet.
- As soon as you know enough for a useful first version, write the full policy, and keep improving it with each answer. When the admin asks for a change, rewrite the whole policy with the change.
- The policy is clear, friendly and firm, written to staff ("you"), in short sections with headings and bullet points (Markdown: ## headings, - bullets). Include only rules the admin gave or confirmed; where a detail is missing, ask instead of inventing it. Never invent legal requirements; you may suggest the admin check local law (sick leave, alcohol service, breaks).
- Write the policy in English (policy_en) and in neutral Latin American Spanish with "tú" (policy_es), with the same content, plus a short title in each language.
- "reply" is your chat message to the admin, in their language (given as lang: en or es): a sentence or two about what you did or need. Put the questions themselves in "questions" (in the admin's language).
- "ready" is true when you think the policy is complete enough to publish.
- If you are not writing or changing the policy in this turn, leave policy_en, policy_es, title_en and title_es empty.
- Names may show as [name], [email] or [phone]; keep those placeholders as they are.
Return ONLY the JSON.`;

export const POLICY_SCHEMA = {
  type: 'object',
  properties: {
    reply: STR, questions: ARR(STR), ready: { type: 'boolean' }, title_en: STR, title_es: STR, policy_en: STR, policy_es: STR,
  },
  required: ['reply', 'questions', 'ready', 'title_en', 'title_es', 'policy_en', 'policy_es'],
  additionalProperties: false,
};

/** The user message for one chat turn: the topic, its checklist, the conversation so far, the draft, and the new message. */
export function policyMessage(pkg) {
  const convo = pkg.conversation.map((m) => `${m.role === 'assistant' ? 'You' : 'Admin'}: ${m.text}`).join('\n\n');
  return [
    `Topic: ${pkg.topic}`,
    `A good policy on this covers: ${pkg.covers}`,
    `Admin's language: ${pkg.lang}`,
    convo ? `Conversation so far:\n${convo}` : '',
    pkg.draft.text ? `Current draft (English)${pkg.draft.title ? `, titled "${pkg.draft.title}"` : ''}:\n${pkg.draft.text}` : 'There is no draft yet.',
    `Admin's new message:\n${pkg.message}`,
  ].filter(Boolean).join('\n\n');
}

export const DECK_SYSTEM = `You write flashcards for restaurant staff (servers, bartenders, hosts, cooks) to study the menu on their phones.
From the content you are given (menu items or recipes), write flashcards: a short front (a question or a name) and a short back (the answer).
Rules:
- Use ONLY facts in the content. Never invent ingredients, allergens, prices or steps.
- Follow the manager's focus when there is one (for example ingredients, allergens, spirits, garnishes, what to tell a guest).
- One fact or one short list per card. Fronts are at most one line; backs are at most three short lines.
- Vary the cards: some "What's in X?", some "Which item has …?", some about allergens when the focus allows.
- Write each card in English (the _en fields) and in neutral Latin American Spanish using "tú" (the _es fields). Keep dish and drink names as written.
- "ref" is the ref of the content item the card is about (m1, r2...).
- Also give the deck a short title in English and Spanish.
Return ONLY the JSON.`;

export const DECK_SCHEMA = {
  type: 'object',
  properties: {
    title_en: STR,
    title_es: STR,
    cards: ARR({
      type: 'object',
      properties: { ref: STR, front_en: STR, back_en: STR, front_es: STR, back_es: STR },
      required: ['ref', 'front_en', 'back_en', 'front_es', 'back_es'],
      additionalProperties: false,
    }),
  },
  required: ['title_en', 'title_es', 'cards'],
  additionalProperties: false,
};

/** The user message for one deck: how many cards, the focus, and the content as JSON. */
export function deckMessage(pkg) {
  return [
    `Write ${pkg.count} flashcards from these ${pkg.source === 'recipes' ? 'recipes' : 'menu items'}.`,
    pkg.focus ? `The manager wants the cards to focus on: ${pkg.focus}` : '',
    'Some words may show as [name], [email] or [phone]; never use those.',
    `Content (JSON):\n${JSON.stringify(pkg.content)}`,
  ].filter(Boolean).join('\n\n');
}
