// Team chat (core/chat.js): direct messages, group chats and a chat for each position.
//   #/chat          the chat list (on a computer, with the open chat beside it)
//   #/chat/<id>     one chat: its messages (refreshed every few seconds while open), reply, delete, and Details:
//                   the people in it, mute, and for groups add, remove, rename or leave.
// The badge (unread messages in chats that aren't muted) is chat.summary, polled by main.jsx.
// Also here: the admins' card in Settings (chat on or off, who can start groups).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, Icon, Modal, Empty, Field, Avatar, useAction } from '../ui.jsx';
import { dmId, TEXT_MAX, NAME_MAX } from '../../../core/chat.js';
import { useT, stamp, fmtTime, translateError } from '../i18n/index.js';
import '../chat.css';

const POLL_THREAD_MS = 4000;
const POLL_LIST_MS = 10000;
/** Tell main.jsx to refresh the badge now (after reading a chat). */
export const chatChanged = () => window.dispatchEvent(new Event('sb:chat'));

function usePoll(fn, ms, deps) {
  useEffect(() => {
    let live = true;
    const tick = () => { if (live && document.visibilityState !== 'hidden') fn(); };
    tick();
    const id = setInterval(tick, ms);
    const onFocus = () => tick();
    window.addEventListener('focus', onFocus);
    return () => { live = false; clearInterval(id); window.removeEventListener('focus', onFocus); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

const kindIcon = { dm: 'user', group: 'users', position: 'briefcase' };

export default function Chat({ parts = [] }) {
  const t = useT();
  const { call, toast } = useApp();
  const id = parts[1] ? decodeURIComponent(parts[1]) : '';
  const [list, setList] = useState(null);
  const [config, setConfig] = useState(null);
  const [newOpen, setNewOpen] = useState(null); // 'dm' | 'group'
  const load = useCallback(() => call('chat.list').then(setList).catch((e) => { setList([]); toast(translateError(e.message), 'bad'); }), [call]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { call('chat.config.get').then(setConfig).catch(() => setConfig({ on: false })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  usePoll(() => { if (config?.on) load(); }, POLL_LIST_MS, [config?.on, id]);

  if (config && !config.on) return <div className="card"><Empty icon="chat" title={t('chat.off')} /></div>;
  const open = (cid) => { location.hash = `#/chat/${encodeURIComponent(cid)}`; };
  return (
    <div className={`chat-wrap ${id ? 'has-thread' : ''}`}>
      <aside className="chat-list card">
        <div className="chat-list-head">
          <button className="btn primary sm" onClick={() => setNewOpen('dm')}><Icon name="plus" />{t('chat.newMessage')}</button>
          {config?.canGroup && <button className="btn sm" onClick={() => setNewOpen('group')}><Icon name="users" />{t('chat.newGroup')}</button>}
        </div>
        {list && !list.length && <Empty icon="chat" title={t('chat.noChats')}>{t('chat.noChatsBody')}</Empty>}
        <div className="chat-rows">
          {list?.map((c) => (
            <button key={c.id} className={`chat-row ${c.id === id ? 'active' : ''} ${c.unread && !c.muted ? 'unread' : ''}`} onClick={() => open(c.id)}>
              <span className={`chat-icon k-${c.kind}`}><Icon name={kindIcon[c.kind] || 'chat'} size={16} /></span>
              <span className="chat-row-main">
                <span className="chat-row-top"><b>{c.name}</b>{c.lastAt && <span className="tiny faint">{when(c.lastAt, t)}</span>}</span>
                <span className="chat-row-last tiny">
                  {c.muted && <Icon name="bellOff" size={12} />}
                  {c.lastText ? `${c.lastMine ? t('chat.you') : c.lastBy}: ${c.lastText}` : c.kind === 'position' ? t('chat.position') : ''}
                </span>
              </span>
              {c.unread > 0 && <span className={`count ${c.muted ? 'muted' : ''}`}>{c.unread}</span>}
            </button>
          ))}
        </div>
      </aside>
      <section className="chat-thread card">
        {id ? <Thread key={id} id={id} onChange={load} /> : <div className="chat-pick faint">{t('chat.pickChat')}</div>}
      </section>
      {newOpen && <NewChat mode={newOpen} onClose={(cid) => { setNewOpen(null); if (cid) { load(); open(cid); } }} />}
    </div>
  );
}

/** "3:05 pm" today, "Yesterday", or the date. */
function when(iso, t) {
  const d = new Date(iso);
  const now = new Date();
  const day = (x) => x.toDateString();
  if (day(d) === day(now)) return fmtTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (day(d) === day(y)) return t('chat.yesterday');
  return stamp(iso, { month: 'short', day: 'numeric' });
}

function Thread({ id, onChange }) {
  const t = useT();
  const { call, me, toast } = useApp();
  const [data, setData] = useState(null);
  const [older, setOlder] = useState([]);
  const [text, setText] = useState('');
  const [reply, setReply] = useState(null);
  const [sending, setSending] = useState(false);
  const [details, setDetails] = useState(false);
  const bottom = useRef(null);
  const lastSeen = useRef('');
  const load = () => call('chat.get', { id }).then((r) => {
    setData(r);
    const newest = r.messages.at(-1);
    if (newest && newest.id !== lastSeen.current) {
      lastSeen.current = newest.id;
      setTimeout(() => bottom.current?.scrollIntoView({ block: 'end' }), 0);
      if (newest.userId !== me.id || (r.chat.unread > 0)) call('chat.read', { id }).then(() => { chatChanged(); onChange?.(); }).catch(() => {});
    }
  }).catch((e) => { toast(translateError(e.message), 'bad'); setData({ error: true }); });
  usePoll(load, POLL_THREAD_MS, [id]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await call('chat.send', { id, text: body, replyTo: reply?.id || undefined });
      setText(''); setReply(null);
      await load(); onChange?.();
    } catch (e) { toast(translateError(e.message), 'bad'); } finally { setSending(false); }
  };
  const remove = async (m) => {
    if (!confirm(t('chat.deleteConfirm'))) return;
    try { await call('chat.deleteMessage', { id: m.id }); await load(); onChange?.(); } catch (e) { toast(translateError(e.message), 'bad'); }
  };
  const loadEarlier = async () => {
    const first = (older[0] || data.messages[0]);
    const r = await call('chat.get', { id, before: first.at });
    setOlder([...r.messages, ...older]);
    setData({ ...data, more: r.more });
  };

  if (!data) return <div className="chat-pick faint">…</div>;
  if (data.error) return <div className="chat-pick faint">{t('chat.pickChat')}</div>;
  const c = data.chat;
  const all = [...older, ...data.messages];
  const sub = c.kind === 'dm' ? t('chat.direct') : c.kind === 'position' ? t('chat.positionHelp', { name: c.name }) : t('chat.members', { count: c.memberCount });
  return (
    <>
      <div className="chat-thread-head">
        <a className="btn ghost icon sm chat-back" href="#/chat" aria-label={t('chat.back')}><Icon name="left" /></a>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="chat-thread-title">{c.name}{c.muted && <span className="badge" style={{ marginLeft: 8 }}>{t('chat.muted')}</span>}</div>
          <div className="tiny faint">{sub}</div>
        </div>
        <button className="btn ghost sm" onClick={() => setDetails(true)}><Icon name="info" />{t('chat.details')}</button>
      </div>
      <div className="chat-messages">
        {data.more && <button className="btn sm chat-earlier" onClick={loadEarlier}>{t('chat.earlier')}</button>}
        {!all.length && <div className="chat-pick faint">{t('chat.nothingYet')}</div>}
        {all.map((m, i) => {
          const mine = m.userId === me.id;
          const prev = all[i - 1];
          const grouped = prev && prev.userId === m.userId && new Date(m.at) - new Date(prev.at) < 5 * 60_000;
          const canDelete = !m.deleted && (mine || data.chat.canModerate);
          return (
            <div key={m.id} className={`chat-msg ${mine ? 'mine' : ''} ${grouped ? 'grouped' : ''}`}>
              {!mine && !grouped && c.kind !== 'dm' && <div className="chat-msg-name tiny">{m.name}</div>}
              <div className="chat-bubble">
                {m.reply && <div className="chat-quote tiny"><b>{m.reply.name}</b> {m.reply.text || t('chat.deleted')}</div>}
                {m.deleted ? <i className="faint">{t('chat.deleted')}</i> : <span className="chat-text">{m.text}</span>}
              </div>
              <div className="chat-msg-meta tiny faint">
                {when(m.at, t)}
                {!m.deleted && <button className="linkish" onClick={() => setReply(m)}>{t('chat.reply')}</button>}
                {canDelete && <button className="linkish" onClick={() => remove(m)}>{t('chat.deleteMsg')}</button>}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      <div className="chat-compose">
        {reply && (
          <div className="chat-replying tiny">
            <span style={{ flex: 1 }}>{t('chat.replyingTo', { name: reply.name })}: {reply.text.slice(0, 80)}</span>
            <button className="btn ghost icon sm" aria-label={t('chat.cancelReply')} onClick={() => setReply(null)}><Icon name="x" /></button>
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          <textarea className="input chat-input" rows={1} maxLength={TEXT_MAX} value={text} placeholder={t('chat.write')} aria-label={t('chat.write')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <button className="btn primary" disabled={sending || !text.trim()} onClick={send} aria-label={t('chat.send')}><Icon name="send" /></button>
        </div>
      </div>
      {details && <Details data={data} onClose={(changed) => { setDetails(false); if (changed) { load(); onChange?.(); } }} />}
    </>
  );
}

function Details({ data, onClose }) {
  const t = useT();
  const { call, me } = useApp();
  const [run, busy] = useAction();
  const c = data.chat;
  const [name, setName] = useState(c.name);
  const [adding, setAdding] = useState(false);
  const isGroup = c.kind === 'group';
  const act = async (fn) => { const r = await run(fn); if (r) onClose(true); };
  return (
    <Modal title={c.name} sub={c.kind === 'dm' ? t('chat.direct') : c.kind === 'position' ? t('chat.position') : t('chat.group')} onClose={() => onClose(false)}>
      <div className="col" style={{ gap: 14 }}>
        <div>
          <label className="check"><input type="checkbox" checked={c.muted} disabled={busy} onChange={(e) => act(() => call('chat.mute', { id: c.id, muted: e.target.checked }))} />{t('chat.mute')}</label>
          <div className="help">{t('chat.mutedHelp')}</div>
        </div>
        {isGroup && c.canManage && (
          <Field label={t('chat.groupName')}>
            <div className="row" style={{ gap: 8 }}>
              <input className="input" maxLength={NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} />
              <button className="btn" disabled={busy || !name.trim() || name === c.name} onClick={() => act(() => call('chat.update', { id: c.id, name }))}>{t('chat.rename')}</button>
            </div>
          </Field>
        )}
        <div>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <b>{t('chat.people')} · {data.members.length}</b>
            {isGroup && <button className="btn sm" onClick={() => setAdding(true)}><Icon name="plus" />{t('chat.addPeople')}</button>}
          </div>
          <div className="list chat-members">
            {data.members.map((p) => (
              <div key={p.id} className="list-item">
                <Avatar user={p} size="sm" /><span style={{ flex: 1 }}>{p.id === me.id ? `${p.name} (${t('chat.you')})` : p.name}</span>
                {isGroup && c.canManage && p.id !== me.id && <button className="btn ghost sm" disabled={busy} onClick={() => act(() => call('chat.update', { id: c.id, remove: [p.id] }))}>{t('chat.remove')}</button>}
              </div>
            ))}
          </div>
        </div>
        {isGroup && <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy}
          onClick={() => { if (confirm(t('chat.leaveConfirm'))) run(() => call('chat.leave', { id: c.id })).then((r) => { if (r) { location.hash = '#/chat'; onClose(true); } }); }}>
          <Icon name="logout" />{t('chat.leave')}</button>}
      </div>
      {adding && <PeoplePicker multi exclude={data.members.map((m) => m.id)} title={t('chat.addPeople')} action={t('chat.addPeople')}
        onDone={(ids) => { setAdding(false); if (ids?.length) act(() => call('chat.update', { id: c.id, add: ids })); }} />}
    </Modal>
  );
}

function NewChat({ mode, onClose }) {
  const t = useT();
  const { call, me } = useApp();
  const [run, busy] = useAction();
  const [name, setName] = useState('');
  if (mode === 'dm') {
    return <PeoplePicker title={t('chat.newMessage')} positions onDone={(ids) => onClose(ids?.[0] ? (ids[0].startsWith('pos_') ? ids[0] : dmId(me.id, ids[0])) : null)} />;
  }
  return (
    <PeoplePicker multi title={t('chat.newGroup')} action={t('chat.create')} disabled={!name.trim() || busy}
      top={<Field label={t('chat.groupName')}><input className="input" autoFocus maxLength={NAME_MAX} value={name} placeholder={t('chat.groupNamePlaceholder')} onChange={(e) => setName(e.target.value)} /></Field>}
      onDone={async (ids) => {
        if (!ids) return onClose(null);
        const r = await run(() => call('chat.create', { name, members: ids }));
        if (r) onClose(r.id);
      }} />
  );
}

/** Pick one person (a direct message) or several (a group). onDone(ids) or onDone(null) to cancel. */
function PeoplePicker({ multi, title, action, onDone, exclude = [], top = null, disabled = false, positions = false }) {
  const t = useT();
  const { call } = useApp();
  const [people, setPeople] = useState(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState([]);
  const [chats, setChats] = useState([]); // a position's chat: everyone in it (managers see every position)
  useEffect(() => {
    call('chat.people.list').then(setPeople).catch(() => setPeople([]));
    if (positions) call('chat.list', { all: true }).then((r) => setChats(r.filter((c) => c.kind === 'position'))).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (people || []).filter((p) => !exclude.includes(p.id) && (!s || p.name.toLowerCase().includes(s) || p.positions.some((x) => x.toLowerCase().includes(s))));
  }, [people, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (id) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <Modal title={title} sub={multi ? t('chat.chosen', { count: picked.length }) : t('chat.chooseOne')} onClose={() => onDone(null)}
      footer={multi ? <><span className="spacer" /><button className="btn" onClick={() => onDone(null)}>{t('common.cancel')}</button>
        <button className="btn primary" disabled={disabled || !picked.length} onClick={() => onDone(picked)}>{action}</button></> : null}>
      <div className="col" style={{ gap: 10 }}>
        {top}
        <input className="input" autoFocus={!top} placeholder={t('chat.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="list chat-people">
          {chats.filter((c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())).map((c) => (
            <div key={c.id} className="list-item click" onClick={() => onDone([c.id])}>
              <span className="chat-icon k-position"><Icon name="briefcase" size={16} /></span>
              <span style={{ flex: 1, minWidth: 0 }}><b>{c.name}</b><div className="tiny faint">{t('chat.position')} · {t('chat.members', { count: c.memberCount })}</div></span>
            </div>
          ))}
          {shown.map((p) => (
            <div key={p.id} className="list-item click" onClick={() => (multi ? toggle(p.id) : onDone([p.id]))}>
              {multi && <input type="checkbox" readOnly checked={picked.includes(p.id)} />}
              <Avatar user={p} size="sm" />
              <span style={{ flex: 1, minWidth: 0 }}><b>{p.name}</b>{p.positions.length > 0 && <div className="tiny faint">{p.positions.join(', ')}</div>}</span>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** Settings → Team chat (admins). */
export function ChatSettingsCard() {
  const t = useT();
  const { call, isAdmin } = useApp();
  const [cfg, setCfg] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { call('chat.config.get').then(setCfg).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cfg || !isAdmin) return null;
  const save = (patch) => run(() => call('chat.saveSettings', patch)).then((r) => { if (r) setCfg({ ...cfg, ...r }); });
  return (
    <div className="card card-pad col" style={{ gap: 12 }}>
      <h2>{t('chat.settingsTitle')}</h2>
      <div className="help">{t('chat.settingsHelp')}</div>
      <label className="check"><input type="checkbox" checked={cfg.on} disabled={busy} onChange={(e) => save({ on: e.target.checked })} />{t('chat.settingsOn')}</label>
      <label className="check"><input type="checkbox" checked={cfg.staffGroups} disabled={busy || !cfg.on} onChange={(e) => save({ staffGroups: e.target.checked })} />{t('chat.settingsStaffGroups')}</label>
    </div>
  );
}
