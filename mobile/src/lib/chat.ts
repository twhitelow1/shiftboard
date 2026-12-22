// Team chat's unread badge (chat.summary, core/chat.js): one poller for the whole app, however many screens show
// Also the shapes of the team chat's answers.
// the header's chat button. Every 30 s while the app is open, and right away after a chat is read or a message sent.
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { useSession } from '@/lib/session';

export type ChatSummary = { on: boolean; unread: number; chats: number };
type Caller = { call<T>(method: string, args?: object): Promise<T> };

let state: ChatSummary = { on: false, unread: 0, chats: 0 };
const listeners = new Set<(s: ChatSummary) => void>();
let caller: Caller | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** Ask the server now (after reading a chat or sending). */
export function refreshChat() {
  if (!caller) return;
  caller.call<ChatSummary>('chat.summary').then((s) => { state = s; listeners.forEach((l) => l(s)); }).catch(() => {});
}

export function useChatSummary(): ChatSummary {
  const { client, token } = useSession();
  const [s, setS] = useState(state);
  useEffect(() => {
    if (!token) return undefined;
    caller = client as unknown as Caller;
    listeners.add(setS);
    if (!timer) {
      refreshChat();
      timer = setInterval(() => { if (AppState.currentState === 'active') refreshChat(); }, 30_000);
    }
    return () => {
      listeners.delete(setS);
      if (!listeners.size && timer) { clearInterval(timer); timer = null; }
    };
  }, [client, token]);
  return s;
}
export type ChatRow = {
  id: string; kind: 'dm' | 'group' | 'position'; name: string; jobCodeId: string | null; otherId: string | null;
  memberCount: number; lastAt: string | null; lastText: string; lastBy: string; lastMine: boolean; unread: number; muted: boolean; holds: boolean;
};
export type ChatMessage = {
  id: string; chatId: string; userId: string; name: string; text: string; at: string; deleted: boolean; replyTo: string | null;
  reply?: { name: string; text: string } | null;
};
export type ChatThread = {
  chat: ChatRow & { createdBy: string | null; canManage: boolean; canModerate: boolean };
  members: { id: string; name: string }[];
  messages: ChatMessage[];
  more: boolean;
  readAt: string | null;
};
export type ChatPerson = { id: string; name: string; positions: string[] };
export type ChatConfig = { on: boolean; staffGroups: boolean; canGroup: boolean; canModerate: boolean; isAdmin: boolean };

export const chatIcon = (kind: ChatRow['kind']) => (kind === 'dm' ? 'user' : kind === 'position' ? 'grid' : 'users') as 'user' | 'grid' | 'users';
