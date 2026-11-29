// Draft with AI on the phone (core/schedule-plan.js schedulePlan.status), read-only: managers with the scheduleDraft
// role feature see a notice when a drafted week is ready to review. Reviewing, applying and publishing happen on the
// website. Nobody else gets it (no request is made).
import { Notice } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useRpc } from '@/lib/hooks';
import { useApp } from '@/lib/session';

type Status = { ready: { id: string; weekStart: string; shifts: number } | null };

export function AiDraftNotice() {
  const { t, date } = useI18n();
  const { has, isMgr } = useApp();
  const { data } = useRpc<Status>('schedulePlan.status', {}, [], isMgr && has('scheduleDraft'));
  if (!data?.ready) return null;
  return <Notice tone="brand" icon="alert" text={t('aiDraft.ready', { week: date(data.ready.weekStart, 'short') })} />;
}
