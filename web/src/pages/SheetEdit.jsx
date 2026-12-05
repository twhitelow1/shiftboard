// Typing on the sheet like a spreadsheet (managers, wider than a phone): click or arrow to a person × day cell,
// type, Enter. The text is read by core/cell-entry.js ("4p", "10-5", "4p RH", "off"…) and saved through the usual
// RPCs: shifts.save (a new shift, or the cell's shift in place), shifts.move (into another room or position),
// schedule.dayOff.set, shifts.delete / schedule.dayOff.clear. A blocked day asks first like the shift dialog (409 →
// the same pop-up; a pending request → deny it first: ScheduleConflicts.jsx useConflictConfirm), and a person who
// doesn't hold the position in that room is asked before they get it ("will get position").
//
// The selection is ShiftPaste.jsx's (one model for copy/paste and typing). Keys on a selected cell:
//   any letter or digit   start typing (replaces the cell)        F2, double-click   edit the cell's text
//   Enter / Shift+Enter   (typing) save and go down / up           Tab / Shift+Tab    save and go right / left
//   Esc                   (typing) close the list, then cancel     arrows             move (ShiftPaste.jsx)
//   Delete, Backspace     clear the selected cells (Undo for 15 s) Alt+Enter, Ctrl+Enter, "⋯"   the full shift dialog
// Phones keep opening the dialog (ScheduleSheet.jsx decides).
//
// Tags: the ones in Settings and the ones shifts already carry (known-tags.js). A word that's neither a room nor a
// known tag ("3:30p TRAIN") is saved as a new tag after saying so; admins are offered to add it to Settings.
// While typing, a list beside the cell shows what can be typed (CellHelp below, core/cell-help.js): room codes, tags
// and the time formats. It opens by itself after a time and a space, or with the cell's "?" (remembered per person).
// The cell keeps the focus: up/down pick, Tab (or a click) inserts, Enter saves, Esc closes the list then cancels.
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp, Modal, Icon, useAction } from '../ui.jsx';
import { useT } from '../i18n/index.js';
import { parseCellEntry, cellText, knownTags } from '../../../core/cell-entry.js';
import { helpItems, lastWord, filterHelp, insertHelp, autoShowHelp, readHelpPref, writeHelpPref, placeHelp } from '../../../core/cell-help.js';
import { useKnownTags, rememberTag } from '../known-tags.js';
import { roomCodes } from '../../../core/room-codes.js';
import { roomOfShift, holdsIn, entryInRoom, areaForRoom, shiftChoices } from '../../../core/layout.js';
import { sameArea } from '../../../core/areas.js';
import { useConflictConfirm } from './ScheduleConflicts.jsx';
import '../sheet-edit.css';

/** "16:00" → "4:00 PM" (the hint spells the time out, so it's clear how it was read). */
const clock = (v) => { const [h, m] = String(v).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const isTyping = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '') || !!el?.isContentEditable;

/** "Phone": narrower than 600px (cells open the dialog there). */
export function usePhone() {
  const q = '(max-width: 599px)';
  const [on, setOn] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return undefined;
    const f = () => setOn(m.matches);
    m.addEventListener?.('change', f);
    return () => m.removeEventListener?.('change', f);
  }, []);
  return on;
}

/** The rooms with their short codes, for the typing rules and the cell labels. */
export function useRoomCodes() {
  const { layout, settings } = useApp();
  const names = (layout?.rooms || []).map((r) => r.room);
  const codes = roomCodes(names, settings);
  return { codes, list: names.map((room) => ({ room, code: codes[room] })), of: (room) => { const k = Object.keys(codes).find((x) => sameArea(x, room)); return k ? codes[k] : ''; } };
}

/**
 * The sheet's typing. paste: useShiftPaste's answer (the selection). onSaved reloads the week; onOpen(shift) and
 * onAdd(date, jobCodeId, userId, area) open the shift dialog (advanced: notes, Move, Day off…).
 * Each cell registers info: { userId, date, job, room, area, own: [shifts], mirrors: [{ shift, room }], dayOff }.
 */
