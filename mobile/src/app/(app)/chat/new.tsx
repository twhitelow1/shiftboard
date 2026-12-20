// Start a chat (core/chat.js). mode=dm: pick one person (or, for managers, a position's chat) and the first
// message makes it. mode=group: a name and the people in it.
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Button, Card, Empty, Field, ListRow, Loading, Txt, useColors, useToast } from '@/components/ui';
import { useI18n } from '@/i18n';
import { refreshChat, type ChatPerson, type ChatRow } from '@/lib/chat';
import { useErrorText, useRpc } from '@/lib/hooks';
import { useSession } from '@/lib/session';

export default function NewChat() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const group = mode === 'group';
  const { t, tn } = useI18n();
  const c = useColors();
  const toast = useToast();
  const errorText = useErrorText();
  const { client, isMgr } = useSession();
  const { data: people, error } = useRpc<ChatPerson[]>('chat.people.list');
  const { data: chats } = useRpc<ChatRow[]>('chat.list', { all: true }, [], !group && isMgr);
  const [q, setQ] = useState('');
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [to, setTo] = useState<ChatPerson | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const needle = q.trim().toLowerCase();
  const match = (s: string) => !needle || s.toLowerCase().includes(needle);
  const list = (people || []).filter((p) => match(p.name) || p.positions.some(match));
  const positions = (chats || []).filter((r) => r.kind === 'position' && match(r.name));

  async function start() {
    setBusy(true);
    try {
      if (group) {
        const r = await client.call<ChatRow>('chat.create', { name: name.trim(), members: picked });
        refreshChat();
        router.replace({ pathname: '/chat/[id]', params: { id: r.id } });
      } else if (to) {
        const r = await client.call<{ chat: ChatRow }>('chat.send', { to: to.id, text });
        refreshChat();
        router.replace({ pathname: '/chat/[id]', params: { id: r.chat.id } });
      }
    } catch (e) { toast(errorText(e), 'bad'); } finally { setBusy(false); }
  }

  const title = group ? t('chat.newGroup') : t('chat.newMessage');
  if (!people) return <Screen title={title} back bottomInset>{error ? <Empty icon="alert" title={errorText(error)} /> : <Loading />}</Screen>;

  if (!group && to) {
    return (
      <Screen title={to.name} back bottomInset footer={<Button kind="primary" block icon="send" title={t('chat.send')} busy={busy} disabled={!text.trim()} onPress={start} />}>
        <Card style={{ gap: 10 }}>
          <Txt v="small" tone="muted">{t('chat.direct')} · {to.name}</Txt>
          <Field label={t('chat.write')} value={text} onChangeText={setText} multiline maxLength={2000} autoFocus />
          <Button small kind="ghost" title={t('common.back')} onPress={() => setTo(null)} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen title={title} back bottomInset
      footer={group ? <Button kind="primary" block title={t('chat.create')} busy={busy} disabled={!name.trim() || !picked.length} onPress={start} /> : undefined}>
      {group ? <Field label={t('chat.groupName')} value={name} onChangeText={setName} placeholder={t('chat.groupNamePlaceholder')} maxLength={60} /> : null}
      <Field label={t('chat.search')} value={q} onChangeText={setQ} autoCorrect={false} autoCapitalize="none" />
      {group && picked.length ? <Txt v="small" tone="brand" bold>{tn('chat.chosen', picked.length)}</Txt> : null}
      {positions.length ? (
        <Card pad={false} style={{ overflow: 'hidden' }}>
          {positions.map((r) => (
            <ListRow key={r.id} icon="grid" title={r.name} sub={t('chat.position')} onPress={() => router.replace({ pathname: '/chat/[id]', params: { id: r.id } })} />
          ))}
        </Card>
      ) : null}
      <Card pad={false} style={{ overflow: 'hidden' }}>
        {list.map((p) => {
          const on = picked.includes(p.id);
          return (
            <ListRow key={p.id} icon="user" title={p.name} sub={p.positions.join(', ') || undefined} selected={group ? on : undefined}
              chevron={!group}
              right={group ? <Icon name={on ? 'check' : 'plus'} size={20} color={on ? c.brand : c.text3} /> : undefined}
              onPress={() => (group ? setPicked((cur) => (on ? cur.filter((x) => x !== p.id) : [...cur, p.id])) : setTo(p))} />
          );
        })}
      </Card>
    </Screen>
  );
}
