// Smart import, the part that knows ShiftBoard's data: what importing a file would do (preview) and doing it (apply),
// for the team (employees.import*) and the menu study guide (menu.import*: needs Training in the plan). Merged into
// core/service.js; the web wizard (web/src/pages/SmartImport.jsx), the demo and the Claude connector's tools
// (server/tools/import.js) all call these. Reading the file and matching columns is core/smart-import.js.
//
//   <target>.importMapping  { columns? }                           the columns remembered for this restaurant (saves when sent)
//   <target>.importPreview  { records, options, decisions }       → { rows, counts, … }: nothing is saved
//   <target>.importApply    { records, options, decisions, exclude, fileName, source }
//                                                                  → the preview again, done; audit-logged with counts
//
// Each preview row: new · update (field by field, before → after) · unchanged · check (a possible duplicate, a record
// that matches more than one person or item, or rows of the file that disagree: needs the manager's decision) · skip ·
// problem (why it can't be imported). Apply recomputes everything from the records (never trusts a preview), refuses
// while a "check" row has no decision, and is idempotent: the same file again changes nothing.
//
// decisions: { [row key]: { action: 'update' | 'skip' | 'new', id?: the existing record, keep?: [fields that keep their
// current value], values?: { field: the value picked where rows of the file disagree } } }. 'new' is never a default.
// A decision is remembered (importLinks), so the same row in the next import is matched (or skipped) the same way.
//
// Employees: matched by email, then employee/payroll ID (or the ADP file number), then phone, then a decision made
// before, then the full or legal name. Empty cells keep what's there unless options.blankClears. Never: an Admin or
// Super Admin role, consent (smsConsent / emailConsent are never written; new people start with both off like Team →
// Add), a password (new people sign in through an invitation: options.invite sends them after the save, by email only).
// Positions are added, never taken away. A pay rate goes on the row's positions (else their only or main one).
//
// Future platform sync (Toast, ADP and others): build records { row, values: { field: text }, present } from the
// platform's people and call the same preview/apply. core/adp.js matchWorkers keeps its own links (adpWorkers);
// the employee ID it saves (users.adpId) is one of the IDs matched here.
import { uid } from './store.js';
import { roleOf, canManageUser, assignableRoles, atLeast } from './roles.js';
import { nameKey, legalNameOf } from './names.js';
import { canonicalAllergen, DEFAULT_CATEGORIES } from './training.js';
import {
  FIELDS, MAX_ROWS, normalizeEmployee, normalizeAvailabilityRow, normalizeMenuItem, normalizeProduct, productLikeness, productLooseKey, groupRows, personLikeness, menuLikeness, POSSIBLE_AT,
  normEmail, phoneKey, idKey, itemKey, looseItemKey, isEmptyValue, sameValue, confidenceOf, headerKey, isSensitiveHeader, isMajorAllergen, COLOR_FAMILIES, parseDay,
} from './smart-import.js';
import { DAY_FIELDS } from './weekdays.js';
import { canEditRecipes, ingredientsText, KINDS as RECIPE_KINDS } from './recipes.js';
import { parseIngredientLine, ingredientLine, parsePrices, priceText, recipeKey, SUB_SECTION } from './recipe-import.js';
import { scheduleAreas, sameArea } from './areas.js';
import { parseAvailabilityCell, cellDay, dayView, sameDay, parseLimit, storedDay } from './availability.js';

/**
 * The profile fields an import brings that Team didn't have (employees.save keeps them; Team → a person shows them):
 * hireDate 'YYYY-MM-DD', birthday 'YYYY-MM-DD' or 'MM-DD', employeeId (payroll), notes (managers'). Only those sent.
 */
