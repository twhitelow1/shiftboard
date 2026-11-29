// Learning's shared helpers (core/learning.js and the modules it pulls in): the AI purposes, notification texts,
// text cleaning, the redaction of people from anything sent to the AI, and signature matching.
import { legalNameOf, nameKey } from './names.js';

export const QUIZ_PURPOSE = 'quiz_generate';
export const POLICY_PURPOSE = 'policy_builder';
export const AI_MISSING = 'This needs the AI, which isn’t available here';
export const REMIND_GAP_HOURS = 20; // one reminder per person per item at most this often

/** Everything Learning writes itself (notifications), in each language. */
export const LEARNING_TEXT = {
  en: {
    signNew: (title, due) => `New policy to read and sign: “${title}”${due ? `, by ${due}` : ''}.`,
    signUpdated: (title, due) => `“${title}” was updated. Please read it and sign again${due ? ` by ${due}` : ''}.`,
    signRemind: (title, due) => `Reminder: please read and sign “${title}”${due ? ` (due ${due})` : ''}.`,
    onboardingNew: (name, due) => `Welcome! Your onboarding checklist “${name}” is ready${due ? `, due ${due}` : ''}.`,
    onboardingRemind: (name, left) => `Reminder: ${left} step${left === 1 ? '' : 's'} left on your onboarding checklist “${name}”.`,
  },
  es: {
    signNew: (title, due) => `Nueva política para leer y firmar: “${title}”${due ? `, antes del ${due}` : ''}.`,
    signUpdated: (title, due) => `Se actualizó “${title}”. Léela y fírmala de nuevo${due ? ` antes del ${due}` : ''}.`,
    signRemind: (title, due) => `Recordatorio: lee y firma “${title}”${due ? ` (vence el ${due})` : ''}.`,
    onboardingNew: (name, due) => `¡Bienvenido! Tu lista de inducción “${name}” está lista${due ? `, para el ${due}` : ''}.`,
    onboardingRemind: (name, left) => `Recordatorio: te ${left === 1 ? 'falta 1 paso' : `faltan ${left} pasos`} de tu lista de inducción “${name}”.`,
  },
};

export const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const para = (v, max) => String(v ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
export const has = (s) => typeof s === 'string' && s.trim() !== '';
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+\d{1,3}[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g; // 555-010-0199, (555) 010 0199, +1 555.010.0199

// Words in an account's name that aren't a person's name ("Chef Lucas", "Events Team"): never replaced on their own.
const NOT_NAMES = new Set(['chef', 'sous', 'team', 'events', 'event', 'manager', 'server', 'host', 'bar', 'kitchen', 'staff', 'admin', 'owner', 'front', 'back', 'house', 'the', 'and']);

/**
 * A function that makes text safe to send to the AI: every email address and phone number, and the names of the
 * restaurant's people (full names, legal names, and first or last names of 3+ letters written with a capital) become
 * [email] / [phone] / [name]. keep: more words that are never a name on their own (positions, departments, rooms).
 */
export function redactor(people = [], keep = []) {
  const skip = new Set([...NOT_NAMES, ...keep.flatMap((k) => String(k || '').toLowerCase().split(/\s+/))]);
  const names = new Set();
  for (const u of people) {
    for (const full of [u?.name, legalNameOf(u)]) {
      const f = text(full, 120);
      if (!f) continue;
      names.add(f);
      for (const raw of f.split(/\s+/)) {
        const part = raw.replace(/[.,]$/, '');
        if (part.replace(/[^\p{L}]/gu, '').length >= 3 && /^\p{Lu}/u.test(part) && !skip.has(part.toLowerCase())) names.add(part);
      }
    }
  }
  // Longest first, so "Jordan Smith" goes before "Jordan".
  const alt = [...names].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  const re = alt ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, 'gu') : null;
  return (value) => {
    const s = String(value ?? '');
    if (!s) return s;
    const out = s.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
    return re ? out.replace(re, '[name]') : out;
  };
}
/** redactor(people, keep) for one text. */
export const redact = (value, people = [], keep = []) => redactor(people, keep)(value);

/** Does a typed signature match the person (their name or legal name, ignoring case, accents and spacing)? */
export function signatureMatches(user, typed) {
  const k = nameKey(typed);
  if (k.length < 2) return false;
  return [user?.name, legalNameOf(user)].some((n) => n && nameKey(n) === k);
}

/** A language's version of { en, es } text, falling back to English. */
export const pickLang = (v, lang) => (v && typeof v === 'object' ? (lang === 'es' && has(v.es) ? v.es : v.en || '') : String(v ?? ''));
