// One chat (core/chat.js): messages oldest first, a reply quote on answers, and a box to write at the bottom.
// Polls every 4 s while open and marks the chat read. Long-press a message to reply or delete it.
// Details: members, mute, rename and add or remove people (groups), leave.
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, AppState, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Button, Card, Empty, Field, ListRow, Loading, Row, Txt, useColors, useToast } from '@/components/ui';
import { useI18n } from '@/i18n';
import { refreshChat, type ChatMessage, type ChatPerson, type ChatThread } from '@/lib/chat';
import { confirm } from '@/lib/confirm';
import { useErrorText } from '@/lib/hooks';
import { useSession } from '@/lib/session';

export default function ChatThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, tn, stamp } = useI18n();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const errorText = useErrorText();
  const { client, boot } = useSession();
  const me = boot?.me?.id;
  const [data, setData] = useState<ChatThread | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [moreOlder, setMoreOlder] = useState(false);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [details, setDetails] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const lastSeen = useRef<string | null>(null);
  const atBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await client.call<ChatThread>('chat.get', { id });
      setData(r);
      setError(null);
      const newest = r.messages[r.messages.length - 1];
      if (newest && newest.id !== lastSeen.current) {
        lastSeen.current = newest.id;
        if (r.chat.unread > 0 || !r.readAt || newest.at > r.readAt) client.call('chat.read', { id: r.chat.id }).then(refreshChat).catch(() => {});
        if (atBottom.current) setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 50);
      }
      return r;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [client, id]);

  useEffect(() => {
    setData(null); setOlder([]); lastSeen.current = null; atBottom.current = true;
    load().then((r) => setMoreOlder(!!r?.more));
    const timer = setInterval(() => { if (AppState.currentState === 'active') load(); }, 4_000);
    return () => clearInterval(timer);
  }, [load]);

  const messages = [...older, ...(data?.messages || []).filter((m) => !older.some((o) => o.id === m.id))];

  async function loadEarlier() {
    const first = messages[0];
    if (!first) return;
    try {
      const r = await client.call<ChatThread>('chat.get', { id, before: first.at });
      setOlder((cur) => [...r.messages, ...cur]);
      setMoreOlder(r.more);
    } catch (e) { toast(errorText(e), 'bad'); }
  }

  async function send() {
    const body = text.trim();
    if (!body || sending || !data) return;
    setSending(true);
    try {
      await client.call('chat.send', { id: data.chat.id, text: body, replyTo: replyTo?.id });
      setText(''); setReplyTo(null); atBottom.current = true;
      await load();
      refreshChat();
    } catch (e) { toast(errorText(e), 'bad'); } finally { setSending(false); }
  }

  async function remove(m: ChatMessage) {
    if (!(await confirm(t('chat.deleteMsg'), t('chat.deleteConfirm'), t('chat.deleteMsg'), t('common.cancel'), true))) return;
    try {
      await client.call('chat.deleteMessage', { id: m.id });
      setOlder((cur) => cur.map((o) => (o.id === m.id ? { ...o, deleted: true, text: '' } : o)));
      await load();
    } catch (e) { toast(errorText(e), 'bad'); }
  }

  function actions(m: ChatMessage) {
    if (m.deleted || !data) return;
    const canDelete = m.userId === me || data.chat.canModerate;
    const opts = [t('chat.reply'), ...(canDelete ? [t('chat.deleteMsg')] : []), t('common.cancel')];
    const pick = (i: number) => { if (i === 0) setReplyTo(m); else if (canDelete && i === 1) remove(m); };
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: opts, cancelButtonIndex: opts.length - 1, destructiveButtonIndex: canDelete ? 1 : undefined }, pick);
    } else if (Platform.OS === 'web') {
      setReplyTo(m);
    } else {
      Alert.alert(m.name, m.text.slice(0, 80), [
        { text: t('chat.reply'), onPress: () => pick(0) },
        ...(canDelete ? [{ text: t('chat.deleteMsg'), style: 'destructive' as const, onPress: () => pick(1) }] : []),
        { text: t('common.cancel'), style: 'cancel' as const },
      ]);
    }
  }

  const title = data?.chat.name || t('chat.title');
  if (!data) {
    return (
      <Screen title={title} back bottomInset>
        {error ? <Empty icon="alert" title={errorText(error)}><Button title={t('common.retry')} onPress={load} /></Empty> : <Loading />}
      </Screen>
    );
  }

  let lastDay = '';
  return (
    <Screen title={title} back bell={false} scroll={false} contentStyle={{ flex: 1, padding: 0, gap: 0, maxWidth: undefined }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable onPress={() => setDetails(true)} accessibilityRole="button" accessibilityLabel={t('chat.details')}
          style={[styles.bar, { borderColor: c.border, backgroundColor: c.surface }]}>
          <Txt v="small" tone="muted" lines={1} style={{ flex: 1 }}>
            {data.chat.kind === 'dm' ? t('chat.direct') : `${data.chat.kind === 'position' ? t('chat.position') : t('chat.group')} · ${tn('chat.members', data.chat.memberCount)}`}
            {data.chat.muted ? ` · ${t('chat.muted')}` : ''}
          </Txt>
          <Txt v="small" tone="brand" bold>{t('chat.details')}</Txt>
        </Pressable>
        <ScrollView ref={scroller} style={{ flex: 1 }} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled"
          onScroll={(e) => { const n = e.nativeEvent; atBottom.current = n.contentOffset.y + n.layoutMeasurement.height >= n.contentSize.height - 60; }}
          scrollEventThrottle={200} onContentSizeChange={() => { if (atBottom.current) scroller.current?.scrollToEnd({ animated: false }); }}>
          {moreOlder ? <Button small kind="ghost" title={t('chat.earlier')} onPress={loadEarlier} /> : null}
          {!messages.length ? <Empty icon="message" title={t('chat.nothingYet')} body={data.chat.kind === 'position' ? t('chat.positionHelp', { name: data.chat.name }) : undefined} /> : null}
          {messages.map((m, i) => {
            const mine = m.userId === me;
            const day = m.at.slice(0, 10);
            const showDay = day !== lastDay;
            lastDay = day;
            const sameAuthor = i > 0 && messages[i - 1].userId === m.userId && !showDay;
            return (
              <View key={m.id}>
                {showDay ? <Txt v="tiny" tone="faint" style={styles.day}>{stamp(m.at).split(',')[0]}</Txt> : null}
                <Pressable onLongPress={() => actions(m)} onPress={Platform.OS === 'web' ? () => actions(m) : undefined} delayLongPress={300}
                  accessibilityHint={t('chat.reply')}
                  style={[styles.msgWrap, mine ? { alignItems: 'flex-end' } : { alignItems: 'flex-start' }, sameAuthor && { marginTop: -6 }]}>
                  {!mine && !sameAuthor && data.chat.kind !== 'dm' ? <Txt v="tiny" tone="muted" bold style={{ marginLeft: 6 }}>{m.name}</Txt> : null}
                  <View style={[styles.bubble, mine ? { backgroundColor: c.brand } : { backgroundColor: c.surface, borderColor: c.border, borderWidth: StyleSheet.hairlineWidth }]}>
                    {m.reply ? (
                      <View style={[styles.quote, { borderColor: mine ? c.onBrand : c.brand }]}>
                        <Txt v="tiny" tone={mine ? 'onBrand' : 'muted'} bold>{m.reply.name}</Txt>
                        <Txt v="tiny" tone={mine ? 'onBrand' : 'muted'} lines={2}>{m.reply.text || t('chat.deleted')}</Txt>
                      </View>
                    ) : null}
                    {m.deleted ? <Txt tone={mine ? 'onBrand' : 'faint'} style={{ fontStyle: 'italic' }}>{t('chat.deleted')}</Txt>
                      : <Txt tone={mine ? 'onBrand' : 'text'}>{m.text}</Txt>}
                  </View>
                  <Txt v="tiny" tone="faint" style={{ marginHorizontal: 6 }}>{stamp(m.at)}</Txt>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <View style={[styles.composer, { borderColor: c.border, backgroundColor: c.surface, paddingBottom: 8 + insets.bottom }]}>
          {replyTo ? (
            <Row gap={8} style={{ paddingHorizontal: 4 }}>
              <Icon name="message" size={14} color={c.text2} />
              <Txt v="small" tone="muted" lines={1} style={{ flex: 1 }}>{t('chat.replyingTo', { name: replyTo.name })}: {replyTo.text}</Txt>
              <Pressable onPress={() => setReplyTo(null)} accessibilityRole="button" accessibilityLabel={t('common.cancel')} hitSlop={8}><Icon name="x" size={16} color={c.text2} /></Pressable>
            </Row>
          ) : null}
          <Row gap={8}>
            <TextInput value={text} onChangeText={setText} placeholder={t('chat.write')} placeholderTextColor={c.text3} multiline maxLength={2000}
              style={[styles.input, { color: c.text, borderColor: c.border, backgroundColor: c.bg }]} accessibilityLabel={t('chat.write')}
              onKeyPress={(e) => {
                // On the web build, Enter sends and Shift+Enter makes a new line (like the website).
                const ev = e.nativeEvent as unknown as { key: string; shiftKey?: boolean };
                if (Platform.OS === 'web' && ev.key === 'Enter' && !ev.shiftKey) { (e as unknown as { preventDefault: () => void }).preventDefault(); send(); }
              }} />
            <Pressable onPress={send} disabled={!text.trim() || sending} accessibilityRole="button" accessibilityLabel={t('chat.send')}
              style={[styles.sendBtn, { backgroundColor: c.brand, opacity: !text.trim() || sending ? 0.5 : 1 }]}>
              <Icon name="send" size={20} color={c.onBrand} />
            </Pressable>
          </Row>
        </View>
      </KeyboardAvoidingView>
      <Details visible={details} onClose={() => setDetails(false)} data={data} me={me} reload={load} />
    </Screen>
  );
}

function Details({ visible, onClose, data, me, reload }: { visible: boolean; onClose: () => void; data: ChatThread; me?: string; reload: () => Promise<unknown> }) {
  const { t, tn } = useI18n();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const errorText = useErrorText();
  const { client } = useSession();
  const [name, setName] = useState(data.chat.name);
  const [adding, setAdding] = useState(false);
  const [people, setPeople] = useState<ChatPerson[] | null>(null);
  const [q, setQ] = useState('');
  const { chat, members } = data;
  const isGroup = chat.kind === 'group';

  useEffect(() => { setName(data.chat.name); }, [data.chat.name]);
  useEffect(() => {
    if (adding && !people) client.call<ChatPerson[]>('chat.people.list').then(setPeople).catch((e) => toast(errorText(e), 'bad'));
  }, [adding, people, client, toast, errorText]);

  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); await reload(); refreshChat(); } catch (e) { toast(errorText(e), 'bad'); }
  };
  const inChat = new Set(members.map((m) => m.id));
  const candidates = (people || []).filter((p) => !inChat.has(p.id) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} transparent={Platform.OS === 'web'}>
      <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: Platform.OS === 'ios' ? 12 : insets.top }}>
        <Row style={{ padding: 16, paddingBottom: 8 }}>
          <Txt v="h2" style={{ flex: 1 }} lines={1}>{chat.name}</Txt>
          <Button small title={t('common.done')} onPress={onClose} />
        </Row>
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 12, paddingBottom: 24 + insets.bottom }} keyboardShouldPersistTaps="handled">
          {chat.kind === 'position' ? <Txt v="small" tone="muted">{t('chat.positionHelp', { name: chat.name })}</Txt> : null}
          <Card pad={false} style={{ overflow: 'hidden' }}>
            <ListRow icon={chat.muted ? 'bell' : 'ban'} title={chat.muted ? t('chat.unmute') : t('chat.mute')} sub={chat.muted ? t('chat.mutedHelp') : undefined}
              onPress={() => run(() => client.call('chat.mute', { id: chat.id, muted: !chat.muted }))} chevron={false} />
          </Card>
          {isGroup && chat.canManage ? (
            <Card style={{ gap: 8 }}>
              <Field label={t('chat.groupName')} value={name} onChangeText={setName} maxLength={60} />
              <Button small title={t('common.save')} disabled={!name.trim() || name.trim() === chat.name}
                onPress={() => run(() => client.call('chat.update', { id: chat.id, name: name.trim() }))} />
            </Card>
          ) : null}
          <Txt v="small" tone="muted" bold>{t('chat.people')} · {tn('chat.members', members.length)}</Txt>
          <Card pad={false} style={{ overflow: 'hidden' }}>
            {members.map((m) => (
              <ListRow key={m.id} icon="user" title={m.id === me ? `${m.name} (${t('chat.you')})` : m.name} chevron={false}
                right={isGroup && chat.canManage && m.id !== me ? (
                  <Button small kind="danger" title={t('chat.remove')} onPress={() => run(() => client.call('chat.update', { id: chat.id, remove: [m.id] }))} />
                ) : undefined} />
            ))}
          </Card>
          {isGroup ? (
            adding ? (
              <Card style={{ gap: 8 }}>
                <Field label={t('chat.addPeople')} value={q} onChangeText={setQ} placeholder={t('chat.search')} autoCorrect={false} />
                {!people ? <Loading /> : candidates.slice(0, 40).map((p) => (
                  <ListRow key={p.id} icon="plus" title={p.name} sub={p.positions.join(', ') || undefined} chevron={false}
                    onPress={() => run(() => client.call('chat.update', { id: chat.id, add: [p.id] }))} />
                ))}
              </Card>
            ) : <Button icon="plus" title={t('chat.addPeople')} onPress={() => setAdding(true)} />
          ) : null}
          {isGroup ? (
            <Button kind="danger" title={t('chat.leave')} onPress={async () => {
              if (!(await confirm(t('chat.leave'), t('chat.leaveConfirm'), t('chat.leave'), t('common.cancel'), true))) return;
              try { await client.call('chat.leave', { id: chat.id }); refreshChat(); onClose(); router.back(); } catch (e) { toast(errorText(e), 'bad'); }
            }} />
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  list: { padding: 12, gap: 10, maxWidth: 720, width: '100%', alignSelf: 'center' },
  day: { alignSelf: 'center', marginVertical: 4 },
  msgWrap: { gap: 3 },
  bubble: { maxWidth: '85%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 8, opacity: 0.85 },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 8, gap: 6 },
  input: { flex: 1, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, paddingTop: 9, paddingBottom: 9, fontSize: 16, maxHeight: 120 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
});
