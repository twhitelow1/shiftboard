// Team chat: direct messages, groups and position chats (core/chat.js), newest first. Polls every 10 s while open.
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { AppState, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Button, Card, Empty, ListRow, Loading, Row, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { chatIcon, refreshChat, type ChatConfig, type ChatRow } from '@/lib/chat';
import { useErrorText, useRpc } from '@/lib/hooks';



export default function ChatList() {
  const { t, stamp } = useI18n();
  const c = useColors();
  const errorText = useErrorText();
  const { data: cfg } = useRpc<ChatConfig>('chat.config.get');
  const { data, error, reload } = useRpc<ChatRow[]>('chat.list', {}, [], cfg?.on !== false);
  useFocusEffect(useCallback(() => { reload(); refreshChat(); }, [reload]));
  useEffect(() => {
    const id = setInterval(() => { if (AppState.currentState === 'active') reload(); }, 10_000);
    return () => clearInterval(id);
  }, [reload]);

  if (cfg && !cfg.on) return <Screen title={t('chat.title')} back bottomInset><Empty icon="message" title={t('chat.off')} /></Screen>;
  return (
    <Screen title={t('chat.title')} back bottomInset onRefresh={reload}>
      <Row gap={8}>
        <Button kind="primary" icon="send" title={t('chat.newMessage')} onPress={() => router.push({ pathname: '/chat/new', params: { mode: 'dm' } })} style={{ flex: 1 }} />
        {cfg?.canGroup ? <Button icon="users" title={t('chat.newGroup')} onPress={() => router.push({ pathname: '/chat/new', params: { mode: 'group' } })} style={{ flex: 1 }} /> : null}
      </Row>
      {!data ? (error ? <Empty icon="alert" title={errorText(error)}><Button title={t('common.retry')} onPress={reload} /></Empty> : <Loading />)
        : !data.length ? <Empty icon="message" title={t('chat.noChats')} body={t('chat.noChatsBody')} />
        : (
          <Card pad={false} style={{ overflow: 'hidden' }}>
            {data.map((r) => (
              <ListRow key={r.id} icon={chatIcon(r.kind)} title={r.name}
                sub={r.lastText ? `${r.lastMine ? t('chat.you') : r.lastBy}: ${r.lastText}` : r.kind === 'position' ? t('chat.position') : t('chat.nothingYet')}
                label={r.unread ? `${r.name}, ${r.unread}` : r.name}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: r.id } })}
                right={(
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    {r.lastAt ? <Txt v="tiny" tone="faint">{stamp(r.lastAt)}</Txt> : null}
                    <Row gap={4}>
                      {r.muted ? <Icon name="ban" size={14} color={c.text3} /> : null}
                      {r.unread > 0 ? <View style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: r.muted ? c.text3 : c.brand, alignItems: 'center', justifyContent: 'center' }}><Txt v="tiny" tone="onBrand" bold>{r.unread > 99 ? '99+' : String(r.unread)}</Txt></View> : null}
                    </Row>
                  </View>
                )} />
            ))}
          </Card>
        )}
    </Screen>
  );
}
