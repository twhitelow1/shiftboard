import { offPrimary, mirrorShifts } from '../../../core/layout.js';
import React, { useRef, useState } from 'react';
import { useApp, Modal, Field, Icon, useAction, startTimesOnly } from '../ui.jsx';
import { canTrade } from './TradeHint.jsx';
import { dow, parseDate } from '../../../core/time.js';
import { bannerColor, textOn } from '../../../core/areas.js';
import { useT, prettyDate, dowLong, dowShort, num } from '../i18n/index.js';
import { weekTotals } from '../week-count.js'; // the shift count (and hours) next to each name
import '../quick-shift.css';
import { BlockedLabel, WindowNote, ConflictMark } from './ScheduleConflicts.jsx'; // blocked days (managers)
import { useSheetEdit, usePhone } from './SheetEdit.jsx'; // typing in the cells like a spreadsheet (managers, not on phones)
import { useSheetZoom, SheetZoomBar } from './SheetZoom.jsx';
import { eventRowParts } from '../../../core/programming.js'; // the events row's order (REGULAR SERVICE first) and parts // zoom on the grid (the Sheet view only)
import { sheetTableStyle } from '../sheet-zoom.js';
import { scheduleNames, nameOn } from '../../../core/names.js'; // first names; last initial when two share one

// The schedule drawn like the house spreadsheet (and its PDF): a colored banner per area, a
// header row per position with the day names, names in capitals, yellow OFF cells, the dates and
// the day's notes and events under the first banner, Projected Covers, and a Notes line at the end.
// It prints on one page like the PDF.

/** MONDAY · LUNES: the sheet's day names, in the viewer's language. */
const dayName = (i) => dowLong(i).toUpperCase();

/** "16:00" → "4PM", "15:30" → "3:30PM"; with an end: "1-9PM", "10AM-6PM". */
export function sheetTime(s) {
  const part = (t) => {
    const [h, m] = String(t).split(':').map(Number);
    return { n: `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`, ap: h >= 12 ? 'PM' : 'AM' };
  };
  const a = part(s.start);
  if (!s.end || startTimesOnly()) return `${a.n}${a.ap}`;
  const b = part(s.end);
  return a.ap === b.ap ? `${a.n}-${b.n}${b.ap}` : `${a.n}${a.ap}-${b.n}${b.ap}`;
}