export function useSheetEdit({ paste, enabled, onSaved, onOpen, onAdd, weekShifts = [] }) {
  const t = useT();
  const { call, toast, settings, jobs, employees, layout, people, isAdmin, refresh, me } = useApp();
  const [run] = useAction();
  const conflict = useConflictConfirm();
  const rc = useRoomCodes();
  const [edit, setEdit] = useState(null); // { row, col, text, info, error }
  const [ask, setAsk] = useState(null); // { text, resolve }: "will get position"
  const [undo, setUndo] = useState(null); // { label, items: [{ kind: 'shift', shift } | { kind: 'dayOff', userId, date, set }] }
  const [offer, setOffer] = useState(null); // a new tag just saved: add it to Settings → Shift tags? (admins)
  const live = useRef({});
  live.current = { edit, enabled, paste };

  // settings.tags ∪ the tags shifts carry (the server's recent and upcoming ones, and this week's on screen).
  const tags = useKnownTags(enabled ? weekShifts : []);
  const parse = (text) => parseCellEntry(text, { rooms: rc.list, tags });
  const existingOf = (info) => info?.own?.[0] || info?.mirrors?.[0]?.shift || null;
  const textOf = (info) => {
    const s = existingOf(info);
    if (!s) return info?.dayOff ? 'off' : '';
    const room = roomOfShift(s, jobs[s.jobCodeId]);
    return cellText(s, { code: rc.of(room), otherRoom: !!room && !!info.room && !sameArea(room, info.room) });
  };

  /** "4:00 PM – close · RH · LIB", or what went wrong. */
  const hint = (p) => {
    if (p.kind === 'clear') return { text: t('sheetEdit.clears') };
    if (p.kind === 'off') return { text: t('quickShift.cell') };
    if (p.kind === 'error') return { bad: true, text: p.code === 'word' ? t('sheetEdit.unknownWord', { word: p.word }) : p.code === 'same' ? t('sheetEdit.sameTimes') : t('sheetEdit.badTime') };
    const text = [`${clock(p.start)} – ${p.end ? clock(p.end) : t('sheetEdit.close')}${p.overnight ? ` ${t('sheetEdit.nextDay')}` : ''}`, p.room && (rc.of(p.room) || p.room), p.tag].filter(Boolean).join(' · ');
    return p.newTag ? { text, note: t('sheetEdit.newTag', { word: p.tag.toUpperCase() }) } : { text };
  };

  const begin = (cell, text) => { if (cell?.target && cell.info) setEdit({ row: cell.row, col: cell.col, text, info: cell.info, error: false }); };
  const advanced = (cell) => {
    setUndo(null); // the dialog's buttons sit where the Undo bar is
    const info = cell?.info;
    if (!info) return;
    const s = existingOf(info);
    if (s) onOpen(s); else if (info.job) onAdd(info.date, info.job.id, info.userId, info.area);
  };

  const confirmGive = (text) => new Promise((resolve) => setAsk({ text, resolve }));

  /** Where a typed shift goes: { jobCodeId, room, give } (give: they'd get the position there, asked first). */
  const placeFor = (info, room, existing) => {
    const person = employees.find((e) => e.id === info.userId) || people?.[info.userId];
    const exJob = existing && jobs[existing.jobCodeId];
    if (exJob && sameArea(roomOfShift(existing, exJob), room)) return { jobCodeId: exJob.id, room, give: false };
    if (info.job && holdsIn(person, info.job, room)) return { jobCodeId: info.job.id, room, give: false };
    if (exJob && holdsIn(person, exJob, room)) return { jobCodeId: exJob.id, room, give: false };
    const entries = (person?.jobCodes || []).filter((e) => jobs[e.jobCodeId] && entryInRoom(e, jobs[e.jobCodeId], room));
    const held = entries.find((e) => e.primary) || entries[0];
    if (held) return { jobCodeId: held.jobCodeId, room, give: false };
    const offered = shiftChoices({ layout, jobs, employees, room }).positions;
    const job = (info.job && offered.find((j) => j.id === info.job.id)) || (exJob && offered.find((j) => j.id === exJob.id)) || offered[0] || info.job;
    return { jobCodeId: job?.id, room, give: true };
  };

  /** Clear cells: their shifts (and shifts shown from other rooms) and their days off; Undo puts them back. */
  const clearCells = async (infos) => {
    const shifts = new Map();
    const offs = [];
    for (const info of infos) {
      for (const s of [...(info.own || []), ...(info.mirrors || []).map((m) => m.shift)]) shifts.set(s.id, s);
      if (info.dayOff) offs.push({ userId: info.userId, date: info.date });
    }
    if (!shifts.size && !offs.length) return;
    const ok = await run(async () => {
      for (const s of shifts.values()) await call('shifts.delete', { id: s.id });
      for (const o of offs) await call('schedule.dayOff.clear', o);
      return true;
    });
    if (!ok) return;
    setUndo({ label: t('sheetEdit.cleared', { count: shifts.size + offs.length }), items: [...[...shifts.values()].map((shift) => ({ kind: 'shift', shift })), ...offs.map((o) => ({ kind: 'dayOff', ...o, set: true }))] });
    onSaved?.();
  };

  const doUndo = async () => {
    const u = undo;
    setUndo(null);
    if (!u) return;
    await run(async () => {
      for (const it of u.items) {
        if (it.kind === 'dayOff') await call(it.set ? 'schedule.dayOff.set' : 'schedule.dayOff.clear', { userId: it.userId, date: it.date, removeShifts: false });
        else {
          const { id: _id, createdAt: _c, createdBy: _b, updatedAt: _u, ...rest } = it.shift;
          await call('shifts.save', { ...rest, published: !!it.shift.published, overrideConflict: true });
        }
      }
    }, t('shiftPaste.undone'));
    onSaved?.();
  };
  useEffect(() => { if (!undo) return undefined; const id = setTimeout(() => setUndo(null), 15000); return () => clearTimeout(id); }, [undo]);
  useEffect(() => { if (!offer) return undefined; const id = setTimeout(() => setOffer(null), 20000); return () => clearTimeout(id); }, [offer]);
  const addOffered = async () => {
    const tag = offer;
    setOffer(null);
    if (!tag) return;
    const ok = await run(() => call('settings.update', { tags: knownTags(settings.tags || [], [tag]) }), t('sheetEdit.tagAdded', { tag }));
    if (ok) refresh?.();
  };

  /** Save what was typed into one cell. */
  const apply = async (info, p) => {
    if (p.kind === 'clear') return clearCells([info]);
    const existing = existingOf(info);
    if (p.kind === 'off') {
      if (info.dayOff && !info.own.length) return;
      const removed = [...info.own];
      const r = await run(() => call('schedule.dayOff.set', { userId: info.userId, date: info.date, removeShifts: true }), t('sheetEdit.dayOffDone'));
      if (r) {
        setUndo({ label: t('sheetEdit.dayOffDone'), items: [{ kind: 'dayOff', userId: info.userId, date: info.date, set: false }, ...removed.map((shift) => ({ kind: 'shift', shift }))] });
        onSaved?.();
      }
      return;
    }
    const room = p.room || (existing ? roomOfShift(existing, jobs[existing.jobCodeId]) : info.room);
    const place = placeFor(info, room, existing);
    if (!place.jobCodeId) { toast(t('sheetEdit.noPosition', { room }), 'bad'); return; }
    if (place.give) {
      const name = (employees.find((e) => e.id === info.userId) || people?.[info.userId])?.name || '';
      const yes = await confirmGive(t('shiftDialog.willGetPosition', { name, position: jobs[place.jobCodeId]?.name || '', room }));
      if (!yes) return;
    }
    const job = jobs[place.jobCodeId];
    const payload = { date: info.date, start: p.start, end: p.end, tag: p.tag || '', jobCodeId: place.jobCodeId, area: areaForRoom(room, job, settings), userId: info.userId, listPerson: place.give };
    let method = 'shifts.save', body = { ...payload, published: false };
    if (existing) {
      const moving = existing.jobCodeId !== payload.jobCodeId || !sameArea(roomOfShift(existing, jobs[existing.jobCodeId]), room);
      method = moving ? 'shifts.move' : 'shifts.save';
      body = moving ? { id: existing.id, ...payload } : { ...existing, ...payload, id: existing.id };
    }
    const clearOff = !existing && info.dayOff;
    if (clearOff) await call('schedule.dayOff.clear', { userId: info.userId, date: info.date }).catch(() => {});
    const r = await run(() => conflict.save((x) => call(method, { ...body, ...x })));
    if (!r && clearOff) await call('schedule.dayOff.set', { userId: info.userId, date: info.date, removeShifts: false }).catch(() => {});
    if (r) {
      if (p.tag) rememberTag(p.tag);
      if (p.newTag && isAdmin) setOffer(p.tag);
      if (r.warnings?.length) toast(t('shiftDialog.savedHeadsUpValue', { value: r.warnings[0] }), 'bad');
      else toast(existing ? (method === 'shifts.move' ? t('quickShift.moved') : t('shiftDialog.shiftUpdated')) : t('shiftDialog.shiftAdded'));
      onSaved?.();
    }
  };

  /** Enter/Tab while typing: read it; can't read → stay with the red message; else move on and save. */
  const commit = (dir) => {
    const e = live.current.edit;
    if (!e) return;
    const p = parse(e.text);
    if (p.kind === 'error') { setEdit({ ...e, error: true }); return; }
    setEdit(null);
    const original = textOf(e.info);
    const unchanged = e.text.trim() === original.trim();
    if (dir) paste.move(dir[0], dir[1]); else paste.focusCell('sheet', e.row, e.col);
    if (!unchanged) apply(e.info, p);
  };
  const cancel = () => { const e = live.current.edit; setEdit(null); if (e) setTimeout(() => paste.focusCell('sheet', e.row, e.col), 0); };

  // Keys on a selected cell (not while typing in a field or with a dialog open).
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e) => {
      const { edit: ed, paste: ps } = live.current;
      if (ed || document.querySelector('.overlay') || isTyping(e.target) || !ps?.sel || ps.sel.scope !== 'sheet') return;
      const cell = ps.active();
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const infos = ps.selectedCells().map((c) => c.info).filter((x) => x && x.userId);
        if (!infos.length) return;
        e.preventDefault();
        clearCells(infos);
        return;
      }
      if (!cell?.target || !cell.info) return;
      if (e.key === 'Enter' && (e.altKey || e.ctrlKey || e.metaKey)) { e.preventDefault(); advanced(cell); return; }
      if (e.key === 'F2') { e.preventDefault(); begin(cell, textOf(cell.info)); return; }
      if (e.key === 'Enter') { e.preventDefault(); ps.move(e.shiftKey ? -1 : 1, 0); return; }
      if (e.key === 'Tab') { e.preventDefault(); ps.move(0, e.shiftKey ? -1 : 1); return; }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') { e.preventDefault(); begin(cell, e.key); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** The input inside the cell being typed in (ScheduleSheet.jsx renders it there). */
  const editor = (row, col) => {
    if (!edit || edit.row !== row || edit.col !== col) return null;
    const p = parse(edit.text);
    const h = edit.text.trim() ? hint(p) : (existingOf(edit.info) || edit.info.dayOff ? hint(p) : null);
    return <CellInput key={`${row}|${col}`} value={edit.text} hint={h} error={edit.error && p.kind === 'error'}
      userId={me?.id} rooms={rc.list} tags={tags}
      onChange={(text) => setEdit((x) => (x ? { ...x, text, error: false } : x))}
      onKey={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (e.altKey || e.ctrlKey || e.metaKey) { const ed = live.current.edit; setEdit(null); advanced({ info: ed.info }); return; } commit(e.shiftKey ? [-1, 0] : [1, 0]); }
        else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); commit(e.shiftKey ? [0, -1] : [0, 1]); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      }}
      onBlur={() => {
        const ed = live.current.edit;
        if (!ed) return;
        const q = parse(ed.text);
        if (q.kind === 'error') { toast(hint(q).text, 'bad'); setEdit(null); return; } // clicked away from text it can't read: nothing saved
        commit(null);
      }} />;
  };

  const overlays = enabled ? (
    <>
      {undo && createPortal(
        <div className="paste-undo no-print" role="status">
          <span>{undo.label}</span>
          <button type="button" className="btn sm" onClick={doUndo}>{t('shiftPaste.undo')}</button>
          <button type="button" className="btn icon sm ghost" onClick={() => setUndo(null)} aria-label={t('shiftPaste.dismiss')}><Icon name="x" size={14} /></button>
        </div>, document.body)}
      {offer && !undo && createPortal(
        <div className="paste-undo no-print" role="status">
          <span>{t('sheetEdit.newTagSaved', { tag: offer.toUpperCase() })}</span>
          <button type="button" className="btn sm" onClick={addOffered}>{t('sheetEdit.addTag')}</button>
          <button type="button" className="btn icon sm ghost" onClick={() => setOffer(null)} aria-label={t('shiftPaste.dismiss')}><Icon name="x" size={14} /></button>
        </div>, document.body)}
      {ask && createPortal(
        <Modal title={t('sheetEdit.givePositionTitle')} onClose={() => { ask.resolve(false); setAsk(null); }}
          footer={<><span className="spacer" /><button className="btn" onClick={() => { ask.resolve(false); setAsk(null); }}>{t('common.cancel')}</button>
            <button className="btn primary" autoFocus onClick={() => { ask.resolve(true); setAsk(null); }}><Icon name="check" />{t('common.save')}</button></>}>
          <div className="alert warn"><Icon name="alert" size={16} /><span>{ask.text}</span></div>
        </Modal>, document.body)}
      {conflict.element}
    </>
  ) : null;

  return { enabled, editing: !!edit, isEditing: (row, col) => !!edit && edit.row === row && edit.col === col, editor, begin, advanced, textOf, overlays, codeOf: rc.of };
}

