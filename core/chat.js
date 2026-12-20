// Team chat: direct messages between any two people, group chats anyone makes, and a chat for every position
// (Server, Bartender, Line cook…) whose members are whoever holds that position, kept up to date by itself.
// Shared by the server and the in-browser demo. No plan or role feature of its own: everyone signed in can chat,
// and an admin can turn it off (settings.chat.off) or keep group-making to managers (settings.chat.staffGroups false).
//
//   kinds     dm        two people; id dm_<a>_<b> (the two user ids, sorted). Made on the first message.
//             group     a name and a member list; any member adds people, the maker and managers rename and remove.
//             position  id pos_<jobCodeId>; members: active people holding that position, plus managers (who can read
//                       and post in every position chat, muted by default in the ones they don't hold). Made on the
//                       first message, so the list shows it from the start.
//   unread    per person, from the time they last read the chat (chatReads <chatId>|<userId>: at, muted).
//             A muted chat counts as unread in its own row, not in the badge, and sends no alerts.
//   alerts    one in-app notification per chat until it's read (the phone and email copies follow the person's own
//             settings, server/channels.js and server/notify-email.js); never a text (texts are schedule alerts only).
//   moderation   people delete their own messages; managers delete any message in group and position chats.
//             Direct messages stay between the two people: nobody else reads them.
//
// Data: chats { id, kind, name, members, jobCodeId, createdBy, createdAt, lastAt, lastText, lastBy }
//       chatMessages { id, chatId, userId, text, at, replyTo, deletedAt, deletedBy }
//       chatReads { id: '<chatId>|<userId>', chatId, userId, at, muted }
import { uid } from './store.js';
import { canManageSchedule, canChangeSettings } from './roles.js';

export const TEXT_MAX = 2000;
export const NAME_MAX = 60;
export const GROUP_MAX = 100;
export const PAGE = 50;
const SNIPPET = 120;
const RATE = { count: 20, ms: 60_000 }; // at most 20 messages a minute per person

const cleanText = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim().slice(0, max);
const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export const dmId = (a, b) => `dm_${[a, b].sort().join('_')}`;
export const positionId = (jobCodeId) => `pos_${jobCodeId}`;
const readId = (chatId, userId) => `${chatId}|${userId}`;

/** The restaurant's chat settings: { on, staffGroups }. */
export function chatSettings(settings) {
  const c = settings?.chat || {};
  return { on: c.off !== true, staffGroups: c.staffGroups !== false };
}

