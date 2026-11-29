// My reviews (More → My reviews, and the "Your review is ready" notification): the performance reviews a manager
// finalized and shared with me, with the comments (and the scores when they chose to share them), and Sign with an
// optional comment. Managers with the reviewsView role feature also get a read-only Team tab: the current cycle's
// progress and who's done; writing reviews stays on the website. The rules: core/perf-reviews.js.
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Screen } from '@/components/Screen';
import { Badge, Button, Card, Empty, Loading, Notice, Tabs, Txt, useColors } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAction, useErrorText, useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';

type L = { en: string; es: string };
interface MyReview {
  id: string; cycle: { label: L; due: string } | null; reviewer: string; finalizedAt: string; showScores: boolean;
  sections: { id: string; title: L; comment: string; avg?: number | null; questions?: { id: string; text: L; score: number | null }[] }[];
  overallComment: string; overall?: number | null; ack: { at: string; comment: string } | null;
}
interface Overview {
  cycle: { label: L; due: string; start: string; end: string } | null;
  cycles: { id: string; label: L; done: number; people: number; pct: number; overdue: boolean }[];
  rows: { userId: string; name: string; status: 'none' | 'draft' | 'final'; overdue: boolean; overall: number | null; acknowledged: boolean }[];
}

export default function MyReviews() {
  const { t } = useI18n();
  const { has } = useApp();
  const params = useLocalSearchParams<{ tab?: string }>();
  const team = has('reviewsView');
  const [tab, setTab] = useState<'mine' | 'team'>(team && params.tab === 'team' ? 'team' : 'mine');
  return (
    <Screen title={t('reviews.title')} back bottomInset>
      {team ? <Tabs tabs={[{ value: 'mine', label: t('reviews.tabMine') }, { value: 'team', label: t('reviews.tabTeam') }]} value={tab} onChange={setTab} /> : null}
      {tab === 'team' && team ? <Team /> : <Mine />}
    </Screen>
  );
}

function Mine() {
  const { t, lang } = useI18n();
  const c = useColors();
  const errorText = useErrorText();
  const { client } = useApp();
  const q = useRpc<MyReview[]>('staffReviews.mine.get');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [run, busy] = useAction();
  const pick = (l?: L | null) => (l ? (lang === 'es' ? l.es : l.en) || l.en : '');
  if (q.error && !q.data) return <Empty icon="alert" title={errorText(q.error)}><Button title={t('common.retry')} onPress={q.reload} /></Empty>;
  if (!q.data) return <Loading label={t('common.loading')} />;
  if (!q.data.length) return <Empty icon="star" title={t('reviews.none')} body={t('reviews.noneHelp')} />;
  return (
    <>
      {q.data.map((r) => (
        <Card key={r.id} style={{ gap: 10 }}>
          <View style={styles.row}>
            <Txt v="title" style={{ flex: 1 }}>{pick(r.cycle?.label)}</Txt>
            {r.showScores && r.overall != null ? <Badge tone="ok" text={`${r.overall}/5`} /> : null}
          </View>
          <Txt v="small" tone="muted">{t('reviews.by', { name: r.reviewer, date: r.finalizedAt.slice(0, 10) })}</Txt>
          {r.sections.map((s) => (
            <View key={s.id} style={[styles.section, { borderColor: c.border }]}>
              <View style={styles.row}>
                <Txt bold style={{ flex: 1 }}>{pick(s.title)}</Txt>
                {r.showScores && s.avg != null ? <Txt v="small">{t('reviews.avg', { avg: String(s.avg) })}</Txt> : null}
              </View>
              {r.showScores ? (s.questions || []).map((x) => (
                <View key={x.id} style={styles.row}><Txt v="small" tone="muted" style={{ flex: 1 }}>{pick(x.text)}</Txt><Txt v="small" bold>{x.score ?? '—'}</Txt></View>
              )) : null}
              {s.comment ? <Txt v="small">{s.comment}</Txt> : null}
            </View>
          ))}
          {r.overallComment ? <View style={{ gap: 4 }}><Txt bold>{t('reviews.overallComment')}</Txt><Txt v="small">{r.overallComment}</Txt></View> : null}
          {!r.showScores ? <Txt v="small" tone="muted">{t('reviews.scoresPrivate')}</Txt> : null}
          {r.ack ? <Notice tone="ok" icon="check" text={t('reviews.signed', { date: r.ack.at.slice(0, 10) })} /> : (
            <View style={{ gap: 8 }}>
              <Txt v="small" tone="muted" bold>{t('reviews.yourComment')}</Txt>
              <TextInput multiline maxLength={2000} value={notes[r.id] || ''} onChangeText={(v) => setNotes({ ...notes, [r.id]: v })} accessibilityLabel={t('reviews.yourComment')}
                style={[styles.input, { borderColor: c.border, color: c.text, backgroundColor: c.surface }]} />
              <Txt v="small" tone="muted">{t('reviews.signHelp')}</Txt>
              <Button kind="primary" title={t('reviews.sign')} busy={busy} disabled={busy} onPress={() => run(() => client.call('staffReviews.acknowledge', { id: r.id, comment: notes[r.id] || '' }), t('reviews.signedToast'))} />
            </View>
          )}
        </Card>
      ))}
    </>
  );
}

function Team() {
  const { t, lang } = useI18n();
  const errorText = useErrorText();
  const q = useRpc<Overview>('staffReviews.overview.get');
  const pick = (l?: L | null) => (l ? (lang === 'es' ? l.es : l.en) || l.en : '');
  if (q.error && !q.data) return <Empty icon="alert" title={errorText(q.error)}><Button title={t('common.retry')} onPress={q.reload} /></Empty>;
  if (!q.data) return <Loading label={t('common.loading')} />;
  if (!q.data.cycle) return <Empty icon="star" title={t('reviews.noCycles')} body={t('reviews.webOnly')} />;
  const cur = q.data.cycles.find((x) => pick(x.label) === pick(q.data!.cycle!.label));
  return (
    <>
      <Card style={{ gap: 6 }}>
        <Txt v="title">{pick(q.data.cycle.label)}</Txt>
        <Txt v="small" tone="muted">{t('reviews.due', { date: q.data.cycle.due })}</Txt>
        {cur ? <Txt v="small">{t('reviews.progress', { done: String(cur.done), count: String(cur.people), pct: String(cur.pct) })}</Txt> : null}
        {cur?.overdue ? <Badge tone="bad" text={t('reviews.overdue')} /> : null}
        <Txt v="small" tone="muted">{t('reviews.webOnly')}</Txt>
      </Card>
      <Card pad={false}>
        {q.data.rows.map((r) => (
          <View key={r.userId} style={[styles.row, styles.li]}>
            <Txt style={{ flex: 1 }}>{r.name}</Txt>
            {r.overall != null ? <Txt v="small" bold>{r.overall}</Txt> : null}
            <Badge tone={r.overdue ? 'bad' : r.status === 'final' ? 'ok' : r.status === 'draft' ? 'warn' : 'neutral'} text={r.overdue ? t('reviews.overdue') : t(r.status === 'final' ? 'reviews.st_final' : r.status === 'draft' ? 'reviews.st_draft' : 'reviews.st_none')} />
          </View>
        ))}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  section: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 4 },
  input: { borderWidth: 1, borderRadius: 10, padding: 10, minHeight: 70, fontSize: 16, textAlignVertical: 'top' },
  li: { paddingHorizontal: 14, paddingVertical: 10 },
});