function CellInput({ value, hint, error, onChange, onKey, onBlur, userId, rooms = [], tags = [] }) {
  const ref = useRef(null);
  const box = useRef(null);
  const t = useT();
  const listId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const n = el.value.length;
    el.setSelectionRange(n, n);
  }, []);

  // The list beside the cell: the person's "?" choice ('on' always, 'off' only when asked), opened by itself after
  // a time and a space, closed with Esc for the rest of this edit.
  const [pref, setPref] = useState(() => readHelpPref(userId));
  const [shown, setShown] = useState(() => readHelpPref(userId) === 'on');
  const [closed, setClosed] = useState(false);
  const opts = { rooms, tags };
  const auto = !shown && !closed && pref !== 'off' && autoShowHelp(value, opts);
  useEffect(() => { if (auto) setShown(true); }, [auto]);
  const open = (shown || auto) && !closed;
  const all = helpItems(opts);
  const word = lastWord(value);
  const { items, match } = filterHelp(all, word);
  const [hi, setHi] = useState(-1);
  useEffect(() => { setHi(match ? 0 : -1); }, [word, match]);
  const optId = (i) => `${listId}-o${i}`;
  const active = open && hi >= 0 && hi < items.length ? optId(hi) : undefined;

  const toggle = () => {
    if (open) { setClosed(true); setPref('off'); writeHelpPref(userId, 'off'); }
    else { setClosed(false); setShown(true); setPref('on'); writeHelpPref(userId, 'on'); }
    ref.current?.focus();
  };
  const pick = (it) => { onChange(insertHelp(value, it.value)); ref.current?.focus(); };

  const keys = (e) => {
    if (open && items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); e.stopPropagation();
      const n = items.length;
      setHi((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n - 1 : i - 1)));
      return;
    }
    if (open && e.key === 'Tab' && !e.shiftKey && hi >= 0 && items[hi]) { e.preventDefault(); e.stopPropagation(); pick(items[hi]); return; }
    if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setClosed(true); return; }
    onKey(e);
  };

  return (
    <div ref={box} className="cell-edit" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <input ref={ref} className={`cell-edit-input ${error ? 'bad' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={keys} onBlur={onBlur}
        aria-label={t('sheetEdit.inputLabel')} aria-invalid={error || undefined} spellCheck={false} autoComplete="off"
        role="combobox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-autocomplete="list" aria-activedescendant={active} />
      <button type="button" className={`cell-help-toggle no-print ${open ? 'on' : ''}`} tabIndex={-1} aria-pressed={open}
        aria-label={open ? t('sheetEdit.helpHide') : t('sheetEdit.helpShow')} title={open ? t('sheetEdit.helpHide') : t('sheetEdit.helpShow')}
        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onClick={(e) => { e.stopPropagation(); toggle(); }}>?</button>
      {/* With the list open, a new tag's note shows at the list's top instead (the hint would run under the list). */}
      {hint && <div className={`cell-edit-hint ${hint.bad ? 'bad' : ''} ${hint.note && !open ? 'warn' : ''}`} role={hint.bad ? 'alert' : 'status'}>{hint.text}{hint.note && !open && <span className="cell-edit-note">{hint.note}</span>}</div>}
      {open && <CellHelp anchor={box} id={listId} items={items} all={all} word={word} match={match} hi={hi} optId={optId} onPick={pick} onHover={setHi} note={hint?.note} />}
    </div>
  );
}

/**
 * The list of what can be typed, beside the cell (a portal on the page, so the sheet's zoom never scales it; placed
 * from the cell's box, core/cell-help.js placeHelp). It never takes the focus: a press on it is cancelled, a click
 * inserts. A listbox: the input points at the picked option (aria-activedescendant).
 */
function CellHelp({ anchor, id, items, all, word, match, hi, optId, onPick, onHover, note }) {
  const t = useT();
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    window.addEventListener('scroll', f, true);
    window.addEventListener('resize', f);
    return () => { window.removeEventListener('scroll', f, true); window.removeEventListener('resize', f); };
  }, []);
  useLayoutEffect(() => {
    const a = anchor.current, el = ref.current;
    if (!a || !el) return;
    const r = a.getBoundingClientRect();
    const view = { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight };
    const next = placeHelp(r, { width: el.offsetWidth || 240, height: el.scrollHeight }, view);
    setPos((p) => (p && p.mode === next.mode && p.left === next.left && p.top === next.top && p.width === next.width && p.maxHeight === next.maxHeight ? p : next));
  });
  useEffect(() => { ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [hi, tick]);

  const indexed = items.map((it, i) => [it, i]);
  const roomsL = indexed.filter(([it]) => it.kind === 'room');
  const tagsL = indexed.filter(([it]) => it.kind === 'tag');
  const option = ([it, i]) => (
    <div key={`${it.kind}:${it.value}`} id={optId(i)} role="option" aria-selected={i === hi} className={`cell-help-opt ${i === hi ? 'on' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onMouseEnter={() => onHover(i)} onClick={(e) => { e.stopPropagation(); onPick(it); }}>
      <b>{it.value}</b>{it.label && <span className="cell-help-name">{it.label}</span>}
    </div>
  );
  const style = pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight, ...(pos.width ? { width: pos.width } : {}) } : { left: -9999, top: 0, visibility: 'hidden' };
  return createPortal(
    <div ref={ref} className={`cell-help no-print ${pos?.mode === 'strip' ? 'strip' : ''}`} style={style}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} onClick={(e) => e.stopPropagation()}>
      {note && !match && <div className="cell-help-note" role="status">{note}</div>}
      <div className="cell-help-fmt"><span className="cell-help-k">{t('sheetEdit.helpTimes')}</span> {t('sheetEdit.helpFormat')}</div>
      <div id={id} role="listbox" aria-label={t('sheetEdit.helpList')} className="cell-help-list">
        {roomsL.length > 0 && <div role="group" aria-label={t('sheetEdit.helpRooms')} className="cell-help-group"><div className="cell-help-h" aria-hidden="true">{t('sheetEdit.helpRooms')}</div>{roomsL.map(option)}</div>}
        {tagsL.length > 0 && <div role="group" aria-label={t('sheetEdit.helpTags')} className="cell-help-group"><div className="cell-help-h" aria-hidden="true">{t('sheetEdit.helpTags')}</div>{tagsL.map(option)}</div>}
      </div>
      {word && !match && !note && <div className="cell-help-none">{t('sheetEdit.helpNoMatch', { word: word.toUpperCase() })}</div>}
      {!all.length && <div className="cell-help-none">{t('sheetEdit.helpEmpty')}</div>}
      <div className="cell-help-keys" aria-hidden="true">{t('sheetEdit.helpKeys')}</div>
    </div>, document.body);
}