/** "Server" → "Servers", "Doorman" → "Doormen". */
export const plural = (n) => (/man$/i.test(n) ? n.replace(/man$/i, 'men') : /(s|x|ch|sh)$/i.test(n) ? `${n}es` : /[^aeiou]y$/i.test(n) ? `${n.slice(0, -1)}ies` : `${n}s`);
const usDate = (d) => { const x = parseDate(d); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}/${x.getUTCFullYear()}`; };
const shortDate = (d) => { const x = parseDate(d); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };

export default function ScheduleSheet({ sections, pool = null, days, data, fc, coverInfo = null, ws, onAdd, onOpen, onSaved, onEditSection, onArrange, className = '', programming = null, daysOff = [], onUndoDayOff, paste = null, conflicts = null, onPerson, zoomable = false, showHours = false }) {
  const t = useT();
  const { isMgr, me, settings, people, today, call, toast } = useApp();
  const [editNote, setEditNote] = useState(null); // { kind, date, text }
  // Projected Covers, typed in the sheet (managers; coverInfo comes from forecast.sheetCovers.list): a day's number saves
  // through the Forecast page's own override (forecast.override, covers only); an empty box goes back to the forecast.
  const [cov, setCov] = useState(null); // { date, text }
  const [runCov] = useAction();
  const coverOf = (d) => coverInfo?.days?.find((x) => x.date === d) || null;
  const canCovers = !!(isMgr && coverInfo?.days?.some((x) => 'override' in x));
  // Managers type in the cells (SheetEdit.jsx) on anything wider than a phone; phones keep the shift dialog.
  const phone = usePhone();
  const inline = !!(isMgr && paste && !phone);
  const ed = useSheetEdit({ paste, enabled: inline, onSaved, onOpen, onAdd, weekShifts: data.shifts });
  // Zoom (the Sheet view on screen; the print-only copy and the PDF never zoom). The wrap scrolls both ways so the
  // day header row and the names column stay pinned.
  const wrapRef = useRef(null);
  const zoom = useSheetZoom(me?.id, zoomable, wrapRef);
  const tableStyle = zoomable ? sheetTableStyle(zoom.level, zoom.available, zoom.minWidth) : null;
  // A person's shifts in other rooms, also on their main rows ("4PM RH", settings.crossRoomRows; core/layout.js). Display only.
  const mirrors = mirrorShifts({ sections, pool: pool || sections, settings });
  // Each person's week next to their name (screen only): every room's shifts once, from the week's list (not the rows,
  // so a mirrored shift or a second position row never counts twice); staff see published shifts only (web/src/week-count.js).
  const totals = React.useMemo(() => weekTotals({ shifts: data.shifts, days, settings, people, publishedOnly: !isMgr }), [data.shifts, days.join(), settings, people, isMgr]);
  const names = React.useMemo(() => scheduleNames(Object.values(people || {})), [people]);
  const weekBadge = (userId) => {
    const w = totals.get(userId);
    if (!w) return null;
    const hours = num(w.hours);
    const title = [showHours ? t('weekCount.shiftsHours', { count: w.shifts, hours }) : t('weekCount.shifts', { count: w.shifts }),
      w.overHours && t('weekCount.overHours', { max: w.maxHours }), w.overDays && t('weekCount.overDays', { max: w.maxDays, days: w.days }),
      showHours && t('weekCount.hoursNote')].filter(Boolean).join('\n');
    return <span className={`sh-wk no-print ${w.overHours || w.overDays ? 'over' : ''}`} title={title}>{w.shifts}{showHours && <span className="sh-wk-h">{` · ${t('weekCount.hours', { hours })}`}</span>}</span>;
  };

  // Consecutive sections under the same banner form one block, like the sheet.
  const groups = [];
  for (const sec of sections) {
    const last = groups[groups.length - 1];
    if (last && last.banner === sec.banner) last.secs.push(sec);
    else groups.push({ banner: sec.banner, secs: [sec] });
  }
  if (!groups.length) groups.push({ banner: settings.restaurantName || t('scheduleSheet.schedule'), secs: [] });

  const note = (kind, date) => data.notes?.find((n) => n.kind === kind && n.date === date)?.text || '';
  const timeOffOn = (userId, date) => data.timeOff?.find((t) => t.userId === userId && t.startDate <= date && t.endDate >= date);
  const workingElsewhere = (userId, date) => data.shifts.find((s) => s.userId === userId && s.date === date);
  // The restaurant's own covers (forecast.sheetCovers.list): event guests are in the events row, never added here.
  const covers = (d) => coverOf(d)?.covers;
  /** Save what was typed in a day's covers (move: +1 / -1 opens the next / previous open day after). */
  const saveCovers = async (date, text, move = 0) => {
    const info = coverOf(date);
    const i = days.indexOf(date);
    let next = null;
    for (let j = i + move; move && j >= 0 && j < days.length; j += move) { if (!coverOf(days[j])?.closed) { next = days[j]; break; } }
    setCov(next ? { date: next, text: String(covers(next) ?? '') } : null);
    if (!info) return;
    const raw = String(text).trim();
    const shown = covers(date);
    if (raw === String(shown ?? '') && !(raw === '' && info.override)) return; // unchanged
    let ok;
    if (raw === '') {
      if (!info.override) return;
      ok = await runCov(() => call('forecast.override', { date, clear: true }), t('sheetEdit.coversCleared'));
    } else {
      const n = Number(raw.replace(/[,\s]/g, ''));
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) { toast(t('sheetEdit.coversBad'), 'bad'); return; }
      ok = await runCov(() => call('forecast.override', { date, covers: n, coversOnly: true }), t('sheetEdit.coversSaved')); // restaurant covers
    }
    if (ok) onSaved?.(); // reloads the week: the sheet's row and the forecast / labor line above it
  };
  const coversCell = (d) => {
    const info = coverOf(d);
    const value = covers(d) ?? '';
    if (!canCovers || !info || info.closed) return <td key={d}>{value}</td>;
    if (cov?.date === d) {
      return <td key={d} className="sh-cov-editing"><CoversInput key={d} value={cov.text} label={t('sheetEdit.coversInput', { date: prettyDate(d) })}
        onChange={(text) => setCov((x) => (x ? { ...x, text } : x))} onDone={(how, text) => (how === 'cancel' ? setCov(null) : saveCovers(d, text, how === 'next' ? 1 : how === 'prev' ? -1 : 0))} /></td>;
    }
    const title = [info.override && t('sheetEdit.coversEdited', { forecast: info.forecastCovers }), t('sheetEdit.coversEditTitle')].filter(Boolean).join('\n');
    return (
      <td key={d} className={`can-add sh-cov ${info.override ? 'edited' : ''}`} title={title} onClick={() => setCov({ date: d, text: String(value) })}>
        {value}{info.override && <span className="sh-cov-mark no-print" aria-label={t('sheetEdit.coversEditedShort')}>✎</span>}
      </td>
    );
  };

  const { people: peopleById, jobs: jobsById } = useApp(); // light green: a shift outside their primary room (core/layout.js)
  // A plain function (not a component), so cells keep their focus and the paste selection across renders.
  // paste (pages/ShiftPaste.jsx, managers): each person's cell can be selected, copied from and pasted into.
  paste?.begin('sheet');
  const Cell = ({ list, date, sec, user }) => {
    const shifts = [...list].sort((a, b) => a.start.localeCompare(b.start));
    const away = user && sec ? (mirrors.get(`${sec.key}|${user.id}`) || []).filter((x) => x.shift.date === date).sort((a, b) => a.shift.start.localeCompare(b.shift.start)) : [];
    const add = isMgr && sec?.job ? () => onAdd(date, sec.job.id, user?.id, sec.area) : undefined;
    const click = inline ? undefined : add; // typing: a click selects the cell (ShiftPaste.jsx), it doesn't open the dialog
    const isDayOff = !!user && daysOff.some((d) => d.userId === user.id && d.date === date);
    const info = isMgr && user && sec?.job ? { userId: user.id, date, job: sec.job, room: sec.room, area: sec.area ?? '', own: shifts, mirrors: away, dayOff: isDayOff } : null;
    const pc = paste && user && sec ? paste.cell('sheet', `${sec.key}|${user.id}`, days.indexOf(date), isMgr && sec.job ? { userId: user.id, date, jobCodeId: sec.job.id, area: sec.area ?? '' } : null, [...shifts, ...away.map((x) => x.shift)], info) : null;
    const p = pc ? pc.props : {};
    const sel = pc?.selected ? 'psel' : '';
    // No Paste button in the sheet's cells: Ctrl/Cmd+V pastes into the selected cells, the Copied pill pastes a range,
    // and on touch screens the shift dialog offers "Paste copied shift".
    if (inline && pc && ed.isEditing(pc.row, pc.col)) return <td key={date} {...p} className={`cell-editing ${sel}`}>{ed.editor(pc.row, pc.col)}</td>;
    // Typing: double-click edits the text; "⋯" on the selected cell opens the full dialog (notes, Move, Day off…).
    const dbl = inline && info && pc ? { onDoubleClick: (e) => { e.preventDefault(); ed.begin({ row: pc.row, col: pc.col, target: true, info }, ed.textOf(info)); } } : {};
    const more = inline && info && pc?.single ? (
      <button type="button" className="cell-more no-print" title={t('sheetEdit.moreTitle')} aria-label={t('sheetEdit.more')}
        onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); ed.advanced({ info }); }}>⋯</button>
    ) : null;
    const showAdd = add && !inline;
    const chip = (s, i, room = null) => {
      const style = s.noteStyle ? { color: s.noteStyle.color || undefined, fontWeight: s.noteStyle.bold ? 800 : undefined } : undefined;
      const code = room ? ed.codeOf(room) : '';
      const tagText = s.tag && !(code && String(s.tag).toUpperCase() === code) ? s.tag : ''; // "6PM RH", not "6PM RH RH
      return (
        <React.Fragment key={`${room ? 'm' : 's'}${s.id}`}>
          {i > 0 && ' / '}
          <span data-shift-id={s.id} className={`sh-shift ${s.published ? '' : 'draft'} ${s.userId === me.id ? 'mine' : ''} ${room ? 'elsewhere mirror' : s.userId && offPrimary(s, peopleById[s.userId], jobsById[s.jobCodeId]) ? 'elsewhere' : ''}`}
            title={[room && t('sheetEdit.mirrorTitle', { room }), !s.published && t('scheduleSheet.draftNotPostedYet'), canTrade(s, me, today) && t('schedule.yourShiftTapToTrade'), ...(data.warnings?.[s.id] || []), s.notes].filter(Boolean).join('\n')}
            onClick={inline ? undefined : (e) => { e.stopPropagation(); onOpen(s); }}>
            {sheetTime(s)}{code && <span className="sh-code">{` ${code}`}</span>}{tagText ? <span style={style}>{` ${tagText}`}</span> : ''}{s.noteStyle && s.notes ? <span className="sh-note" style={style}>{s.notes}</span> : null}
            {data.warnings?.[s.id] && <sup className="sh-warn">!</sup>}{s.pending && <sup>⇄</sup>}<ConflictMark info={conflicts?.shift(s.id)} />
          </span>
        </React.Fragment>
      );
    };
    if (shifts.length || away.length) {
      return (
        <td key={date} {...p} {...dbl} className={`${add ? 'can-add' : ''} ${sel}`} onClick={click}>
          {more}
          {shifts.map((s, i) => chip(s, i))}
          {away.map((x, i) => chip(x.shift, shifts.length + i, x.room))}
          {pc && shifts.length > 0 && shifts[0].userId && paste.copyButton(shifts[shifts.length - 1], 0)}
        </td>
      );
    }
    if (!user) return <td key={date} {...p} className={add ? 'can-add' : ''} onClick={click} {...dbl}>{more}</td>;
    // DAY OFF: a manager marked them off on purpose (core/quick-shift.js), unlike OFF (just not scheduled).
    if (daysOff.some((d) => d.userId === user.id && d.date === date)) {
      return (
        <td key={date} {...p} className={`dayoff ${add ? 'can-add' : ''} ${sel}`} onClick={click} {...dbl} title={t('quickShift.cellTitle')}>{more}{t('quickShift.cell')}
          {showAdd && <button type="button" className="dayoff-undo no-print" onClick={(e) => { e.stopPropagation(); add(); }}>{t('quickShift.addShift')}</button>}</td>
      );
    }
    const cx = conflicts?.cell(user.id, date); // blocked: unavailable, standing request off, approved time off (ScheduleConflicts.jsx)
    // Not available (or a standing request off / time off): the reason, and "+ Shift" for managers (asks before saving over it).
    if (cx?.block) return <td key={date} {...p} className={`cx-blocked ${add ? 'can-add' : ''} ${sel}`} onClick={click} {...dbl}>{more}<BlockedLabel block={cx.block} />
      {showAdd && <button type="button" className="dayoff-undo no-print" onClick={(e) => { e.stopPropagation(); add(); }}>{t('quickShift.plusShift')}</button>}</td>;
    const to = timeOffOn(user.id, date);
    if (to) return <td key={date} {...p} className={`off ${add ? 'can-add' : ''} ${sel}`} onClick={click} {...dbl} title={[to.status !== 'approved' && isMgr && t('conflicts.pendingHint'), to.reason].filter(Boolean).join('\n')}>{more}{to.status === 'approved' ? t('scheduleSheet.requestOff') : t('scheduleSheet.reqPending')}</td>;
    const other = workingElsewhere(user.id, date);
    if (other) return <td key={date} {...p} className={`elsewhere ${add ? 'can-add' : ''} ${sel}`} onClick={click} {...dbl} title={`${t('scheduleSheet.workingTime', { time: sheetTime(other) })}${other.area ? ` · ${other.area}` : ''}`}>{more}</td>;
    // No shift that day: DAY OFF, and managers get "Add shift".
    return <td key={date} {...p} className={`dayoff ${add ? 'can-add' : ''} ${sel}`} onClick={click} {...dbl}>{more}{t('quickShift.cell')}{cx?.window && <WindowNote w={cx.window} />}
      {showAdd && <button type="button" className="dayoff-undo no-print" onClick={(e) => { e.stopPropagation(); add(); }}>{t('quickShift.addShift')}</button>}</td>;
  };

  return (
    <>
    {zoomable && <SheetZoomBar zoom={zoom} />}
    <div ref={wrapRef} className={`sheet-wrap ${zoomable ? 'sheet-scroll' : ''} ${className}`} onKeyDown={zoomable ? zoom.onKeyDown : undefined}
      tabIndex={zoomable ? 0 : undefined} role={zoomable ? 'region' : undefined} aria-label={zoomable ? t('sheetZoom.region') : undefined}>
      <table className={`sheet ${inline ? 'inline' : ''} ${zoomable ? 'has-dayhead' : ''}`}
        style={tableStyle ? { ...tableStyle, '--sheet-zoom': tableStyle.zoom } : undefined}>
        <colgroup><col className="sh-namecol" />{days.map((d) => <col key={d} />)}</colgroup>
        {/* One day header for the whole sheet, pinned at the top while it scrolls (screen only: print keeps the house layout). */}
        {zoomable && (
          <thead className="sh-dayhead no-print">
            <tr>
              <th className="sh-corner" scope="col">{days.length ? `${shortDate(days[0])}–${shortDate(days[days.length - 1])}` : ''}</th>
              {days.map((d) => (
                <th key={d} scope="col" className={d === today ? 'sh-today' : undefined} aria-current={d === today ? 'date' : undefined}
                  title={d === today ? t('sheetZoom.today') : undefined}>
                  <span className="sh-dh-day">{dowShort(dow(d)).replace(/\.$/, '').toUpperCase()}</span><span className="sh-dh-date">{shortDate(d)}</span>
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {groups.map((g, gi) => {
            // A room's own color, else a steady one by its place in Rooms & positions.
            const color = bannerColor(settings, g.banner, g.secs[0]?.roomIndex ?? gi);
            const fill = { background: color, color: textOn(color) };
            return (
              <React.Fragment key={g.banner + gi}>
                <tr className="sh-banner"><td colSpan={8} style={fill} className={onArrange ? 'sh-edit' : undefined} title={onArrange ? t('arrange.title', { banner: g.banner }) : undefined}
                  onClick={onArrange ? () => onArrange(g.banner) : undefined}><span className="sh-banner-t">{(!g.secs.some((x) => x.area) && g.secs.find((x) => x.sheetBanner)?.sheetBanner) || g.banner}
                  {onArrange && <span className="sh-edit-ic no-print" aria-hidden="true"><Icon name="layers" size={13} /></span>}</span></td></tr>
                {gi === 0 && <tr className="sh-dates"><td />{days.map((d) => <td key={d}>{usDate(d)}</td>)}</tr>}
                {g.secs.map((sec) => (
                  <React.Fragment key={sec.key}>
                    <tr className="sh-head"><td style={fill} title={onEditSection && sec.job ? t('sectionPeople.editTitle') : sec.label}
                      className={onEditSection && sec.job ? 'sh-edit' : undefined} onClick={onEditSection && sec.job ? () => onEditSection(sec) : undefined}>
                      {sec.sheetLabel || plural(sec.label)}{onEditSection && sec.job && <span className="sh-edit-ic no-print" aria-hidden="true"><Icon name="users" size={12} /></span>}</td>{days.map((d) => <td key={d}>{dayName(dow(d))}</td>)}</tr>
                    {sec.rows.map(({ user, shifts }) => (
                      <tr key={user.id} className={user.id === me.id ? 'me' : ''}>
                        <td className="sh-name" title={user.name}><span className="sh-name-in"><span className="sh-nm">{onPerson ? <button type="button" className="pp-name" onClick={() => onPerson(user.id)} title={t('personPanel.open', { name: user.name })}>{nameOn(names, user)}</button> : nameOn(names, user)}</span>{weekBadge(user.id)}</span></td>
                        {days.map((d) => Cell({ date: d, sec, user, list: shifts.filter((s) => s.date === d) }))}
                      </tr>
                    ))}
                    {sec.open.length > 0 && (
                      <tr className="sh-open">
                        <td className="sh-name">{t('scheduleSheet.open')}</td>
                        {days.map((d) => Cell({ date: d, sec, list: sec.open.filter((s) => s.date === d) }))}
                      </tr>
                    )}
                  </React.Fragment>
                ))}
                {gi === 0 && (
                  <>
                    <tr className="sh-notes">
                      <td />
                      {days.map((d) => {
                        const text = note('day', d);
                        const evs = (data.events || []).filter((e) => e.date === d);
                        return (
                          <td key={d} className={isMgr ? 'can-add' : ''} onClick={isMgr ? () => setEditNote({ kind: 'day', date: d, text }) : undefined}
                            title={isMgr ? t('scheduleSheet.clickToEditTheDay') : undefined}>
                            {/* REGULAR SERVICE first (green), room programming, then the events (guest count in red); a manager's
                                note replaces the automatic lines (core/programming.js eventRowParts, the PDF's too). */}
                            {eventRowParts({ events: evs, note: text, day: programming?.[d] || null }).map((x, i) => (x.kind === 'event' ? (
                              <a key={x.id || i} className="sh-evt" href={`#/events/${x.id}`} onClick={(ev) => ev.stopPropagation()}>
                                {x.text}{x.ppl && <> · <span className="sh-ppl">{x.ppl}</span></>}
                              </a>
                            ) : <div key={`${x.kind}${i}`} className={`sh-daynote ${x.kind === 'note' ? '' : 'auto'} ${x.kind}`}>{x.text}</div>))}
                          </td>
                        );
                      })}
                    </tr>
                    {coverInfo && <tr className="sh-covers"><td>{t('scheduleSheet.projectedCovers')}</td>{days.map((d) => coversCell(d))}</tr>}
                  </>
                )}
              </React.Fragment>
            );
          })}
          <tr className="sh-weeknote">
            <td>{t('scheduleSheet.notes')}</td>
            <td colSpan={7} className={isMgr ? 'can-add' : ''} onClick={isMgr ? () => setEditNote({ kind: 'week', date: ws, text: note('week', ws) }) : undefined}>
              {note('week', ws)}
            </td>
          </tr>
        </tbody>
      </table>
      {ed.overlays}
      {editNote && <NoteDialog note={editNote} onClose={(changed) => { setEditNote(null); if (changed) onSaved?.(); }} />}
    </div>
    </>
  );
}