export function employeeExtrasPatch(a = {}) {
  const out = {};
  const day = (v, yearOptional) => { const s = String(v ?? '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) || (yearOptional && /^\d{2}-\d{2}$/.test(s)) ? s : ''; };
  if ('hireDate' in a) out.hireDate = day(a.hireDate, false);
  if ('birthday' in a) out.birthday = day(a.birthday, true);
  if ('employeeId' in a) out.employeeId = clean(a.employeeId).slice(0, 40);
  if ('notes' in a) out.notes = String(a.notes ?? '').replace(/\r/g, '').trim().slice(0, 1000);
  return out;
}

/** A preview as callers see it: without the plan apply works from. */
function publicView(p) {
  return {
    rows: p.rows.map(({ plan: _p, linkKey: _l, keepFromLink: _k, cantEdit: _c, present: _pr, ...r }) => r),
    counts: p.counts, checks: p.checks,
    ...(p.newPositions ? { newPositions: p.newPositions } : {}), ...(p.newCategories ? { newCategories: p.newCategories } : {}),
  };
}

const LINKS = 'importLinks';
const atLeastManager = (u) => atLeast(u, 'manager');
const MAPPINGS = 'importMappings';
const CHECK_LIMIT = 3; // candidates shown for a possible duplicate
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const asList = (v) => (Array.isArray(v) ? v : isEmptyValue(v) ? [] : [v]);
const fold2 = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const show = (v) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? v : v == null ? '' : String(v));

export function importApi({ store, api, fail, needMgr, now, settings = () => ({}), availability = null, slog = null, recipes = null }) {
  const iso = () => now().toISOString();

  // ---------------------------------------------------------------- shared

  /** The records as sent, checked: [{ row, values: { field: text }, present: [fields] }]. */
  function cleanRecords(target, records) {
    if (!Array.isArray(records)) fail(400, 'Nothing to import');
    if (records.length > MAX_ROWS) fail(400, `Import up to ${MAX_ROWS} rows at a time`);
    const keys = new Set(FIELDS[target].map((f) => f.key));
    return records.map((r, i) => {
      const values = {};
      for (const [k, v] of Object.entries(r?.values && typeof r.values === 'object' ? r.values : {})) {
        if (keys.has(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) values[k] = String(v).slice(0, 4000);
      }
      const present = Array.isArray(r?.present) ? r.present.filter((k) => keys.has(k)) : Object.keys(values);
      const row = Number.isInteger(r?.row) && r.row > 0 && r.row < 1e6 ? r.row : i + 1;
      // id: the existing record this row is (a tool updating one item, a future platform sync that knows it).
      const id = typeof r?.id === 'string' && r.id.length < 80 ? r.id : null;
      // The availability import: each day cell's colour family (an Excel sheet's fills) and the room section it's under.
      const colors = target === 'availability' && r?.colors && typeof r.colors === 'object' ? Object.fromEntries(Object.entries(r.colors).filter(([k, v]) => DAY_FIELDS.includes(k) && COLOR_FAMILIES.includes(v))) : null;
      const section = target === 'availability' && typeof r?.section === 'string' ? r.section.slice(0, 60) : null;
      const house = target === 'availability' ? cleanHouse(r?.house) : null; // the house schedule workbook (core/house-grid.js)
      // A recipe sheet: handwriting by the drink's name, and the fields the AI wasn't sure it read right (flagged to check).
      const handwritten = target === 'recipes' && typeof r?.handwritten === 'string' && r.handwritten.trim() ? r.handwritten.trim().slice(0, 60) : null;
      const unsure = target === 'recipes' && Array.isArray(r?.unsure) ? r.unsure.filter((k) => keys.has(k)).slice(0, 8) : null;
      return { row, values, present: [...new Set([...present, ...Object.keys(values)])], ...(id ? { id } : {}), ...(colors ? { colors } : {}), ...(section ? { section } : {}), ...(house ? { house } : {}),
        ...(handwritten ? { handwritten } : {}), ...(unsure?.length ? { unsure } : {}) };
    });
  }
  /** A house-workbook record's part, checked (core/house-grid.js houseRecords). */
  function cleanHouse(h) {
    if (!h || typeof h !== 'object') return null;
    const dow = (d) => Number.isInteger(d) && d >= 0 && d <= 6;
    const date = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const str = (v, n = 80) => String(v ?? '').slice(0, n);
    const arr = (v, max = 60) => (Array.isArray(v) ? v.slice(0, max) : []);
    return {
      sections: arr(h.sections, 24).map((s) => ({ room: s?.room ? str(s.room, 60) : null, position: s?.position ? str(s.position, 60) : null, count: Math.min(999, Number(s?.count) || 1), ...(s?.standing === true ? { standing: true } : {}) })),
      standing: [...new Set(arr(h.standing, 7).filter(dow))], standingTab: h.standingTab === true,
      dated: arr(h.dated).filter((x) => date(x?.date) && dow(x?.dow)).map((x) => ({ date: x.date, dow: x.dow, tab: str(x.tab), text: str(x.text) })),
      otherRoom: arr(h.otherRoom).filter((x) => dow(x?.dow)).map((x) => ({ dow: x.dow, tab: str(x.tab) })),
      flags: arr(h.flags).filter((x) => dow(x?.dow)).map((x) => ({ id: str(x.id, 20), tab: str(x.tab), dow: x.dow, ...(date(x.date) ? { date: x.date } : {}), text: str(x.text, 120), color: str(x.color, 20), why: str(x.why, 20) })),
      mismatch: arr(h.mismatch).filter((x) => dow(x?.dow)).map((x) => ({ dow: x.dow, tab: str(x.tab), kind: str(x.kind, 10) })),
      codes: arr(h.codes).filter((x) => dow(x?.dow) && x?.code).map((x) => ({ dow: x.dow, code: str(x.code, 60).toUpperCase(), tab: str(x.tab) })),
      mod: h.mod === true,
    };
  }
  const linkId = (target, k) => `${target}|${k}`.slice(0, 200);
  const linkOf = (target, k) => (k ? store.get(LINKS, linkId(target, k)) : null);
  function remember(target, k, doc) {
    if (!k) return;
    const id = linkId(target, k);
    const body = { target, ...doc, at: iso() };
    if (store.get(LINKS, id)) store.update(LINKS, id, body); else store.insert(LINKS, { id, ...body });
  }
  const cleanDecision = (d) => {
    if (!d || typeof d !== 'object') return null;
    const action = ['update', 'skip', 'new'].includes(d.action) ? d.action : null;
    return {
      action, id: typeof d.id === 'string' ? d.id : null,
      keep: Array.isArray(d.keep) ? d.keep.filter((k) => typeof k === 'string') : [],
      values: d.values && typeof d.values === 'object' ? d.values : {},
      cells: d.cells && typeof d.cells === 'object' && !Array.isArray(d.cells) ? d.cells : {}, // availability: the manager's fix for a cell
      ...(d.primaryRoom === 'accept' ? { primaryRoom: 'accept' } : {}), // availability: take the room suggestions
      ...(typeof d.ownSchedule === 'boolean' ? { ownSchedule: d.ownSchedule } : {}), // availability: sets their own schedule
      ...(typeof d.requestedAt === 'string' && d.requestedAt.length < 40 ? { requestedAt: d.requestedAt } : {}), // availability: when they asked
    };
  };
  function pickConflicts(group, dec, existing, getExisting) {
    // Rows of the file that disagree: the manager's pick, else the existing record's value when it's one of them.
    const picked = {};
    const open = [];
    for (const [f, opts] of Object.entries(group.conflicts || {})) {
      const mine = dec && f in dec.values ? opts.find((o) => sameValue(o, dec.values[f])) : undefined;
      if (mine !== undefined) { picked[f] = mine; continue; }
      const cur = existing ? getExisting(existing, f) : undefined;
      const auto = cur !== undefined && !isEmptyValue(cur) ? opts.find((o) => sameValue(o, cur)) : undefined;
      if (auto !== undefined) { picked[f] = auto; continue; }
      open.push(f);
    }
    return { picked, open };
  }
  const countsOf = (rows) => {
    const c = { total: rows.length, new: 0, update: 0, unchanged: 0, check: 0, skip: 0, problem: 0 };
    for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  };
  function audit(actor, target, result, args) {
    store.insert('auditLog', {
      id: uid('aud'), at: iso(), actorId: actor.id, targetId: null, action: `import.${target}`, via: args.via === 'claude' || args.via === 'assistant' ? args.via : 'app',
      details: { fileName: clean(args.fileName).slice(0, 120), source: clean(args.source).slice(0, 20), rows: result.counts.total,
        created: result.created, updated: result.updated, unchanged: result.unchanged, skipped: result.skipped, failed: result.failed.length,
        ...(result.positionsCreated ? { positionsCreated: result.positionsCreated.length } : {}), ...(result.categoriesCreated ? { categoriesCreated: result.categoriesCreated.length } : {}),
        ...(target === 'employees' ? { invite: !!args.options?.invite } : {}),
        ...(target === 'availability' ? { notify: args.options?.notify === true, effectiveFrom: result.effectiveFrom || null } : {}) },
    });
  }
  function mappingMethod(target, need = needMgr) {
    return (actor, { columns } = {}) => {
      need(actor);
      const id = target;
      if (columns && typeof columns === 'object' && !Array.isArray(columns)) {
        const keys = new Set(FIELDS[target].map((f) => f.key));
        const saved = {};
        for (const [h, f] of Object.entries(columns).slice(0, 80)) {
          const k = headerKey(h);
          if (k && !isSensitiveHeader(k) && (f === '' || keys.has(f))) saved[k] = f;
        }
        const doc = { columns: saved, updatedAt: iso(), updatedBy: actor.id };
        if (store.get(MAPPINGS, id)) store.update(MAPPINGS, id, doc); else store.insert(MAPPINGS, { id, ...doc });
      }
      const m = store.get(MAPPINGS, id);
      return { columns: m?.columns || {}, updatedAt: m?.updatedAt || null };
    };
  }

  /**
   * The common shape of a preview: group the file's rows, find each group's record, apply the manager's decisions,
   * then let the target work out problems and changes. hooks: { normalize, exact(data) → { hits, by }, likeness(data, rec),
   * linkKey(data), getExisting(rec, field), summary(rec), finish(row, ctx) }.
   */
  function previewWith(target, actor, args, hooks) {
    const records = cleanRecords(target, args.records);
    const decisions = Object.fromEntries(Object.entries(args.decisions && typeof args.decisions === 'object' ? args.decisions : {}).map(([k, d]) => [k, cleanDecision(d)]).filter(([, d]) => d));
    const normalized = records.map((r) => ({ ...r, ...hooks.normalize(r.values, r) }));
    const groups = groupRows(normalized, target);
    const taken = new Map(); // existing id → the row key that claimed it
    const rows = groups.map((g) => {
      const key = `r${g.rows[0].row}`;
      const dec = decisions[key] || null;
      const data = { ...g.data };
      const row = {
        key, rows: g.rows.map((r) => r.row), status: 'new', label: data.name || '', incoming: {}, changes: [], problems: [],
        notes: g.rows.flatMap((r) => r.issues || []), present: g.present,
      };
      // Who or what it is: an exact match, else candidates.
      row.linkKey = hooks.linkKey(data);
      const link = linkOf(target, row.linkKey);
      let target_ = null, by = null, candidates = [], why = null;
      const forced = g.rows.map((r) => r.id && hooks.get(r.id)).find(Boolean);
      const ex = forced ? { hits: [forced], by: 'id' } : hooks.exact(data, link);
      if (ex.hits.length === 1) { target_ = ex.hits[0]; by = ex.by; }
      else if (ex.hits.length > 1) { why = 'ambiguous'; candidates = ex.hits.map((rec) => ({ rec, score: 70, reasons: [ex.by] })); }
      else {
        candidates = hooks.all().map((rec) => ({ rec, ...hooks.likeness(data, rec) })).filter((c) => c.score >= POSSIBLE_AT)
          .sort((a, b) => b.score - a.score).slice(0, CHECK_LIMIT);
        if (candidates.length) why = 'possible';
      }
      if (candidates.length) {
        row.candidates = candidates.map((c) => ({ id: c.rec.id, score: c.score, confidence: confidenceOf(c.score), reasons: c.reasons || [], ...hooks.summary(c.rec) }));
        // A decision from an earlier import of the same row.
        const remembered = !dec && link && (link.skip || candidates.some((c) => c.rec.id === link.recordId)) ? { action: link.skip ? 'skip' : 'update', id: link.recordId || null, keep: link.keep || [], values: {} } : null;
        const d = dec || remembered;
        if (remembered) row.remembered = true;
        if (d?.action === 'skip') row.decision = 'skip';
        else if (d?.action === 'new') row.decision = 'new';
        else if (d?.action === 'update' && candidates.some((c) => c.rec.id === d.id)) { row.decision = 'update'; target_ = hooks.get(d.id); by = 'decision'; }
        else row.decision = null;
        row.why = why;
      }
      const effective = dec || (row.remembered ? { keep: link.keep || [], values: {} } : null);
      if (target_ && link?.recordId === target_.id && !dec && !row.decision) row.keepFromLink = link.keep || [];
      // Rows of the file that disagree.
      const { picked, open } = pickConflicts(g, dec, target_, hooks.getExisting);
      Object.assign(data, picked);
      if (Object.keys(g.conflicts).length) { row.conflicts = g.conflicts; row.picked = picked; }
      row.incoming = hooks.incomingView(data);
      row.label = data.name || (target_ ? hooks.summary(target_).name : '') || '';
      if (target_) { row.match = { id: target_.id, by, ...hooks.summary(target_) }; }
      const needs = [];
      if (row.candidates && !row.decision) needs.push(why);
      if (open.length) { needs.push('inFile'); row.openConflicts = open; }
      if (row.decision === 'skip') { row.status = 'skip'; return row; }
      // A record claimed by two rows of the file: the second one waits.
      if (target_ && taken.has(target_.id)) { row.problems.push({ code: 'sameRecordAs', params: { row: taken.get(target_.id) } }); row.status = 'problem'; return row; }
      if (target_) taken.set(target_.id, key);
      const keep = [...(effective?.keep || []), ...(row.keepFromLink || [])];
      hooks.finish(row, { data, target: target_, keep, options: args.options || {}, actor, decision: dec });
      if (row.extraNeeds?.length) needs.push(...row.extraNeeds); // availability: cells the manager has to look at
      delete row.extraNeeds;
      if (needs.length) { row.status = 'check'; row.needs = needs; row.why = row.why || needs[0]; return row; }
      if (row.problems.length) row.status = 'problem';
      else if (target_) row.status = row.changes.length ? 'update' : 'unchanged';
      else row.status = 'new';
      return row;
    });
    return { rows, counts: countsOf(rows), checks: rows.filter((r) => r.status === 'check').length, decisions };
  }

  /** Apply: the preview again, a decision for every check row, then each new or changed row (one failure doesn't stop the rest). */
  function applyWith(target, actor, args, preview, run) {
    const exclude = new Set(Array.isArray(args.exclude) ? args.exclude.map(String) : []);
    const undecided = preview.rows.filter((r) => r.status === 'check' && !exclude.has(r.key));
    if (undecided.length) fail(409, 'Decide on every possible duplicate first');
    const result = { created: 0, updated: 0, unchanged: 0, skipped: 0, failed: [], ids: [] };
    for (const row of preview.rows) {
      if (row.status === 'unchanged') { result.unchanged++; rememberDecision(target, row, preview); continue; }
      if (exclude.has(row.key) || !['new', 'update'].includes(row.status)) {
        result.skipped++;
        if (row.status === 'skip' && !exclude.has(row.key)) rememberDecision(target, row, preview);
        continue;
      }
      try {
        const id = run(row);
        if (row.status === 'new') result.created++; else result.updated++;
        result.ids.push({ key: row.key, id, status: row.status });
        rememberDecision(target, row, preview, id);
      } catch (e) {
        if (!e?.status) throw e;
        result.failed.push({ key: row.key, row: row.rows[0], label: row.label, error: e.message });
      }
    }
    return result;
  }
  /** What the manager decided about a check row, for the next import of the same row. */
  function rememberDecision(target, row, preview, newId) {
    const d = preview.decisions[row.key];
    if (!d || !row.linkKey) return;
    if (d.action === 'skip') remember(target, row.linkKey, { skip: true, recordId: null, keep: [] });
    else if (d.action === 'update' && row.match?.id) remember(target, row.linkKey, { skip: false, recordId: row.match.id, keep: d.keep || [] });
    else if (d.action === 'new' && newId) remember(target, row.linkKey, { skip: false, recordId: newId, keep: [] });
  }

  // ---------------------------------------------------------------- employees

  const jobs = () => store.list('jobCodes').filter((j) => !j.archived);
  /** A room by name (Rooms & positions, or the schedule's areas), in its saved spelling; null when there's none. */
  const roomFor = (name) => [...(store.get('layout', 'layout')?.rooms || []).map((r) => r.room), ...scheduleAreas(settings())].find((r) => sameArea(r, name)) || null;
  const POSITION_WORDS = [
    ['server', 'waiter', 'waitress', 'waitstaff', 'mesero', 'mesera'], ['bartender', 'barman', 'barmaid', 'bar', 'cantinero', 'cantinera', 'barista de bar'],
    ['host', 'hostess', 'anfitrion', 'anfitriona', 'hostes'], ['busser', 'busboy', 'bus boy', 'busperson', 'garrotero', 'ayudante de mesero'],
    ['cook', 'line cook', 'cocinero', 'cocinera', 'linea'], ['dishwasher', 'dish', 'lavaplatos', 'lavalozas', 'steward'], ['barback', 'bar back', 'ayudante de bar'],
    ['runner', 'food runner', 'corredor'], ['cocktail server', 'cocktail', 'cocktail waitress', 'coctelera'], ['doorman', 'door', 'security', 'bouncer', 'portero'], ['prep', 'prep cook', 'preparador'], ['manager', 'gerente'], ['chef', 'cocinero en jefe'], ['sous chef', 'sous'],
  ];
  /** A job code for a position name: its name or short name, or a word that means the same (Waiter = Server, Mesero = Server). */
  function jobFor(name, list = jobs()) {
    const k = nameKey(name);
    if (!k) return null;
    const direct = list.find((j) => nameKey(j.name) === k) || list.find((j) => nameKey(j.short) === k);
    if (direct) return direct;
    const group = POSITION_WORDS.find((g) => g.includes(k));
    return group ? list.find((j) => group.includes(nameKey(j.name))) || null : null;
  }
  const userName = (u) => u?.name || '';
  const userSummary = (u) => ({
    name: u.name, legalName: legalNameOf(u), email: u.email || '', phone: u.phone || '', role: roleOf(u), active: u.active !== false,
    positions: (u.jobCodes || []).map((j) => store.get('jobCodes', j.jobCodeId)?.name).filter(Boolean), employeeId: u.employeeId || u.adpId || '',
    hireDate: u.hireDate || '', birthday: u.birthday || '',
  });
  const EMP_EXISTING = {
    name: (u) => u.name || '', legalFirstName: (u) => u.legalFirstName || '', legalLastName: (u) => u.legalLastName || '', email: (u) => u.email || '',
    phone: (u) => u.phone || '', role: (u) => roleOf(u), hireDate: (u) => u.hireDate || '', birthday: (u) => u.birthday || '',
    employeeId: (u) => u.employeeId || u.adpId || '', notes: (u) => u.notes || '', active: (u) => u.active !== false,
    positions: (u) => (u.jobCodes || []).map((j) => store.get('jobCodes', j.jobCodeId)?.name).filter(Boolean),
  };
  const empSame = {
    name: (a, b) => nameKey(a) === nameKey(b), legalFirstName: (a, b) => nameKey(a) === nameKey(b), legalLastName: (a, b) => nameKey(a) === nameKey(b),
    email: (a, b) => normEmail(a) === normEmail(b), phone: (a, b) => phoneKey(a) === phoneKey(b) && (!!phoneKey(a) || clean(a) === clean(b)),
    employeeId: (a, b) => idKey(a) === idKey(b), notes: (a, b) => clean(a) === clean(b),
  };

  /**
   * Finding a person from a row: email, employee/payroll ID, phone, a decision made before, then the full or legal name
   * (exact); else candidates by personLikeness ("Possible duplicate — check"). The team import and the availability
   * import share it.
   */
  const personHooks = (users) => ({
      all: () => users,
      get: (id) => store.get('users', id),
      linkKey: (d) => nameKey(d.name),
      summary: userSummary,
      getExisting: (u, f) => EMP_EXISTING[f]?.(u),
      incomingView: (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, show(v)])),
      likeness: personLikeness,
      exact(d, link) {
        const email = normEmail(d.email);
        if (email) { const hits = users.filter((u) => normEmail(u.email) === email); if (hits.length) return { hits, by: 'email' }; }
        const id = idKey(d.employeeId);
        if (id) { const hits = users.filter((u) => [u.employeeId, u.adpId].some((x) => idKey(x) === id)); if (hits.length) return { hits, by: 'employeeId' }; }
        // A phone, a remembered decision or a name only when no email or ID on both sides says it's someone else.
        const fits = (u) => !(email && u.email && normEmail(u.email) !== email) && !(id && (u.employeeId || u.adpId) && ![u.employeeId, u.adpId].some((x) => idKey(x) === id));
        const phone = phoneKey(d.phone);
        if (phone) { const hits = users.filter((u) => phoneKey(u.phone) === phone && fits(u)); if (hits.length) return { hits, by: 'phone' }; }
        if (link?.recordId && !link.skip) { const u = store.get('users', link.recordId); if (u && fits(u)) return { hits: [u], by: 'decision' }; }
        const k = nameKey(d.name);
        const lk = nameKey([d.legalFirstName, d.legalLastName].filter(Boolean).join(' '));
        if (k || lk) {
          const byName = users.filter((u) => fits(u) && k && (nameKey(u.name) === k || nameKey(u.sheetName) === k));
          if (byName.length) return { hits: byName, by: 'name' };
          const byLegal = users.filter((u) => fits(u) && legalNameOf(u) && [k, lk].filter(Boolean).includes(nameKey(legalNameOf(u))));
          if (byLegal.length) return { hits: byLegal, by: 'legalName' };
        }
        return { hits: [], by: null };
      },
  });

  function employeePreview(actor, args) {
    const users = store.list('users');
    const settingsSuperAdmin = users.some((u) => roleOf(u) === 'super_admin' && u.active !== false);
    const canAssign = assignableRoles(actor, { superAdminExists: settingsSuperAdmin });
    const knownJobs = jobs();
    const newPositions = new Map();
    const prev = previewWith('employees', actor, args, {
      normalize: normalizeEmployee,
      ...personHooks(users),
      finish(row, { data, target: u, keep, options }) {
        row.linkKey = nameKey(data.name);
        const blank = options.blankClears === true;
        const present = new Set(row.present);
        const skipField = (f) => keep.includes(f);
        // Role: never Admin or Super Admin from a file, and only roles this manager may give.
        if (data.role === 'admin') { row.notes.push({ code: 'adminRoleIgnored' }); delete data.role; }
        else if (data.role && !canAssign.includes(data.role) && !(u && roleOf(u) === data.role)) { row.notes.push({ code: 'roleNotAllowed', params: { role: data.role } }); delete data.role; }
        if (!u) {
          if (!data.name) row.problems.push({ code: 'noName' });
        } else if (u.id !== actor.id && !canManageUser(actor, u)) {
          row.cantEdit = true; // problems only if something would change (below)
        }
        // Someone else's email or ID.
        if (data.email) {
          const owner = users.find((x) => normEmail(x.email) === data.email && x.id !== u?.id);
          if (owner) row.problems.push({ code: 'emailTaken', params: { name: owner.name } });
        }
        if (data.employeeId) {
          const owner = users.find((x) => x.id !== u?.id && [x.employeeId, x.adpId].some((y) => idKey(y) && idKey(y) === idKey(data.employeeId)));
          if (owner) row.problems.push({ code: 'idTaken', params: { name: owner.name } });
        }
        // Positions: matched, or made (createPositions), or a problem.
        const posNames = asList(data.positions);
        const jobIds = [];
        const unknown = [];
        for (const p of posNames) {
          const j = jobFor(p, knownJobs);
          if (j) { if (!jobIds.includes(j.id)) jobIds.push(j.id); continue; }
          const k = nameKey(p);
          if (options.createPositions) { if (!newPositions.has(k)) newPositions.set(k, p); jobIds.push(`new:${k}`); } else unknown.push(p);
        }
        if (unknown.length) row.problems.push({ code: 'unknownPosition', params: { names: unknown.join(', ') } });
        if (posNames.some((p) => !jobFor(p, knownJobs)) && options.createPositions) row.notes.push({ code: 'newPositions', params: { names: posNames.filter((p) => !jobFor(p, knownJobs)).join(', ') } });
        row.plan = { jobIds };
        const jobName = (id) => (id.startsWith('new:') ? newPositions.get(id.slice(4)) : store.get('jobCodes', id)?.name || '');
        if (!u) {
          if (data.primaryRoom && !roomFor(data.primaryRoom)) row.notes.push({ code: 'unknownRoom', params: { name: data.primaryRoom } });
          row.plan.doc = { ...data, primaryRoom: data.primaryRoom ? roomFor(data.primaryRoom) : null, rooms: (data.rooms || []).map(roomFor).filter(Boolean) };
          return;
        }
        // Changes, field by field.
        const patch = {};
        const change = (field, before, after) => { row.changes.push({ field, before: show(before), after: show(after) }); };
        for (const f of ['name', 'legalFirstName', 'legalLastName', 'email', 'phone', 'employeeId', 'hireDate', 'birthday', 'notes']) {
          if (!(f in data) || skipField(f)) continue;
          const val = data[f];
          const cur = EMP_EXISTING[f](u);
          if (isEmptyValue(val)) {
            if (blank && present.has(f) && !isEmptyValue(cur) && f !== 'name') { patch[f] = ''; change(f, cur, ''); }
            continue;
          }
          const same = empSame[f] ? empSame[f](cur, val) : clean(cur) === clean(val);
          if (!same) { patch[f] = val; change(f, cur, val); }
        }
        if (data.role && !skipField('role') && data.role !== roleOf(u)) { patch.role = data.role; change('role', roleOf(u), data.role); }
        if (data.active != null && !skipField('active') && data.active !== (u.active !== false)) { patch.active = data.active; change('active', u.active !== false, data.active); }
        // Positions: added to theirs; a pay rate on the row's positions (else their only or main one).
        const curJobs = (u.jobCodes || []).map((j) => ({ ...j }));
        let jobsChanged = false;
        if (!skipField('positions')) {
          const added = jobIds.filter((id) => !curJobs.some((j) => j.jobCodeId === id));
          if (added.length) {
            change('positions', EMP_EXISTING.positions(u), [...EMP_EXISTING.positions(u), ...added.map(jobName)]);
            for (const id of added) curJobs.push({ jobCodeId: id, rate: null, primary: !curJobs.length });
            jobsChanged = true;
          } else if (blank && present.has('positions') && !posNames.length && curJobs.length) {
            change('positions', EMP_EXISTING.positions(u), []);
            curJobs.length = 0;
            jobsChanged = true;
          }
        }
        if (data.payRate != null && !skipField('payRate')) {
          let on = jobIds.length ? curJobs.filter((j) => jobIds.includes(j.jobCodeId)) : curJobs.length === 1 ? curJobs : curJobs.filter((j) => j.primary);
          if (!on.length) row.notes.push({ code: 'rateNoPosition' });
          on = on.filter((j) => Number(j.rate) !== data.payRate);
          for (const j of on) { change('payRate', `${jobName(j.jobCodeId)}: ${j.rate ?? ''}`, `${jobName(j.jobCodeId)}: ${data.payRate}`); j.rate = data.payRate; jobsChanged = true; }
        }
        // Rooms they work and their primary room: on the row's positions (else all of theirs). A primary room always
        // joins their rooms (a position without rooms keeps its department's room too); the schedule shows shifts
        // outside it light green.
        const onRow = () => (jobIds.length ? curJobs.filter((x) => jobIds.includes(x.jobCodeId)) : curJobs);
        const roomsOf = (j) => (j.areas?.length ? j.areas : [store.get('jobCodes', j.jobCodeId)?.department].filter(Boolean));
        if (data.rooms?.length && !skipField('rooms')) {
          const known = data.rooms.map((r) => roomFor(r) || (row.notes.push({ code: 'unknownRoom', params: { name: r } }), null)).filter(Boolean);
          for (const j of known.length ? onRow() : []) {
            const next = [...new Set([...roomsOf(j), ...known])];
            if (next.join('|') === (j.areas || []).join('|')) continue;
            change('rooms', `${jobName(j.jobCodeId)}: ${(j.areas || []).join(', ')}`, `${jobName(j.jobCodeId)}: ${next.join(', ')}`);
            j.areas = next;
            jobsChanged = true;
          }
        }
        if (data.primaryRoom && !skipField('primaryRoom')) {
          const room = roomFor(data.primaryRoom);
          if (!room) row.notes.push({ code: 'unknownRoom', params: { name: data.primaryRoom } });
          else {
            for (const j of onRow()) {
              if (sameArea(j.primaryRoom, room)) continue;
              change('primaryRoom', `${jobName(j.jobCodeId)}: ${j.primaryRoom || ''}`, `${jobName(j.jobCodeId)}: ${room}`);
              if (!roomsOf(j).some((r) => sameArea(r, room))) j.areas = [...new Set([...roomsOf(j), room])];
              j.primaryRoom = room;
              jobsChanged = true;
            }
          }
        }
        if (jobsChanged) patch.jobCodes = curJobs;
        if (row.changes.length && row.cantEdit) row.problems.push({ code: 'cantEdit', params: { name: u.name } });
        row.plan.patch = patch;
      },
    });
    prev.newPositions = [...newPositions.values()];
    return prev;
  }

  function employeeApply(actor, args) {
    const preview = employeePreview(actor, args);
    const made = new Map(); // nameKey → job id (positions made by this import)
    const jobId = (id, rows) => {
      if (!id.startsWith('new:')) return id;
      const k = id.slice(4);
      if (!made.has(k)) {
        const name = preview.newPositions.find((n) => nameKey(n) === k) || k;
        const existing = jobFor(name);
        made.set(k, existing ? existing.id : api['jobCodes.save'](actor, { name, order: store.list('jobCodes').length }).id);
      }
      return made.get(k);
    };
    const invite = [];
    const result = applyWith('employees', actor, args, preview, (row) => {
      const rate = row.plan.doc?.payRate ?? null;
      if (row.status === 'new') {
        const d = row.plan.doc;
        const roomsFor = (id) => { const dept = store.get('jobCodes', id)?.department; const list = [...new Set([...(d.rooms || []), ...(d.primaryRoom ? [d.primaryRoom] : [])])]; return list.length ? [...new Set([...(d.rooms?.length ? [] : [dept].filter(Boolean)), ...list])] : []; };
        const jobCodes = row.plan.jobIds.map((id, i) => ({ jobCodeId: jobId(id), rate, primary: i === 0, ...(roomsFor(jobId(id)).length ? { areas: roomsFor(jobId(id)) } : {}), ...(d.primaryRoom ? { primaryRoom: d.primaryRoom } : {}) }));
        const out = api['employees.save'](actor, {
          name: d.name, email: d.email || '', phone: d.phone || '', role: d.role || 'employee', jobCodes, active: d.active !== false,
          passwordless: true, // they sign in through an invitation (Team → Invite, or options.invite)
          ...(d.legalFirstName ? { legalFirstName: d.legalFirstName } : {}), ...(d.legalLastName ? { legalLastName: d.legalLastName } : {}),
          ...(d.hireDate ? { hireDate: d.hireDate } : {}), ...(d.birthday ? { birthday: d.birthday } : {}), ...(d.employeeId ? { employeeId: d.employeeId } : {}), ...(d.notes ? { notes: d.notes } : {}),
        });
        if (args.options?.invite === true && out.email && out.active !== false) invite.push(out.id);
        return out.id;
      }
      const u = store.get('users', row.match.id);
      const p = row.plan.patch;
      const jobCodes = (p.jobCodes || u.jobCodes || []).map((j) => ({ ...j, jobCodeId: jobId(j.jobCodeId) }));
      api['employees.save'](actor, {
        id: u.id, name: p.name ?? u.name, sheetName: u.sheetName || '', email: p.email ?? u.email ?? '', phone: p.phone ?? u.phone ?? '', role: p.role ?? roleOf(u),
        eventsAccess: !!u.eventsAccess, onSchedule: u.onSchedule !== false, jobCodes, active: p.active ?? u.active !== false, color: u.color || null, maxHours: u.maxHours || null,
        ...['legalFirstName', 'legalLastName', 'hireDate', 'birthday', 'employeeId', 'notes'].reduce((o, k) => (k in p ? { ...o, [k]: p[k] } : o), {}),
      });
      return u.id;
    });
    const out = { ...result, counts: preview.counts, positionsCreated: [...made.keys()].map((k) => preview.newPositions.find((n) => nameKey(n) === k) || k), invite };
    audit(actor, 'employees', out, args);
    return out;
  }

  // ---------------------------------------------------------------- availability
  // One row per person, a column per weekday (core/smart-import.js FIELDS.availability). People are matched exactly like
  // the team import (personHooks) and never made: a name that isn't on the team is a problem row, skipped. Each day's
  // cell is read by parseAvailabilityCell; a cell it doesn't fully understand keeps its text as the day's note and makes
  // the row a "check" until the manager fixes it (decision.cells[day] = a day) or takes the reading as it is
  // (decision.cells[day] = 'accept'). Days whose column isn't in the file stay as they are.
  //
  // Colours (an Excel sheet keeps its fills; records carry colors: { mon: 'green' | 'lightGreen' | 'yellow' | … }), each
  // family mapped by the manager (options.colorMap, remembered per restaurant), the owner's sheet by default:
  //   standing    green "REQ OFF": unavailable that weekday every week, marked standing, with when it was first asked
  //   weekOff     yellow "REQ OFF": time off for that date of the sheet's week (options.weekOf) only, approved or pending
  //               (options.weekOffStatus), requested at the import time unless the row says (requestedOn column, or
  //               decision.requestedAt); never weekly availability
  //   otherRoom   light green: working in another room than their primary one that day (not availability). With the
  //               sheet's room sections ("BAR" rows), each person's section is offered as their primary room, applied
  //               only when the manager ticks it (decision.primaryRoom: 'accept')
  //   ignore
  // options: { effectiveFrom, notify, colorMap, weekOf, weekOffStatus }. Apply saves through availability.setFor (each
  // person's Availability history, via 'import'), adds the week's time off, and the accepted primary rooms.
  const fixOf = (v) => (v === 'accept' ? 'accept' : v && typeof v === 'object' ? storedDay(v) || {} : undefined);
  const COLOR_ACTIONS = ['standing', 'weekOff', 'otherRoom', 'ignore'];
  /** The owner's sheet: green = standing request off, yellow = this week's request off, light green = another room. */
  const DEFAULT_COLOR_MAP = { green: 'standing', yellow: 'weekOff', lightGreen: 'otherRoom', red: 'ignore', other: 'ignore' };
  const colorMapOf = (raw) => {
    const out = { ...DEFAULT_COLOR_MAP, ...(store.get(MAPPINGS, 'availability')?.colors || {}) };
    for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) if (COLOR_FAMILIES.includes(k) && k !== 'none' && COLOR_ACTIONS.includes(v)) out[k] = v;
    return out;
  };
  /** The next schedule week's first day (the "Week of" default). */
  const nextWeek = () => {
    const today = now().toISOString().slice(0, 10);
    const ws = settings().weekStartDow ?? 1;
    const d = new Date(`${today}T12:00:00Z`);
    const ahead = ((ws - d.getUTCDay() + 7) % 7) || 7;
    d.setUTCDate(d.getUTCDate() + ahead);
    return d.toISOString().slice(0, 10);
  };
  const dateOfDay = (weekOf, d) => {
    const ws = settings().weekStartDow ?? 1;
    const x = new Date(`${weekOf}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + ((d - ws + 7) % 7));
    return x.toISOString().slice(0, 10);
  };
  /** Room section rows ("BAR" with no days): taken out, and the people under them get section = that room. */
  function sections(records) {
    let cur = null;
    const out = [];
    for (const r of records) {
      const name = String(r.values?.name || '').trim();
      const hasDays = DAY_FIELDS.some((k) => String(r.values?.[k] || '').trim());
      const room = name && !hasDays ? roomFor(name) : null;
      if (room) { cur = room; continue; }
      out.push(cur ? { ...r, section: cur } : r);
    }
    return out;
  }
  function availabilityPreview(actor, args) {
    actor_ = actor;
    const users = store.list('users');
    const st = settings();
    const opts = args.options || {};
    const colorMap = colorMapOf(opts.colorMap);
    const weekOf = /^\d{4}-\d{2}-\d{2}$/.test(opts.weekOf || '') ? opts.weekOf : nextWeek();
    const weekOffStatus = opts.weekOffStatus === 'pending' ? 'pending' : 'approved';
    const importAt = now().toISOString();
    const recs = sections(cleanRecords('availability', args.records));
    const prev = previewWith('availability', actor, { ...args, records: recs }, {
      normalize: (values, rec) => {
        const n = normalizeAvailabilityRow(values);
        if (rec?.colors) n.data.colors = rec.colors;
        if (rec?.section) n.data.section = rec.section;
        if (rec?.house) n.data.house = rec.house;
        return n;
      },
      ...personHooks(users),
      // Two people answer to the name ("ALEX"): the sheet's section (its position) picks one when only one holds it.
      exact(d, link) {
        const r = personHooks(users).exact(d, link);
        if (r.hits.length > 1 && d.house?.sections?.length) {
          const ids = d.house.sections.map((s) => jobFor(positionWord(s.position))?.id).filter(Boolean);
          const narrowed = r.hits.filter((u) => (u.jobCodes || []).some((j) => ids.includes(j.jobCodeId)));
          if (narrowed.length === 1) return { hits: narrowed, by: 'position' };
        }
        return r;
      },
      finish(row, ctx) {
        if (ctx.data.house) { houseFinish(row, ctx, { st, weekOffStatus, importAt, codes: opts.codes && typeof opts.codes === 'object' ? opts.codes : {} }); return; }
        const { data, target: u, decision } = ctx;
        row.days = [];
        row.timeOff = [];
        if (!u) {
          // Never a new person from an availability sheet.
          if (!row.candidates || row.decision === 'new') row.problems.push({ code: row.decision === 'new' ? 'noCreate' : 'notOnTeam', params: { name: data.name || '' } });
          if (row.decision === 'new') row.decision = null;
        } else if (availability && !availability.canEditOf(actor, u)) {
          row.problems.push({ code: 'cantEditAvailability', params: { name: u.name } });
        }
        const cur = u?.availability || {};
        const next = { ...cur };
        const flagged = [];
        const requestedOn = parseDay(data.requestedOn || '');
        const rowRequested = cleanIso(decision?.requestedAt) || (requestedOn ? `${requestedOn}T12:00:00.000Z` : null);
        if (data.requestedOn && !requestedOn) row.notes.push({ code: 'badDate', params: { value: data.requestedOn } });
        const lightGreen = [];
        for (const [d, k] of DAY_FIELDS.entries()) {
          if (!(k in data)) continue;
          const family = data.colors?.[k] || 'none';
          const action = family === 'none' ? 'ignore' : colorMap[family] || 'ignore';
          const cell = parseAvailabilityCell(data[k], st);
          const fix = fixOf(decision?.cells?.[k]);
          const day = { day: d, field: k, raw: data[k], before: dayView(cur[d]), kind: cell.kind, ...(family !== 'none' ? { color: family, action } : {}) };
          if (action === 'weekOff') {
            // This week only: a time-off entry, the weekly availability stays as it is.
            const date = dateOfDay(weekOf, d);
            const exists = !!u && store.list('timeOff', (t) => t.userId === u.id && ['pending', 'approved'].includes(t.status) && t.startDate <= date && t.endDate >= date).length > 0;
            row.timeOff.push({ field: k, day: d, date, raw: data[k], exists, requestedAt: rowRequested || importAt, fromImport: !rowRequested, status: weekOffStatus });
            day.after = day.before;
            day.changed = false;
            day.weekOff = date;
            row.days.push(day);
            continue;
          }
          let after;
          if (fix && fix !== 'accept') after = fix;
          else if (action === 'standing') {
            // Standing request off: unavailable every week, keeping the date they first asked if it was already standing.
            const was = cur[d]?.standing ? cur[d].requestedAt : null;
            after = { available: false, standing: true, requestedAt: was || rowRequested || importAt, source: 'sheet', ...(cell.kind !== 'off' || cell.note ? { note: (cell.note || data[k] || '').slice(0, 200) } : {}) };
            if (cell.available && cell.kind !== 'blank' && !fix) { day.review = true; flagged.push(k); }
          } else {
            after = cellDay(cell);
            if (cell.review && !fix) { day.review = true; flagged.push(k); }
          }
          if (action === 'otherRoom') { day.otherRoom = true; lightGreen.push(k); }
          if (fix) day.fixed = fix === 'accept' ? 'accept' : 'edit';
          day.after = dayView(after);
          day.changed = !sameDay(cur[d], after) || (!!after?.standing !== !!cur[d]?.standing);
          if (after) next[d] = after; else delete next[d];
          row.days.push(day);
          if (day.changed) row.changes.push({ field: k, before: day.before, after: day.after });
        }
        const plan = { availability: next };
        const field = (f, before, after) => { row.changes.push({ field: f, before: show(before), after: show(after) }); };
        if ('notes' in data && data.notes && data.notes !== (u?.availabilityNotes || '')) { plan.notes = data.notes; field('notes', u?.availabilityNotes || '', data.notes); }
        for (const [f, max] of [['maxHours', 80], ['maxDays', 7]]) {
          if (!(f in data) || !data[f]) continue;
          const n = parseLimit(data[f], max);
          if (Number.isNaN(n)) { row.notes.push({ code: 'badLimit', params: { field: f, value: data[f] } }); continue; }
          if (n !== (u?.[f] ?? null)) { plan[f] = n; field(f, u?.[f] ?? '', n); }
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(opts.effectiveFrom || '')) plan.effectiveFrom = opts.effectiveFrom;
        // The week's requests off: new ones count as a change (the row is imported for them).
        plan.timeOff = row.timeOff.filter((t) => !t.exists);
        if (plan.timeOff.length) row.changes.push({ field: 'timeOff', before: '', after: plan.timeOff.map((t) => t.date).join(', ') });
        // A primary room to suggest: their section of the sheet, where it isn't their primary room yet. Light-green
        // days are the days they work elsewhere. Applied only when the manager ticks it.
        if (u && data.section && (u.jobCodes || []).some((j) => !sameArea(j.primaryRoom, data.section))) {
          row.primaryRoom = { room: data.section, otherRoomDays: lightGreen, accepted: decision?.primaryRoom === 'accept' };
          if (row.primaryRoom.accepted) { plan.primaryRoom = data.section; row.changes.push({ field: 'primaryRoom', before: '', after: data.section }); }
        } else if (lightGreen.length) row.notes.push({ code: 'otherRoomDays', params: { days: lightGreen.join(', ') } });
        if (!row.days.length && u) row.notes.push({ code: 'noDays' });
        if (flagged.length && u && !row.problems.length) { row.extraNeeds = ['cells']; row.flagged = flagged; }
        row.plan = plan;
      },
    });
    // "Sets own schedule": those rows are skipped (and say why).
    for (const r of prev.rows) if (r.skipReason === 'ownSchedule') { r.status = 'skip'; delete r.needs; }
    prev.counts = countsOf(prev.rows);
    prev.checks = prev.rows.filter((r) => r.status === 'check').length;
    // "Codes we didn't recognize": each code, how many cells, and what's done with it.
    const codeCount = new Map();
    for (const r of recs) for (const c of r.house?.codes || []) codeCount.set(c.code, (codeCount.get(c.code) || 0) + 1);
    prev.codes = [...codeCount].map(([code, cells]) => ({ code, cells, choice: ['note', 'off', 'skip'].includes(opts.codes?.[code]) ? opts.codes[code] : 'note' }));
    prev.dayFields = DAY_FIELDS.filter((k) => recs.some((r) => k in (r.values || {})));
    prev.colorMap = colorMap;
    prev.weekOf = weekOf;
    prev.weekOffStatus = weekOffStatus;
    prev.colorsFound = [...new Set(recs.flatMap((r) => Object.values(r.colors || {})))].filter((c) => c !== 'none');
    return prev;
  }
  /** "Servers" → "server", "Doormen" → "doorman": a position header as a position's name. */
  const positionWord = (w) => String(w || '').trim().toLowerCase().replace(/men$/, 'man').replace(/(?<=[a-z]{3})s$/, '');
  /**
   * A person from the house schedule workbook: their standing requests off (the standing tab replaces the ones a sheet
   * gave before: removals are shown and asked about), this week's requests off as dated time off, a primary room per
   * position from the sheet's sections (offered, applied only when ticked), and every flagged cell to decide.
   * decision.cells: { [flag id]: 'ignore' | 'standing' | 'weekOff' } for flags, { [day field]: 'remove' | 'keep' } for removals.
   */
  function houseFinish(row, { data, target: u, decision }, { weekOffStatus, importAt, codes }) {
    const h = data.house;
    row.house = true;
    // Sets their own schedule (managers and up, or the sheet's M.O.D. block): ticked by default, then not imported.
    row.ownScheduleDefault = !!(u && atLeastManager(u)) || !!h.mod;
    row.ownSchedule = typeof decision?.ownSchedule === 'boolean' ? decision.ownSchedule : row.ownScheduleDefault;
    if (row.ownSchedule && u) { row.days = []; row.timeOff = []; row.flags = []; row.changes = []; row.plan = { availability: u.availability || {}, timeOff: [], primaryRooms: [] }; row.skipReason = 'ownSchedule'; return; }
    row.days = [];
    row.timeOff = [];
    if (!u) {
      if (!row.candidates || row.decision === 'new') row.problems.push({ code: row.decision === 'new' ? 'noCreate' : 'notOnTeam', params: { name: data.name || '' } });
      if (row.decision === 'new') row.decision = null;
    } else if (availability && !availability.canEditOf(actor_, u)) row.problems.push({ code: 'cantEditAvailability', params: { name: u.name } });
    const cur = u?.availability || {};
    const next = { ...cur };
    const cells = decision?.cells || {};
    const requested = cleanIso(decision?.requestedAt);
    const open = [];
    const standing = new Set(h.standing);
    // Flagged cells: never guessed. The manager ignores each, or says what it is.
    row.flags = h.flags.map((f) => {
      const choice = ['ignore', 'standing', 'weekOff'].includes(cells[f.id]) ? cells[f.id] : null;
      if (!choice) open.push(f.id);
      if (choice === 'standing') standing.add(f.dow);
      if (choice === 'weekOff' && f.date) h.dated.push({ date: f.date, dow: f.dow, tab: f.tab, text: f.text, fromFlag: true });
      return { ...f, choice };
    });
    // Unknown codes (WOH…): per code, available with the code as the day's note (default), unavailable, or skipped.
    row.codes = [];
    for (const c of h.codes || []) {
      if (standing.has(c.dow)) continue;
      const choice = ['note', 'off', 'skip'].includes(codes[c.code]) ? codes[c.code] : 'note';
      row.codes.push({ ...c, choice });
      if (choice === 'skip') continue;
      const k = DAY_FIELDS[c.dow];
      const was = cur[c.dow];
      const after = { available: choice !== 'off', note: `Sheet note: ${c.code}`.slice(0, 200) };
      if (sameDay(was, after)) continue;
      next[c.dow] = after;
      row.changes.push({ field: k, before: dayView(was), after: dayView(after) });
      row.days.push({ day: c.dow, field: k, before: dayView(was), after: dayView(after), changed: true, code: c.code });
    }
    for (const [d, k] of DAY_FIELDS.entries()) {
      const was = cur[d];
      const wasStanding = !!(was?.available === false && was?.standing);
      if (standing.has(d)) {
        const after = wasStanding ? was : { available: false, standing: true, requestedAt: requested || importAt, source: 'sheet', note: 'REQ OFF' };
        const day = { day: d, field: k, before: dayView(was), after: dayView(after), changed: !wasStanding, standing: true };
        row.days.push(day);
        if (day.changed) { next[d] = after; row.changes.push({ field: k, before: day.before, after: day.after }); }
      } else if (h.standingTab && wasStanding && was.source === 'sheet') {
        // The standing tab no longer has it: removed only when the manager says so.
        const choice = cells[k] === 'remove' || cells[k] === 'keep' ? cells[k] : null;
        if (!choice) open.push(k);
        const day = { day: d, field: k, before: dayView(was), after: dayView(choice === 'remove' ? null : was), changed: choice === 'remove', removal: true, choice };
        row.days.push(day);
        if (choice === 'remove') { delete next[d]; row.changes.push({ field: k, before: day.before, after: day.after }); }
      }
    }
    // This week's requests off: time off for each date (one per date), unless they already have it.
    const dates = new Map();
    for (const x of h.dated) if (!dates.has(x.date)) dates.set(x.date, x);
    for (const x of dates.values()) {
      const exists = !!u && store.list('timeOff', (t) => t.userId === u.id && ['pending', 'approved'].includes(t.status) && t.startDate <= x.date && t.endDate >= x.date).length > 0;
      row.timeOff.push({ field: DAY_FIELDS[x.dow], day: x.dow, date: x.date, raw: x.text || 'REQ OFF', tab: x.tab, exists, requestedAt: requested || importAt, fromImport: !requested, status: weekOffStatus });
    }
    row.mismatch = h.mismatch;
    row.otherRoomDays = h.otherRoom.length;
    // Where they work, from the sheet's room blocks: per position they hold, every room block they're listed in (the
    // rooms they work) and a primary room (the standing tab's block, else the one they're listed in most). Offered only.
    row.roomSuggestions = [];
    if (u) {
      const byJob = new Map();
      for (const s of h.sections) {
        const room = s.room ? roomFor(s.room) : null;
        const job = s.position ? jobFor(positionWord(s.position)) : null;
        if (!room || !job || !(u.jobCodes || []).some((j) => j.jobCodeId === job.id)) continue;
        const x = byJob.get(job.id) || { job, rooms: new Map() };
        const cur = x.rooms.get(room) || { count: 0, standing: false };
        x.rooms.set(room, { count: cur.count + (s.count || 1), standing: cur.standing || !!s.standing });
        byJob.set(job.id, x);
      }
      for (const { job, rooms } of byJob.values()) {
        const list = [...rooms.keys()];
        const primary = [...rooms.entries()].sort((a, b) => Number(b[1].standing) - Number(a[1].standing) || b[1].count - a[1].count)[0][0];
        const entry = u.jobCodes.find((j) => j.jobCodeId === job.id);
        const have = entry.areas?.length ? entry.areas : [];
        if (list.every((r) => have.some((x) => sameArea(x, r))) && sameArea(entry.primaryRoom, primary)) continue;
        row.roomSuggestions.push({ jobCodeId: job.id, position: job.name, rooms: list, room: primary, current: entry.primaryRoom || '', currentRooms: have });
      }
    }
    const accepted = decision?.primaryRoom === 'accept' ? row.roomSuggestions : [];
    if (accepted.length) row.changes.push({ field: 'primaryRoom', before: '', after: accepted.map((x) => `${x.position}: ${x.room}`).join(', ') });
    row.roomsAccepted = accepted.length > 0;
    const plan = { availability: next, timeOff: row.timeOff.filter((t) => !t.exists), primaryRooms: accepted };
    if (plan.timeOff.length) row.changes.push({ field: 'timeOff', before: '', after: plan.timeOff.map((t) => t.date).join(', ') });
    if (open.length && u && !row.problems.length) { row.extraNeeds = ['cells']; row.flagged = open; }
    row.plan = plan;
  }
  let actor_ = null;
  const cleanIso = (v) => {
    if (!v) return null;
    const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? `${v}T12:00:00Z` : String(v));
    return Number.isFinite(ms) && ms <= now().getTime() + 60_000 ? new Date(ms).toISOString() : null;
  };
  function availabilityApply(actor, args) {
    if (!availability) fail(500, 'Something went wrong');
    const preview = availabilityPreview(actor, args);
    const opts = args.options || {};
    let timeOffAdded = 0, primaryRooms = 0;
    const result = applyWith('availability', actor, args, preview, (row) => {
      const u = store.get('users', row.match.id);
      const { timeOff, primaryRoom, primaryRooms: rooms, ...plan } = row.plan;
      availability.setFor(actor, u, plan, { via: 'import', notify: opts.notify === true, fileName: args.fileName });
      for (const t of timeOff || []) {
        const at = now().toISOString();
        const doc = store.insert('timeOff', { id: uid('tof'), userId: u.id, startDate: t.date, endDate: t.date, reason: t.raw || 'REQ OFF', status: t.status, createdAt: at,
          requestedAt: t.requestedAt, source: 'import', enteredBy: actor.id, enteredAt: at, ...(t.status === 'approved' ? { decidedBy: actor.id, decidedAt: at } : {}) });
        slog?.(actor, 'timeOff.add', { kind: 'timeOff', id: doc.id, date: t.date, affected: [u.id], via: 'import', extra: { endDate: t.date, status: t.status, source: 'import', requestedAt: t.requestedAt } });
        timeOffAdded++;
      }
      if (primaryRoom || rooms?.length) {
        const fresh = store.get('users', u.id);
        const jobCodes = (fresh.jobCodes || []).map((j) => {
          const sug = rooms?.find((x) => x.jobCodeId === j.jobCodeId);
          if (sug) return { ...j, areas: [...new Set([...(j.areas || []), ...sug.rooms])], primaryRoom: sug.room }; // the sheet's rooms join theirs
          return primaryRoom ? { ...j, primaryRoom, ...(j.areas?.length && !j.areas.some((a) => sameArea(a, primaryRoom)) ? { areas: [...j.areas, primaryRoom] } : {}) } : j;
        });
        store.update('users', u.id, { jobCodes });
        primaryRooms++;
      }
      return u.id;
    });
    const out = { ...result, ownSchedule: preview.rows.filter((r) => r.skipReason === 'ownSchedule').length, counts: preview.counts, effectiveFrom: /^\d{4}-\d{2}-\d{2}$/.test(opts.effectiveFrom || '') ? opts.effectiveFrom : null, notified: opts.notify === true ? result.updated : 0, timeOffAdded, primaryRooms, weekOf: preview.weekOf };
    audit(actor, 'availability', out, args);
    return out;
  }
  /** availability.importMapping also remembers the colour legend: { columns?, colors? }. */
  function availabilityMapping(actor, a = {}) {
    const out = mappingMethod('availability')(actor, a);
    if (a.colors && typeof a.colors === 'object' && !Array.isArray(a.colors)) {
      const colors = {};
      for (const [k, v] of Object.entries(a.colors)) if (COLOR_FAMILIES.includes(k) && k !== 'none' && COLOR_ACTIONS.includes(v)) colors[k] = v;
      const cur = store.get(MAPPINGS, 'availability');
      if (cur) store.update(MAPPINGS, 'availability', { colors }); else store.insert(MAPPINGS, { id: 'availability', columns: {}, colors });
    }
    return { ...out, colors: colorMapOf(null) };
  }

  // ---------------------------------------------------------------- menu

  const items = () => store.list('menuItems');
  const knownCategories = () => {
    const cfg = store.get('trainingConfig', 'main');
    return [...items().map((i) => i.category), ...(Array.isArray(cfg?.categoryOrder) && cfg.categoryOrder.length ? cfg.categoryOrder : DEFAULT_CATEGORIES)].filter(Boolean);
  };
  const itemSummary = (it) => ({ name: it.name, category: it.category || '', description: it.description || '', price: it.price ?? null, allergens: it.allergens || [], dietary: it.dietary || [], eightySixed: !!it.eightySixed });
  // Each menu field: where it lives on an item.
  const MENU_GET = {
    name: (it) => it.name || '', category: (it) => it.category || '', description: (it) => it.description || '', keyIngredients: (it) => it.keyIngredients || [],
    allergens: (it) => it.allergens || [], dietary: (it) => it.dietary || [], price: (it) => it.price ?? null,
    sellingNotes: (it) => it.selling?.notes || '', pairings: (it) => it.selling?.pairings || '', recipeSteps: (it) => it.recipe?.steps || [],
    prepNotes: (it) => it.prep?.notes || '', nameEs: (it) => it.es?.name || '', descriptionEs: (it) => it.es?.description || '', eightySixed: (it) => !!it.eightySixed,
  };
  const MENU_FIELD_ORDER = Object.keys(MENU_GET);
  const menuSame = (f, a, b) => {
    // A name that only differs by a size, plural or "&" keeps its saved spelling ("Mojito (16oz)" is still "Mojito").
    if (f === 'name' || f === 'nameEs') return itemKey(a) === itemKey(b) || (!!looseItemKey(a) && looseItemKey(a) === looseItemKey(b));
    if (f === 'category') return itemKey(a) === itemKey(b);
    if (f === 'allergens') return sameValue(asList(a).map(canonicalAllergen), asList(b).map(canonicalAllergen));
    if (f === 'price') return (a == null && b == null) || Number(a) === Number(b);
    if (f === 'eightySixed') return !!a === !!b;
    if (Array.isArray(a) || Array.isArray(b)) return sameValue(asList(a), asList(b));
    return clean(a) === clean(b);
  };

  function menuPreview(actor, args) {
    const all = items();
    const cats = knownCategories();
    const newCategories = new Map();
    const prev = previewWith('menu', actor, args, {
      normalize: normalizeMenuItem,
      all: () => all,
      get: (id) => store.get('menuItems', id),
      linkKey: (d) => (itemKey(d.name) ? `${itemKey(d.name)}|${itemKey(d.category)}` : ''),
      summary: itemSummary,
      getExisting: (it, f) => MENU_GET[f]?.(it),
      incomingView: (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, show(v)])),
      likeness: menuLikeness,
      exact(d, link) {
        const k = itemKey(d.name);
        if (!k) return { hits: [], by: null };
        if (link?.recordId && !link.skip) { const it = store.get('menuItems', link.recordId); if (it) return { hits: [it], by: 'decision' }; }
        const hits = all.filter((it) => itemKey(it.name) === k && (!d.category || itemKey(it.category) === itemKey(d.category)));
        return { hits, by: 'name' };
      },
      finish(row, { data, target: it, keep, options }) {
        row.linkKey = itemKey(data.name) ? `${itemKey(data.name)}|${itemKey(data.category)}` : '';
        const createCats = options.createCategories !== false;
        if (!it && !data.name) row.problems.push({ code: 'noName' });
        if (data.category && !cats.some((c) => itemKey(c) === itemKey(data.category))) {
          if (createCats) { if (!newCategories.has(itemKey(data.category))) newCategories.set(itemKey(data.category), data.category); row.notes.push({ code: 'newCategory', params: { name: data.category } }); }
          else row.problems.push({ code: 'unknownCategory', params: { name: data.category } });
        }
        const unknownAllergens = asList(data.allergens).filter((a) => !isMajorAllergen(a));
        if (unknownAllergens.length) row.notes.push({ code: 'customAllergens', params: { names: unknownAllergens.join(', ') } });
        if (!it) { row.plan = { doc: data }; return; }
        const blank = options.blankClears === true;
        const present = new Set(row.present);
        const FIELD_OF = { keyIngredients: 'ingredients', sellingNotes: 'selling', recipeSteps: 'recipe', prepNotes: 'prep' };
        const patch = {};
        for (const f of MENU_FIELD_ORDER) {
          if (!(f in data) || keep.includes(f)) continue;
          const val = data[f];
          const cur = MENU_GET[f](it);
          if (isEmptyValue(val)) {
            if (blank && present.has(FIELD_OF[f] || f) && !isEmptyValue(cur) && f !== 'name' && f !== 'category' && f !== 'eightySixed') { patch[f] = Array.isArray(cur) ? [] : f === 'price' ? null : ''; row.changes.push({ field: f, before: show(cur), after: '' }); }
            continue;
          }
          if (!menuSame(f, cur, val)) { patch[f] = val; row.changes.push({ field: f, before: show(cur), after: show(val) }); }
        }
        row.plan = { patch };
      },
    });
    prev.newCategories = [...newCategories.values()];
    return prev;
  }

  /** An item as menu.save takes it, from the current item (or nothing) and the import's fields. */
  function menuDoc(cur, p) {
    const has = (k) => k in p;
    const base = cur || {};
    return {
      ...(cur ? { id: cur.id } : {}),
      name: has('name') ? p.name : base.name, category: has('category') && p.category ? p.category : base.category || p.category || 'Other',
      description: has('description') ? p.description : base.description || '', price: has('price') ? p.price : base.price ?? null,
      keyIngredients: has('keyIngredients') ? p.keyIngredients : base.keyIngredients || [], allergens: has('allergens') ? p.allergens : base.allergens || [],
      dietary: has('dietary') ? p.dietary : base.dietary || [], eightySixed: has('eightySixed') && p.eightySixed != null ? p.eightySixed : !!base.eightySixed,
      selling: { notes: has('sellingNotes') ? p.sellingNotes : base.selling?.notes || '', pairings: has('pairings') ? p.pairings : base.selling?.pairings || '' },
      recipe: { yield: base.recipe?.yield || '', ingredients: base.recipe?.ingredients || [], steps: has('recipeSteps') ? p.recipeSteps : base.recipe?.steps || [] },
      prep: { notes: has('prepNotes') ? p.prepNotes : base.prep?.notes || '' },
      es: { ...(base.es || {}), name: has('nameEs') ? p.nameEs : base.es?.name || '', description: has('descriptionEs') ? p.descriptionEs : base.es?.description || '' },
      visibility: base.visibility || {},
    };
  }

  function menuApply(actor, args) {
    const preview = menuPreview(actor, args);
    const result = applyWith('menu', actor, args, preview, (row) => {
      if (row.status === 'new') return api['menu.save'](actor, menuDoc(null, row.plan.doc)).id;
      const cur = store.get('menuItems', row.match.id);
      return api['menu.save'](actor, menuDoc(cur, row.plan.patch)).id;
    });
    const out = { ...result, counts: preview.counts, categoriesCreated: preview.newCategories };
    audit(actor, 'menu', out, args);
    return out;
  }

  // ---------------------------------------------------------------- products (Stock lists' catalog, core/products.js)
  // Matched by name with the catalog's own rules (core/smart-import.js productLikeness): the same name is the product;
  // a size on the end, a plural, "&"/"and" or a typo is a "check" row. A category the catalog doesn't know is Other.
  const products = () => store.list('products', (p) => p.status !== 'archived');
  const PROD_GET = { name: (p) => p.name || '', category: (p) => p.category || '', unit: (p) => p.unit || '', size: (p) => p.size || '', par: (p) => p.pars?.[''] ?? null,
    location: (p) => p.location || '', supplier: (p) => p.supplier || '', notes: (p) => p.notes || '' };
  const prodSummary = (p) => ({ name: p.name, category: p.category || '', size: p.size || '', location: p.location || '' });
  function productPreview(actor, args) {
    const all = products();
    return previewWith('products', actor, args, {
      normalize: normalizeProduct,
      all: () => all,
      get: (id) => store.get('products', id),
      linkKey: (d) => itemKey(d.name) || '',
      summary: prodSummary,
      getExisting: (p, f) => PROD_GET[f]?.(p),
      incomingView: (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, show(v)])),
      likeness: (d, p) => productLikeness(d.name, p.name),
      exact(d, link) {
        const k = itemKey(d.name);
        if (!k) return { hits: [], by: null };
        if (link?.recordId && !link.skip) { const p = store.get('products', link.recordId); if (p && p.status !== 'archived') return { hits: [p], by: 'decision' }; }
        return { hits: all.filter((p) => itemKey(p.name) === k), by: 'name' };
      },
      finish(row, { data, target: p, keep, options }) {
        row.linkKey = itemKey(data.name) || '';
        if (!p && !data.name) row.problems.push({ code: 'noName' });
        if (!p) { row.plan = { doc: data }; return; }
        const blank = options.blankClears === true;
        const present = new Set(row.present);
        const patch = {};
        for (const f of Object.keys(PROD_GET)) {
          if (!(f in data) || keep.includes(f)) continue;
          const val = data[f];
          const cur = PROD_GET[f](p);
          if (isEmptyValue(val)) {
            if (blank && present.has(f) && !isEmptyValue(cur) && f !== 'name' && f !== 'category') { patch[f] = f === 'par' ? null : ''; row.changes.push({ field: f, before: show(cur), after: '' }); }
            continue;
          }
          const same = f === 'name' ? itemKey(cur) === itemKey(val) || productLooseKey(cur) === productLooseKey(val) : f === 'par' ? Number(cur) === Number(val) && cur != null : clean(cur) === clean(val);
          if (!same) { patch[f] = val; row.changes.push({ field: f, before: show(cur), after: show(val) }); }
        }
        row.plan = { patch };
      },
    });
  }
  const prodFields = (d, cur) => {
    const out = {};
    for (const f of ['name', 'category', 'unit', 'size', 'location', 'supplier', 'notes']) if (f in d) out[f] = d[f];
    if ('par' in d) out.pars = { ...(cur?.pars || {}), '': d.par };
    if (out.pars && out.pars[''] == null) delete out.pars[''];
    return out;
  };
  function productApply(actor, args) {
    const preview = productPreview(actor, args);
    const result = applyWith('products', actor, args, preview, (row) => {
      if (row.status === 'new') return api['products.add'](actor, { ...prodFields(row.plan.doc), force: true, source: 'import' }).product.id;
      const cur = store.get('products', row.match.id);
      return api['products.save'](actor, { id: cur.id, ...prodFields(row.plan.patch, cur) }).id;
    });
    const out = { ...result, counts: preview.counts };
    audit(actor, 'products', out, args);
    return out;
  }

  // ---------------------------------------------------------------- recipes (core/recipes.js, core/recipe-import.js)
  // Matched by name (folded): the same name is the recipe (update); a near name (a plural, a typo) is a "check" row.
  // Ingredients come as text, one per line, and are compared line by line. Flags: an amount without a unit, a line
  // without an amount (shown on the row, never blocking). Sub-recipes are linked by name after the save.
  const needRecipes = (a) => { if (!a) fail(401, 'Please sign in'); if (!canEditRecipes(store.get('users', a.id) || a, settings())) fail(403, 'Only managers can edit recipes'); };
  const recipeList = () => store.list('recipes');
  const RECIPE_GET = {
    name: (r) => r.name || '', kind: (r) => r.kind || '', section: (r) => r.section || '', price: (r) => priceText(r.prices), ingredients: (r) => ingredientsText(r.ingredients),
    method: (r) => (r.method || []).join('\n'), glass: (r) => r.glass || '', garnish: (r) => r.garnish || '', notes: (r) => r.notes || '', yield: (r) => r.yield || '', mark: (r) => r.mark || '',
  };
  const recipeSummary = (r) => ({ name: r.name, category: r.section || '', section: r.section || '', price: priceText(r.prices), ingredients: (r.ingredients || []).length });
  const kindOf = (v, section, ings) => {
    const k = fold2(v);
    if (/^(food|comida|alimento|kitchen|cocina)/.test(k)) return 'food';
    if (/^(bev|drink|bebida|bar|cocktail|coctel)/.test(k)) return 'beverage';
    return /oz|dash|barspoon/.test(ings) || /cocktail|coctel|syrup|jarabe|drink|bebida/i.test(section) ? 'beverage' : 'food';
  };
  /** A record's values → the recipe's fields as text (ingredients one canonical line each), with the row's flags. */
  function normalizeRecipe(values = {}, rec = null) {
    const lines = String(values.ingredients || '').split(/\r?\n|;\s*/).map((l) => l.trim()).filter(Boolean);
    const parsed = lines.map(parseIngredientLine).filter(Boolean);
    const ings = parsed.map(ingredientLine).join('\n');
    const kind = kindOf(values.kind, values.section || '', ings);
    const data = { name: clean(values.name).slice(0, 80), kind, ingredients: ings };
    if (clean(values.section)) data.section = clean(values.section).slice(0, 40);
    if (clean(values.price)) data.price = priceText(parsePrices(values.price));
    if (String(values.method || '').trim()) data.method = String(values.method).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n');
    for (const f of ['glass', 'garnish', 'yield', 'mark']) if (clean(values[f])) data[f] = clean(values[f]).slice(0, 120);
    if (String(values.notes || '').trim()) data.notes = String(values.notes).trim().slice(0, 1500);
    const issues = [];
    for (const p of parsed) {
      if (p.flags.includes('noUnit')) issues.push({ code: 'recipeNoUnit', params: { name: p.name, amount: p.amount } });
      if (p.flags.includes('noAmount')) issues.push({ code: 'recipeNoAmount', params: { name: p.name } });
    }
    if (!parsed.length) issues.push({ code: 'recipeNoIngredients' });
    // Handwriting next to the drink's name on a printed sheet (kept in the notes): someone should check it.
    if (rec?.handwritten) issues.push({ code: 'recipeHandwritten', params: { name: data.name, text: clean(rec.handwritten).slice(0, 60) } });
    for (const f of Array.isArray(rec?.unsure) ? rec.unsure : []) if (typeof f === 'string') issues.push({ code: 'recipeUnsure', params: { name: data.name, field: f.slice(0, 30) } });
    return { data, issues, parsed };
  }
  /** A row's own choices (options.rows, by the record's row number): { servedAt?, section? }. */
  const rowOpt = (args, rec) => { const o = args?.options?.rows; return o && typeof o === 'object' && rec?.row != null ? o[rec.row] || null : null; };
  function recipePreview(actor, args) {
    const all = recipeList();
    const inFile = new Set();
    for (const r of Array.isArray(args.records) ? args.records : []) if (r?.values?.name) inFile.add(recipeKey(r.values.name));
    const prev = previewWith('recipes', actor, args, {
      normalize: (values, rec) => {
        // The whole sheet's section (Cocktails, Mocktails…), or the one picked for this row.
        const section = clean(rowOpt(args, rec)?.section || args.options?.section || '');
        const n = normalizeRecipe(section ? { ...values, section } : values, rec);
        return { data: n.data, issues: n.issues };
      },
      all: () => all,
      get: (id) => store.get('recipes', id),
      linkKey: (d) => recipeKey(d.name),
      summary: recipeSummary,
      getExisting: (r, f) => RECIPE_GET[f]?.(r),
      incomingView: (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, show(v)])),
      likeness: (d, r) => productLikeness(d.name, r.name),
      exact(d, link) {
        const k = recipeKey(d.name);
        if (!k) return { hits: [], by: null };
        if (link?.recordId && !link.skip) { const r = store.get('recipes', link.recordId); if (r) return { hits: [r], by: 'decision' }; }
        return { hits: all.filter((r) => recipeKey(r.name) === k), by: 'name' };
      },
      finish(row, { data, target: r, keep }) {
        row.linkKey = recipeKey(data.name);
        if (!r && !data.name) row.problems.push({ code: 'noName' });
        if (!data.ingredients) row.problems.push({ code: 'recipeNoIngredients' });
        // What the recipe will look like: its ingredients with their flags and the sub-recipe each one links to.
        row.recipe = {
          kind: data.kind, section: data.section || r?.section || (data.kind === 'food' ? 'Dishes' : 'Cocktails'), price: data.price || '', glass: data.glass || '', garnish: data.garnish || '',
          method: data.method ? data.method.split('\n') : [], notes: data.notes || '', mark: data.mark || '',
          ingredients: String(data.ingredients || '').split('\n').filter(Boolean).map((l) => {
            const p = parseIngredientLine(l) || { name: l, flags: [] };
            const k = recipeKey(p.name);
            const sub = all.find((x) => recipeKey(x.name) === k && x.id !== r?.id);
            return { amount: p.amount || '', unit: p.unit || '', name: p.name, note: p.note || '', flags: p.flags || [], ...(p.batch ? { batch: true } : {}), ...(sub ? { links: sub.name } : inFile.has(k) && k !== row.linkKey ? { links: p.name } : {}) };
          }),
        };
        if (!r) { row.plan = { doc: data }; return; }
        const patch = {};
        for (const f of Object.keys(RECIPE_GET)) {
          if (!(f in data) || keep.includes(f) || isEmptyValue(data[f])) continue;
          const cur = RECIPE_GET[f](r);
          const same = f === 'name' ? recipeKey(cur) === recipeKey(data[f]) : f === 'ingredients' ? cur.split('\n').map(recipeKey).join('|') === String(data[f]).split('\n').map(recipeKey).join('|') : clean(cur) === clean(data[f]);
          if (!same) { patch[f] = data[f]; row.changes.push({ field: f, before: show(cur), after: show(data[f]) }); }
        }
        row.plan = { patch };
      },
    });
    return prev;
  }
  /** A recipe as recipes.save takes it: the current one (or nothing) with the import's fields. */
  function recipeDoc(cur, p) {
    const has = (k) => k in p;
    const base = cur || {};
    const ings = has('ingredients') ? String(p.ingredients).split('\n').filter(Boolean).map((l) => {
      const x = parseIngredientLine(l);
      const old = (base.ingredients || []).find((o) => recipeKey(o.name) === recipeKey(x?.name)); // keep its links and "in batch" tick
      return x && { ...(old ? { id: old.id, recipeId: old.recipeId, productId: old.productId, batch: old.batch } : {}), amount: x.amount, unit: x.unit, name: x.name, note: x.note, ...(x.batch ? { batch: true } : {}) };
    }).filter(Boolean) : base.ingredients || [];
    const kind = has('kind') && RECIPE_KINDS.includes(p.kind) ? p.kind : base.kind || 'beverage';
    return {
      ...(cur ? { id: cur.id } : {}), name: has('name') ? p.name : base.name, kind,
      section: has('section') ? p.section : base.section || (/syrup|jarabe|cordial|shrub|tincture|infusion/i.test(p.name || '') ? SUB_SECTION[kind] : ''),
      prices: has('price') ? parsePrices(p.price) : base.prices || [], mark: has('mark') ? p.mark : base.mark || '', ingredients: ings,
      method: has('method') ? String(p.method).split('\n') : base.method || [], glass: has('glass') ? p.glass : base.glass || '', garnish: has('garnish') ? p.garnish : base.garnish || '',
      notes: has('notes') ? p.notes : base.notes || '', yield: has('yield') ? p.yield : base.yield || '', menuItemId: base.menuItemId || null,
    };
  }
  function recipeApply(actor, args) {
    const preview = recipePreview(actor, args);
    const result = applyWith('recipes', actor, args, preview, (row) => {
      if (row.status === 'new') return api['recipes.save'](actor, recipeDoc(null, row.plan.doc)).id;
      const cur = store.get('recipes', row.match.id);
      return api['recipes.save'](actor, recipeDoc(cur, row.plan.patch)).id;
    });
    // Sub-recipes: an ingredient named like a recipe (one from this file or one already saved) links to it.
    if (recipes?.linkByName) recipes.linkByName([...result.ids.map((x) => x.id), ...preview.rows.filter((r) => r.status === 'unchanged' && r.match).map((r) => r.match.id)]);
    // "Served at": the bar the sheet belongs to (options.servedAt), or a row's own (options.rows), on every recipe imported
    // or matched (core/bar-training.js keeps its menu item in step). Nothing picked leaves the bars as they are.
    const byKey = new Map(preview.rows.map((r) => [r.key, r]));
    const done = [...result.ids.map((x) => ({ id: x.id, row: byKey.get(x.key) })), ...preview.rows.filter((r) => r.status === 'unchanged' && r.match && !(args.exclude || []).includes(r.key)).map((r) => ({ id: r.match.id, row: r }))];
    for (const { id, row } of done) {
      const own = row && args.options?.rows?.[row.rows?.[0]]?.servedAt;
      const rooms = Array.isArray(own) ? own : Array.isArray(args.options?.servedAt) ? args.options.servedAt : null;
      if (rooms && rooms.length && api['bars.assign']) api['bars.assign'](actor, { recipeIds: [id], rooms, mode: 'set' });
    }
    const out = { ...result, counts: preview.counts };
    audit(actor, 'recipes', out, args);
    return out;
  }

  return {
    'recipes.importMapping': mappingMethod('recipes', needRecipes),
    'recipes.importPreview': (actor, a = {}) => { needRecipes(actor); return publicView(recipePreview(actor, a)); },
    'recipes.importApply': (actor, a = {}) => { needRecipes(actor); return recipeApply(actor, a); },
    'availability.importMapping': (actor, a = {}) => availabilityMapping(actor, a),
    'availability.importPreview': (actor, a = {}) => {
      needMgr(actor);
      const p = availabilityPreview(actor, a);
      return { ...publicView(p), dayFields: p.dayFields, colorMap: p.colorMap, weekOf: p.weekOf, weekOffStatus: p.weekOffStatus, colorsFound: p.colorsFound, codes: p.codes };
    },
    'availability.importApply': (actor, a = {}) => { needMgr(actor); return availabilityApply(actor, a); },
    'products.importMapping': mappingMethod('products'),
    'products.importPreview': (actor, a = {}) => { needMgr(actor); return publicView(productPreview(actor, a)); },
    'products.importApply': (actor, a = {}) => { needMgr(actor); return productApply(actor, a); },
    'employees.importMapping': mappingMethod('employees'),
    'employees.importPreview': (actor, a = {}) => { needMgr(actor); return publicView(employeePreview(actor, a)); },
    'employees.importApply': (actor, a = {}) => { needMgr(actor); return employeeApply(actor, a); },
    'menu.importMapping': mappingMethod('menu'),
    'menu.importPreview': (actor, a = {}) => { needMgr(actor); return publicView(menuPreview(actor, a)); },
    'menu.importApply': (actor, a = {}) => { needMgr(actor); return menuApply(actor, a); },
  };
}
