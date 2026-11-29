// Policy sign-offs (core/learning.js): manual pages that everyone has to read and sign, with their typed name and the
// time. A policy published from the policy builder (core/policies.js) needs one; a manager can also ask for one on any
// manual page (signoffs.require). A new version (an edit published with "sign again") needs a new signature.
//
// On a manual page (core/training.js manualPages), set here:
//   signoff: { required: true|false, dueDays, since (ISO: when the version people must sign came out), sinceVersion }
// Collection policySignoffs, one per person per version they signed (kept: the history of what they signed):
//   { id: '<pageId>:<userId>:<version>', pageId, userId, version, typedName, at, due, onTime, lang }
// A signature counts while its version is at least the page's ackVersion (the version everyone must have read), the
// same rule as the manual's "I've read this" (manualAcks); signing also records that.
import { uid } from './store.js';
import { text, has, pickLang, signatureMatches } from './learning-util.js';
import { localize, dayLabel } from './training.js';

export const SIGN_COL = 'policySignoffs';
export const DEFAULT_DUE_DAYS = 7;

export function signoffApi(c) {
  const { store, fail, needAuth, can, isMgr, signers, nameOf, lang, notifyEach, mayRemind, addDays, today, iso } = c;
  const needManage = (a) => { needAuth(a); if (!can(a, 'onboardingManage')) fail(403, 'Your role doesn’t include this'); };

  const required = () => store.list('manualPages', (p) => p.signoff?.required).sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const versionOf = (p) => p.ackVersion || 1;
  /** When the version people must sign came out (an edit outside the builder that asked for a re-read: its last update). */
  const sinceOf = (p) => (p.signoff?.sinceVersion === versionOf(p) && p.signoff?.since ? p.signoff.since : p.updatedAt || p.signoff?.since || iso());
  const dueOf = (p) => addDays(String(sinceOf(p)).slice(0, 10), Math.max(0, Number(p.signoff?.dueDays ?? DEFAULT_DUE_DAYS)));
  const sigsOf = (pageId, userId) => store.list(SIGN_COL, (s) => s.pageId === pageId && s.userId === userId).sort((a, b) => b.version - a.version || String(b.at).localeCompare(String(a.at)));
  /** The person's signature that counts now, or null. */
  const currentSig = (p, userId) => sigsOf(p.id, userId).find((s) => s.version >= versionOf(p)) || null;
  const mustSign = (p, u) => signers().some((x) => x.id === u.id);

  /** One page for one person: { status: signed | due | overdue, sig, previous }. */
  function stateOf(p, userId) {
    const sig = currentSig(p, userId);
    const due = dueOf(p);
    if (sig) return { status: 'signed', at: sig.at, typedName: sig.typedName, onTime: !!sig.onTime, due };
    const old = sigsOf(p.id, userId)[0] || null;
    return { status: due < today() ? 'overdue' : 'due', due, previousAt: old?.at || null };
  }
  function pageRow(p, viewer) {
    const l = lang(viewer);
    return { pageId: p.id, title: localize(p, l).title, version: versionOf(p), due: dueOf(p), dueDays: p.signoff?.dueDays ?? DEFAULT_DUE_DAYS, policyId: p.policyId || null };
  }
  /** Everyone's state for a page (managers). */
  function pageStatus(p) {
    const people = signers();
    const rows = people.map((u) => ({ userId: u.id, name: u.name, ...stateOf(p, u.id) })).sort((a, b) => a.name.localeCompare(b.name));
    return { signed: rows.filter((r) => r.status === 'signed').length, total: rows.length, overdue: rows.filter((r) => r.status === 'overdue').length, rows };
  }

  /** Ask everyone who hasn't signed the current version (a new policy, or a new version of one). */
  function announce(p, actor, { updated = false } = {}) {
    const ids = signers().filter((u) => u.id !== actor?.id && !currentSig(p, u.id)).map((u) => u.id);
    const due = (l) => dayLabel(dueOf(p), l);
    notifyEach(ids, (T, l) => (updated ? T.signUpdated : T.signNew)(localize(p, l).title, due(l)), `#/learning/sign/${p.id}`);
    return ids.length;
  }
  /** Make a page need signatures (or not). since: the version people must sign is out now. */
  function setRequired(p, { required: on = true, dueDays = DEFAULT_DUE_DAYS, since = iso() } = {}) {
    const days = Math.round(Number(dueDays));
    const keep = Number.isFinite(days) && days >= 0 && days <= 90 ? days : DEFAULT_DUE_DAYS;
    return store.update('manualPages', p.id, { signoff: { required: !!on, dueDays: keep, since, sinceVersion: versionOf(p) } });
  }

  const methods = {
    // Mine: the pages I have to sign (and the ones I signed), newest due first.
    'signoffs.list': (actor) => {
      needAuth(actor);
      const me = store.get('users', actor.id) || actor;
      const rows = required().filter((p) => mustSign(p, me)).map((p) => ({ ...pageRow(p, actor), ...stateOf(p, actor.id) }));
      rows.sort((a, b) => (a.status === 'signed') - (b.status === 'signed') || a.due.localeCompare(b.due));
      return { pages: rows, toSign: rows.filter((r) => r.status !== 'signed').length, overdue: rows.filter((r) => r.status === 'overdue').length };
    },
    // One page to read and sign (in my language), with who signed for managers.
    'signoffs.get': (actor, { pageId } = {}) => {
      needAuth(actor);
      const p = store.get('manualPages', String(pageId || ''));
      if (!p) fail(404, 'Page not found');
      const l = lang(actor);
      const loc = localize(p, l);
      const out = {
        ...pageRow(p, actor), body: loc.body || '', onlyEnglish: l === 'es' && !has(p.es?.body) && has(p.body), required: !!p.signoff?.required,
        updatedAt: p.updatedAt || '', ...stateOf(p, actor.id), history: sigsOf(p.id, actor.id).map((s) => ({ version: s.version, at: s.at, typedName: s.typedName })),
      };
      if (can(actor, 'onboardingManage') && p.signoff?.required) out.people = pageStatus(p);
      return out;
    },
    // Sign: the typed name has to be mine (my name or legal name). Also marks the page read.
    'signoffs.sign': (actor, { pageId, typedName } = {}) => {
      needAuth(actor);
      const p = store.get('manualPages', String(pageId || ''));
      if (!p || !p.signoff?.required) fail(404, 'Page not found');
      const me = store.get('users', actor.id) || actor;
      const typed = text(typedName, 120);
      if (!signatureMatches(me, typed)) fail(400, 'Type your full name as it shows on your profile');
      const due = dueOf(p);
      const version = p.version || 1;
      const id = `${p.id}:${me.id}:${version}`;
      const doc = { id, pageId: p.id, userId: me.id, version, typedName: typed, at: iso(), due, onTime: today() <= due, lang: lang(actor) };
      if (!store.get(SIGN_COL, id)) store.insert(SIGN_COL, doc);
      c.api['manual.ack'](actor, { id: p.id });
      return { ...pageRow(p, actor), ...stateOf(p, me.id) };
    },
    // Managers: every page that needs signatures, and each person's state (or one page's).
    'signoffs.status.get': (actor, { pageId = '' } = {}) => {
      needManage(actor);
      const pages = required().filter((p) => !pageId || p.id === pageId);
      const people = signers().sort((a, b) => a.name.localeCompare(b.name));
      const cols = pages.map((p) => ({ ...pageRow(p, actor), ...(({ rows, ...n }) => n)(pageStatus(p)) }));
      const rows = people.map((u) => ({ userId: u.id, name: u.name, pages: Object.fromEntries(pages.map((p) => [p.id, stateOf(p, u.id)])) }));
      return { pages: cols, rows, candidates: store.list('manualPages', (p) => !p.signoff?.required).map((p) => ({ pageId: p.id, title: localize(p, lang(actor)).title })) };
    },
    // Ask for signatures on any manual page (or stop asking). Turning it on tells everyone who hasn't signed.
    'signoffs.require': (actor, { pageId, required: on = true, dueDays = DEFAULT_DUE_DAYS } = {}) => {
      needManage(actor);
      const p = store.get('manualPages', String(pageId || ''));
      if (!p) fail(404, 'Page not found');
      const was = !!p.signoff?.required;
      const out = setRequired(p, { required: on, dueDays, since: was && on ? sinceOf(p) : iso() });
      const told = on && !was ? announce(out, actor) : 0;
      return { ...pageRow(out, actor), required: !!on, told };
    },
    // Remind the people who haven't signed (one page, or every page), at most once a day per person and page.
    'signoffs.remind': (actor, { pageId = '', userIds = null } = {}) => {
      needManage(actor);
      let reminded = 0;
      for (const p of required().filter((x) => !pageId || x.id === pageId)) {
        const due = (l) => dayLabel(dueOf(p), l);
        const ids = signers().filter((u) => (!Array.isArray(userIds) || userIds.includes(u.id)) && !currentSig(p, u.id) && mayRemind('sign', p.id, u.id)).map((u) => u.id);
        notifyEach(ids, (T, l) => T.signRemind(localize(p, l).title, due(l)), `#/learning/sign/${p.id}`);
        reminded += ids.length;
      }
      return { reminded };
    },
  };

  return {
    methods,
    required, currentSig, stateOf, dueOf, announce, setRequired, sigsOf, versionOf,
    /** Every signature a person made (for points): [{ pageId, version, at, onTime }]. */
    signaturesOf: (userId) => store.list(SIGN_COL, (s) => s.userId === userId),
    isMgr, nameOf, uid,
  };
}
