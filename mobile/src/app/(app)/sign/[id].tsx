// Read and sign a policy (My learning, and the "new policy to sign" notification): the policy in my language, then
// "I agree" and my typed full name. The server checks the name is mine and keeps it with the time (core/signoffs.js).
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { Icon } from '@/components/Icon';
import { Markdown } from '@/components/Markdown';
import { Screen } from '@/components/Screen';
import { Button, Card, Empty, Field, Loading, Notice, Row, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAction, useErrorText, useRpc } from '@/lib/hooks';
import type { SignPage } from '@/lib/learning';
import { useApp } from '@/lib/session';

export default function SignPolicy() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, date } = useI18n();
  const c = useColors();
  const errorText = useErrorText();
  const { client, me } = useApp();
  const { data: p, error, reload } = useRpc<SignPage>('signoffs.get', { pageId: id }, [id]);
  const [agree, setAgree] = useState(false);
  const [typed, setTyped] = useState('');
  const [run, busy] = useAction();
  if (!p) {
    return (
      <Screen title={t('learning.signTitle')} back bottomInset>
        {error ? <Empty icon="alert" title={errorText(error)}><Button title={t('common.retry')} onPress={reload} /></Empty> : <Loading />}
      </Screen>
    );
  }
  const day = (iso?: string | null) => (iso ? date(iso.slice(0, 10)) : '');
  const sign = () => run(() => client.call('signoffs.sign', { pageId: id, typedName: typed }), t('learning.signedThanks'));
  return (
    <Screen title={p.title} back bottomInset onRefresh={reload}>
      <Card style={{ gap: 10 }}>
        <Txt v="title" style={{ fontSize: 22 }}>{p.title}</Txt>
        {p.onlyEnglish ? <Notice tone="neutral" icon="globe" text={t('learning.onlyEnglish')} /> : null}
        <Markdown text={p.body} />
      </Card>
      {p.required ? (
        <Card style={{ gap: 12 }}>
          {p.status === 'signed' ? (
            <Row>
              <Icon name="check" size={20} color={c.ok} />
              <Txt style={{ flex: 1 }}>{t('learning.signedBy', { name: p.typedName || '', date: day(p.at) })}</Txt>
            </Row>
          ) : (
            <>
              <Txt v="title">{t('learning.signTitle')}</Txt>
              <Txt v="small" tone={p.status === 'overdue' ? 'bad' : 'muted'}>
                {p.previousAt ? t('learning.signChanged', { date: day(p.previousAt) }) : t('learning.signHelp')} {p.status === 'overdue' ? t('learning.overdueSince', { date: day(p.due) }) : t('learning.dueOn', { date: day(p.due) })}
              </Txt>
              <Pressable onPress={() => setAgree(!agree)} accessibilityRole="checkbox" accessibilityState={{ checked: agree }} style={styles.agree}>
                <Icon name={agree ? 'check' : 'x'} size={18} color={agree ? c.ok : c.text3} />
                <Txt style={{ flex: 1 }}>{t('learning.iAgree')}</Txt>
              </Pressable>
              <Field label={t('learning.typeName')} help={t('learning.typeNameHelp', { name: me.name })} value={typed} onChangeText={setTyped}
                placeholder={me.name} autoComplete="name" autoCapitalize="words" textContentType="name" />
              <Button kind="primary" icon="check" title={t('learning.sign')} busy={busy} disabled={!agree || typed.trim().length < 2} onPress={sign} />
            </>
          )}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  agree: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
});