/** A day's Projected Covers being typed: Enter saves, Tab / Shift+Tab save and go to the next / previous day, Esc cancels, clicking away saves. */
function CoversInput({ value, label, onChange, onDone }) {
  const ref = useRef(null);
  const done = useRef(false);
  React.useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (how) => { if (done.current) return; done.current = true; onDone(how, ref.current?.value ?? value); };
  return (
    <input ref={ref} className="sh-cov-input" value={value} inputMode="numeric" autoComplete="off" spellCheck={false} aria-label={label}
      onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish('save'); }
        else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); finish(e.shiftKey ? 'prev' : 'next'); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish('cancel'); }
      }}
      onBlur={() => finish('save')} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} />
  );
}

function NoteDialog({ note, onClose }) {
  const t = useT();
  const { call } = useApp();
  const [text, setText] = useState(note.text || '');
  const [run, busy] = useAction();
  const save = async () => {
    const r = await run(() => call('notes.save', { kind: note.kind, date: note.date, text }), t('scheduleSheet.noteSaved'));
    if (r) onClose(true);
  };
  return (
    <Modal title={note.kind === 'week' ? t('scheduleSheet.notesForTheWeek') : t('scheduleSheet.noteForDate', { date: prettyDate(note.date) })} sub={t('scheduleSheet.showsOnTheScheduleFor')} onClose={() => onClose(false)}
      footer={<><span className="spacer" /><button className="btn" onClick={() => onClose(false)}>{t('common.cancel')}</button><button className="btn primary" disabled={busy} onClick={save}><Icon name="check" />{t('common.save')}</button></>}>
      <Field label={note.kind === 'week' ? t('common.notes') : t('scheduleSheet.dayNote')} help={note.kind === 'day' ? t('scheduleSheet.forExampleClosedMeetingOpening') : t('scheduleSheet.shownOnTheNotesLine')}>
        <textarea className="input" style={{ minHeight: 90 }} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}