export function chatApi({ store, now, settings, fail, needAuth, needAdmin, putSettings, notify }) {
  const active = (u) => u && u.active !== false;
  const userById = (id) => store.get('users', id);
  const nameOf = (id) => userById(id)?.name || '';
  const isMgr = (u) => canManageSchedule(u);
  const holds = (u, jobCodeId) => (u?.jobCodes || []).some((j) => j.jobCodeId === jobCodeId);
  const jobs = () => store.list('jobCodes', (j) => !j.archived).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  function needChat(actor) {
    needAuth(actor);
    if (!chatSettings(settings()).on) fail(403, 'Chat is turned off for this restaurant');
  }

  /** Who is in a chat now (active people only). */
  function membersOf(chat) {
    if (chat.kind === 'position') {
      return store.list('users', (u) => active(u) && (holds(u, chat.jobCodeId) || isMgr(u))).map((u) => u.id);
    }
    return (chat.members || []).filter((id) => active(userById(id)));
  }
  const isMember = (actor, chat) => {
    if (chat.kind === 'position') return holds(actor, chat.jobCodeId) || isMgr(actor);
    return (chat.members || []).includes(actor.id);
  };

  /** A chat by id, including the ones not made yet (a position chat, a direct message): null when there's none. */
  function chatById(id) {
    const doc = store.get('chats', id);
    if (doc) return doc;
    const pos = /^pos_(.+)$/.exec(String(id || ''));
    if (pos) {
      const job = store.get('jobCodes', pos[1]);
      return job && !job.archived ? { id, kind: 'position', jobCodeId: job.id, name: job.name, virtual: true } : null;
    }
    const rest = /^dm_(.+)$/.exec(String(id || ''))?.[1];
    for (let i = rest ? rest.indexOf('_') : -1; i > 0; i = rest.indexOf('_', i + 1)) { // user ids can hold underscores: try each split
      const a = rest.slice(0, i), b = rest.slice(i + 1);
      if (userById(a) && userById(b) && a !== b && dmId(a, b) === id) return { id, kind: 'dm', members: [a, b], virtual: true };
    }
    return null;
  }
  function chatFor(actor, id) {
    const chat = chatById(id);
    if (!chat || !isMember(actor, chat)) fail(404, 'Chat not found');
    return chat;
  }
  /** Make a chat that was only virtual, on its first message. */
  function materialize(chat) {
    if (!chat.virtual) return chat;
    const { virtual, ...doc } = chat;
    return store.insert('chats', { ...doc, createdAt: now().toISOString(), lastAt: null });
  }

  const readOf = (chatId, userId) => store.get('chatReads', readId(chatId, userId));
  function setRead(chatId, userId, patch) {
    const id = readId(chatId, userId);
    return store.get('chatReads', id) ? store.update('chatReads', id, patch) : store.insert('chatReads', { id, chatId, userId, ...patch });
  }
  /** Muted: their own choice, else muted by default in a position chat they read only as a manager. */
  const mutedFor = (chat, u) => {
    const r = readOf(chat.id, u.id);
    if (r && typeof r.muted === 'boolean') return r.muted;
    return chat.kind === 'position' && !holds(u, chat.jobCodeId);
  };
  const messagesOf = (chatId) => store.list('chatMessages', (m) => m.chatId === chatId);
  function unreadOf(chat, userId, msgs = messagesOf(chat.id)) {
    const at = readOf(chat.id, userId)?.at || '';
    return msgs.filter((m) => m.userId !== userId && !m.deletedAt && m.at > at).length;
  }

  /** The chat's name for this person: the other person's name in a direct message. */
  function titleFor(chat, actor) {
    if (chat.kind === 'dm') return nameOf((chat.members || []).find((id) => id !== actor.id) || actor.id) || '—';
    if (chat.kind === 'position') return store.get('jobCodes', chat.jobCodeId)?.name || chat.name || '—';
    return chat.name || '—';
  }

  function row(chat, actor) {
    const msgs = chat.virtual ? [] : messagesOf(chat.id);
    const other = chat.kind === 'dm' ? (chat.members || []).find((id) => id !== actor.id) : null;
    return {
      id: chat.id, kind: chat.kind, name: titleFor(chat, actor), jobCodeId: chat.jobCodeId || null, otherId: other || null,
      memberCount: membersOf(chat).length, lastAt: chat.lastAt || null, lastText: chat.lastText || '', lastBy: chat.lastBy ? firstName(nameOf(chat.lastBy)) : '',
      lastMine: chat.lastBy === actor.id, unread: unreadOf(chat, actor.id, msgs), muted: mutedFor(chat, actor),
      holds: chat.kind === 'position' ? holds(actor, chat.jobCodeId) : true,
    };
  }

  /** Every chat this person is in: theirs, then the position chats (made or not). */
  function chatsOf(actor) {
    const made = store.list('chats', (c) => isMember(actor, c));
    const seen = new Set(made.map((c) => c.id));
    const positions = jobs().map((j) => chatById(positionId(j.id))).filter((c) => c && !seen.has(c.id) && isMember(actor, c));
    return [...made.filter((c) => c.kind !== 'position' || !store.get('jobCodes', c.jobCodeId)?.archived), ...positions];
  }

  const view = (m) => ({
    id: m.id, chatId: m.chatId, userId: m.userId, name: nameOf(m.userId), text: m.deletedAt ? '' : m.text, at: m.at,
    deleted: !!m.deletedAt, replyTo: m.replyTo || null,
  });

  /** Tell the others: one unread notification per chat per person; muted chats and the sender are skipped. */
  function alert(chat, sender, text) {
    const title = chat.kind === 'dm' ? firstName(sender.name) : `${firstName(sender.name)} · ${chat.kind === 'position' ? titleFor(chat, sender) : chat.name}`;
    const body = `${title}: ${clip(oneLine(text, SNIPPET + 10), SNIPPET)}`;
    const to = membersOf(chat).filter((id) => id !== sender.id).filter((id) => {
      const u = userById(id);
      if (!u || mutedFor(chat, u)) return false;
      return !store.list('notifications', (n) => n.userId === id && n.chatId === chat.id && !n.read).length;
    });
    if (to.length) notify(to, body, `#/chat/${chat.id}`, { chatId: chat.id, noText: true });
  }

  function send(actor, chat, text, replyTo) {
    const t = cleanText(text, TEXT_MAX);
    if (!t) fail(400, 'Write a message');
    const since = new Date(now().getTime() - RATE.ms).toISOString();
    if (store.list('chatMessages', (m) => m.userId === actor.id && m.at > since).length >= RATE.count) fail(429, 'Slow down: too many messages in a minute');
    const doc = materialize(chat);
    const reply = replyTo ? store.get('chatMessages', replyTo) : null;
    const at = now().toISOString();
    const m = store.insert('chatMessages', { id: uid('msg'), chatId: doc.id, userId: actor.id, text: t, at, ...(reply && reply.chatId === doc.id ? { replyTo: reply.id } : {}) });
    store.update('chats', doc.id, { lastAt: at, lastText: clip(oneLine(t, SNIPPET + 10), SNIPPET), lastBy: actor.id });
    // Posting in a chat muted only by default (a manager in another position's chat) turns its alerts on, for the replies.
    const r = readOf(doc.id, actor.id);
    setRead(doc.id, actor.id, { at, ...(typeof r?.muted !== 'boolean' && mutedFor(doc, actor) ? { muted: false } : {}) });
    alert(doc, actor, t);
    return { chat: row(store.get('chats', doc.id), actor), message: view(m) };
  }

  const canGroup = (actor) => isMgr(actor) || chatSettings(settings()).staffGroups;
  const canManageGroup = (actor, chat) => chat.kind === 'group' && (chat.createdBy === actor.id || isMgr(actor));
  function cleanMembers(ids, { min = 0 } = {}) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((id) => active(userById(id)));
    if (list.length < min) fail(400, 'Add at least one person');
    if (list.length > GROUP_MAX) fail(400, 'A group can have up to 100 people');
    return list;
  }

  return {
    /** What this person can do here, and whether chat is on. */
    'chat.config.get': (actor) => {
      needAuth(actor);
      const c = chatSettings(settings());
      return { ...c, canGroup: c.on && canGroup(actor), canModerate: isMgr(actor), isAdmin: canChangeSettings(actor) };
    },
    /** For the badge: unread messages in chats that aren't muted. Cheap enough to poll. */
    'chat.summary': (actor) => {
      needAuth(actor);
      if (!chatSettings(settings()).on) return { on: false, unread: 0, chats: 0 };
      const rows = chatsOf(actor).filter((c) => !c.virtual && !mutedFor(c, actor)).map((c) => unreadOf(c, actor.id));
      return { on: true, unread: rows.reduce((s, n) => s + n, 0), chats: rows.filter(Boolean).length };
    },
    /** The chat list, newest first; position chats with nothing yet at the end. */
    'chat.list': (actor, { all } = {}) => {
      needChat(actor);
      // A manager's list leaves out the empty chats of positions they don't hold (all: true includes them, for New message).
      return chatsOf(actor).filter((c) => all === true || c.kind !== 'position' || c.lastText || holds(actor, c.jobCodeId)).map((c) => row(c, actor))
        .sort((a, b) => (b.lastAt || '').localeCompare(a.lastAt || '') || a.name.localeCompare(b.name));
    },
    /** People to message or add to a group. */
    'chat.people.list': (actor) => {
      needChat(actor);
      const jobName = new Map(jobs().map((j) => [j.id, j.name]));
      return store.list('users', (u) => active(u) && u.id !== actor.id && u.role !== 'events')
        .map((u) => ({ id: u.id, name: u.name, positions: (u.jobCodes || []).map((j) => jobName.get(j.jobCodeId)).filter(Boolean) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    /** One chat: its row, its members and a page of messages (oldest first). before: an earlier page. */
    'chat.get': (actor, { id, before } = {}) => {
      needChat(actor);
      const chat = chatFor(actor, id);
      let msgs = chat.virtual ? [] : messagesOf(chat.id).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
      if (before) msgs = msgs.filter((m) => m.at < String(before));
      const page = msgs.slice(-PAGE);
      const replies = new Map(page.filter((m) => m.replyTo).map((m) => [m.replyTo, store.get('chatMessages', m.replyTo)]));
      return {
        chat: { ...row(chat, actor), createdBy: chat.createdBy || null, canManage: canManageGroup(actor, chat), canModerate: chat.kind !== 'dm' && isMgr(actor) },
        members: membersOf(chat).map((uid2) => ({ id: uid2, name: nameOf(uid2) })).sort((a, b) => a.name.localeCompare(b.name)),
        messages: page.map((m) => ({ ...view(m), reply: m.replyTo && replies.get(m.replyTo) ? { name: nameOf(replies.get(m.replyTo).userId), text: replies.get(m.replyTo).deletedAt ? '' : clip(oneLine(replies.get(m.replyTo).text, 90), 80) } : null })),
        more: msgs.length > page.length,
        readAt: readOf(chat.id, actor.id)?.at || null,
      };
    },
    /** Send. To an existing chat (id), or a direct message to a person (to), made on the first message. */
    'chat.send': (actor, { id, to, text, replyTo } = {}) => {
      needChat(actor);
      let chat;
      if (to) {
        if (to === actor.id) fail(400, 'Pick someone else');
        if (!active(userById(to))) fail(404, 'Person not found');
        chat = chatById(dmId(actor.id, to));
      } else chat = chatFor(actor, id);
      return send(actor, chat, text, replyTo);
    },
    /** Read up to now: the badge drops, and the chat's notifications are marked read. */
    'chat.read': (actor, { id } = {}) => {
      needChat(actor);
      const chat = chatFor(actor, id);
      const at = now().toISOString();
      setRead(chat.id, actor.id, { at });
      for (const n of store.list('notifications', (x) => x.userId === actor.id && x.chatId === chat.id && !x.read)) store.update('notifications', n.id, { read: true });
      return { ok: true, at };
    },
    'chat.mute': (actor, { id, muted } = {}) => {
      needChat(actor);
      const chat = chatFor(actor, id);
      setRead(chat.id, actor.id, { muted: muted === true });
      return { ok: true, muted: muted === true };
    },
    'chat.create': (actor, { name, members } = {}) => {
      needChat(actor);
      if (!canGroup(actor)) fail(403, 'Only managers can start group chats here');
      const n = oneLine(name, NAME_MAX);
      if (!n) fail(400, 'Name the group');
      const list = cleanMembers([actor.id, ...(Array.isArray(members) ? members : [])], { min: 2 });
      const at = now().toISOString();
      const chat = store.insert('chats', { id: uid('cht'), kind: 'group', name: n, members: list, createdBy: actor.id, createdAt: at, lastAt: at, lastText: '', lastBy: null });
      setRead(chat.id, actor.id, { at });
      return row(chat, actor);
    },
    /** A group's name and people. Anyone in it adds people; the maker and managers rename and remove. */
    'chat.update': (actor, { id, name, add, remove } = {}) => {
      needChat(actor);
      const chat = chatFor(actor, id);
      if (chat.kind !== 'group') fail(400, 'Only group chats can be changed');
      const manage = canManageGroup(actor, chat);
      const patch = {};
      if (name !== undefined) {
        if (!manage) fail(403, 'Only the person who made the group or a manager can rename it');
        const n = oneLine(name, NAME_MAX);
        if (!n) fail(400, 'Name the group');
        patch.name = n;
      }
      let members = [...chat.members];
      if (add?.length) members = cleanMembers([...members, ...add]);
      if (remove?.length) {
        if (!manage) fail(403, 'Only the person who made the group or a manager can remove people');
        members = members.filter((m) => !remove.includes(m));
      }
      if (add?.length || remove?.length) patch.members = members;
      return row(Object.keys(patch).length ? store.update('chats', chat.id, patch) : chat, actor);
    },
    'chat.leave': (actor, { id } = {}) => {
      needChat(actor);
      const chat = chatFor(actor, id);
      if (chat.kind !== 'group') fail(400, 'You can leave group chats only');
      store.update('chats', chat.id, { members: chat.members.filter((m) => m !== actor.id) });
      return { ok: true };
    },
    /** Delete a message: your own anywhere; managers any in group and position chats. */
    'chat.deleteMessage': (actor, { id } = {}) => {
      needChat(actor);
      const m = store.get('chatMessages', id);
      const chat = m && chatById(m.chatId);
      if (!m || !chat || !isMember(actor, chat)) fail(404, 'Message not found');
      if (m.userId !== actor.id && !(chat.kind !== 'dm' && isMgr(actor))) fail(403, 'You can delete your own messages only');
      if (!m.deletedAt) store.update('chatMessages', m.id, { deletedAt: now().toISOString(), deletedBy: actor.id });
      if (chat.lastBy && chat.lastText) {
        const last = messagesOf(chat.id).filter((x) => !x.deletedAt && x.id !== m.id).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
        store.update('chats', chat.id, { lastText: last ? clip(oneLine(last.text, SNIPPET + 10), SNIPPET) : '', lastBy: last?.userId || null });
      }
      return { ok: true };
    },
    /** Admins: chat on or off, and whether staff can start group chats. */
    'chat.saveSettings': (actor, { on, staffGroups } = {}) => {
      needAdmin(actor);
      const cur = settings().chat || {};
      const next = { ...cur, ...(typeof on === 'boolean' ? { off: !on } : {}), ...(typeof staffGroups === 'boolean' ? { staffGroups } : {}) };
      putSettings({ chat: next });
      return chatSettings({ chat: next });
    },
  };
}
