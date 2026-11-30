// My learning (Menu training's to-do, More → My learning, and the "policy to sign" / onboarding notifications): policies
// to read and sign, my onboarding checklist (sign, read, or take its quizzes), my points & badges and the leaderboard when
// the restaurant has them on. Like the website's #/learning; making quizzes and policies stays on the website.
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Icon, type IconName } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Badge, Button, Card, Empty, ListRow, Loading, Notice, Row, Txt, useColors } from '@/components/ui';
import { useI18n, type MsgKey } from '@/i18n';
import { useAction, useErrorText, useRpc } from '@/lib/hooks';
import type { BadgeKey, Board, Checklist, Points, SignList } from '@/lib/learning';
import { useApp } from '@/lib/session';

const BADGE_ICON: Record<BadgeKey, IconName> = { firstQuiz: 'quiz', quizPro: 'book', perfect: 'star', onTime: 'clock', onboarded: 'check', caughtUp: 'shield' };

export default function Learning() {
  const { t, tn, date } = useI18n();
  const c = useColors();
  const errorText = useErrorText();
  const { client, me } = useApp();
  const sign = useRpc<SignList>('signoffs.list');
  const onb = useRpc<{ checklists: Checklist[] }>('onboarding.my.get');
  const points = useRpc<Points>('points.person.get');
  const board = useRpc<Board>('points.leaderboard.get');
  const [run, busy] = useAction();
  const reload = () => { sign.reload(); onb.reload(); points.reload(); board.reload(); };
  const day = (iso?: string | null) => (iso ? date(iso.slice(0, 10)) : '');
  const startQuiz = async (quizId: string) => {
    const att = await run(() => client.call<{ id: string }>('quiz.start', { quizId }));
    if (att) router.push({ pathname: '/quiz/[id]', params: { id: att.id } });
  };
  const openSign = (id: string) => router.push({ pathname: '/sign/[id]', params: { id } });

  if (sign.error && !sign.data) {
    return <Screen title={t('learning.title')} back bottomInset><Empty icon="alert" title={errorText(sign.error)}><Button title={t('common.retry')} onPress={reload} /></Empty></Screen>;
  }
  if (!sign.data || !onb.data) return <Screen title={t('learning.title')} back bottomInset><Loading label={t('common.loading')} /></Screen>;
  const toSign = sign.data.pages.filter((p) => p.status !== 'signed');
  const signed = sign.data.pages.filter((p) => p.status === 'signed');
  return (
    <Screen title={t('learning.title')} back bottomInset onRefresh={reload}>
      <Card style={{ gap: 8 }}>
        <Row>
          <Icon name="file" size={18} color={c.brand} />
          <Txt v="title" style={{ flex: 1 }}>{t('learning.toSign')}</Txt>
          {toSign.length ? <Badge tone={sign.data.overdue ? 'bad' : 'warn'} text={String(toSign.length)} /> : null}
        </Row>
        {!sign.data.pages.length ? <Txt tone="muted">{t('learning.nothingToSign')}</Txt> : null}
        {toSign.map((p) => (
          <ListRow key={p.pageId} icon="file" title={p.title}
            sub={`${p.previousAt ? t('learning.signAgain') : t('learning.newPolicy')} · ${p.status === 'overdue' ? t('learning.overdueSince', { date: day(p.due) }) : t('learning.dueOn', { date: day(p.due) })}`}
            onPress={() => openSign(p.pageId)} />
        ))}
        {signed.map((p) => <ListRow key={p.pageId} icon="check" title={p.title} sub={t('learning.signedOn', { date: day(p.at) })} onPress={() => openSign(p.pageId)} />)}
      </Card>

      {onb.data.checklists.map((cl) => (
        <Card key={cl.id} style={{ gap: 8 }}>
          <Row>
            <Icon name="check" size={18} color={c.brand} />
            <Txt v="title" style={{ flex: 1 }}>{cl.planName}</Txt>
            {cl.complete ? <Badge tone="ok" text={t('learning.complete')} /> : cl.dueDate ? <Badge tone={cl.overdue ? 'bad' : 'neutral'} text={t('learning.dueOn', { date: day(cl.dueDate) })} /> : null}
          </Row>
          <View style={[styles.bar, { backgroundColor: c.surface2 }]}><View style={{ width: `${cl.total ? (cl.done / cl.total) * 100 : 0}%`, height: '100%', backgroundColor: cl.complete ? c.ok : c.warn, borderRadius: 4 }} /></View>
          <Txt v="small" tone="muted">{t('learning.stepsDone', { done: cl.done, total: cl.total })}</Txt>
          {cl.items.map((it) => (
            <View key={`${it.kind}:${it.id}`} style={[styles.step, { borderColor: c.border }]}>
              <Icon name={it.done ? 'check' : it.kind === 'quiz' ? 'quiz' : 'file'} size={18} color={it.done ? c.ok : c.text2} />
              <View style={{ flex: 1 }}>
                <Txt bold>{it.title}</Txt>
                <Txt v="small" tone="muted">{it.done ? day(it.at) : t(it.kind === 'quiz' ? 'learning.stepQuiz' : it.sign ? 'learning.stepSign' : 'learning.stepRead')}</Txt>
              </View>
              {it.done ? null : it.kind === 'quiz'
                ? <Button small kind="primary" title={t('learning.takeQuiz')} busy={busy} onPress={() => startQuiz(it.id)} />
                : <Button small kind="primary" title={t(it.sign ? 'learning.readSign' : 'learning.read')}
                  onPress={() => (it.sign ? openSign(it.id) : router.push({ pathname: '/manual/[id]', params: { id: it.id } }))} />}
            </View>
          ))}
        </Card>
      ))}

      {points.data?.enabled && points.data.badges ? (
        <Card style={{ gap: 10 }}>
          <Row>
            <Icon name="trophy" size={18} color={c.brand} />
            <Txt v="title" style={{ flex: 1 }}>{t('learning.points')}</Txt>
            <Txt bold tone="brand" style={{ fontSize: 20 }}>{points.data.total}</Txt>
          </Row>
          <Txt v="small" tone="muted">{tn('learning.recent', points.data.recent || 0)}</Txt>
          <View style={styles.badges}>
            {points.data.badges.map((b) => (
              <View key={b.key} style={[styles.badge, { borderColor: b.earned ? c.brand : c.border, borderStyle: b.earned ? 'solid' : 'dashed', backgroundColor: b.earned ? c.brandSoft : 'transparent' }]}
                accessibilityLabel={`${t(`learning.badge_${b.key}` as MsgKey)}, ${b.earned ? t('learning.earned') : `${b.have}/${b.need}`}`}>
                <Icon name={BADGE_ICON[b.key]} size={18} color={b.earned ? c.brand : c.text3} />
                <View style={{ flex: 1 }}>
                  <Txt v="small" bold tone={b.earned ? 'text' : 'faint'}>{t(`learning.badge_${b.key}` as MsgKey)}</Txt>
                  <Txt v="tiny" tone="faint">{b.earned ? t('learning.earned') : `${b.have}/${b.need}`}</Txt>
                </View>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {board.data?.enabled && (board.data.visible || board.data.preview) ? (
        <Card style={{ gap: 6 }}>
          <Txt v="title">{t('learning.board', { days: board.data.days || 90 })}</Txt>
          {board.data.preview ? <Notice tone="warn" icon="lock" text={t('learning.boardPreview')} /> : null}
          {!board.data.rows.length ? <Txt tone="muted">{t('learning.boardEmpty')}</Txt> : null}
          {board.data.rows.map((r) => (
            <Row key={r.userId} style={[styles.boardRow, r.userId === me.id && { backgroundColor: c.brandSoft }]}>
              <Txt bold style={{ width: 26, textAlign: 'center' }}>{r.rank}</Txt>
              <Txt style={{ flex: 1 }} lines={1}>{r.name}</Txt>
              <Txt bold>{tn('learning.pts', r.points)}</Txt>
            </Row>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  bar: { height: 8, borderRadius: 4, overflow: 'hidden' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  badge: { width: '48%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, padding: 8 },
  boardRow: { paddingVertical: 6, paddingHorizontal: 4, borderRadius: 8 },
});
