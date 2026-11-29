// The schedule's hook into Draft with AI (core/schedule-plan.js): a "Draft with AI" button for managers, and a banner
// for this week's applied AI draft ("Review & publish · Undo this draft") or a draft that's ready to review.
// Schedule.jsx renders <AiDraftBar ws={ws} onChange={reload} /> once; everything else lives here.
import React, { useEffect, useState } from 'react';
import { useApp, Icon } from '../ui.jsx';
import { useT, stamp } from '../i18n/index.js';
import '../ai-draft.css';

export default function AiDraftBar({ ws, onChange }) {
  const t = useT();
  const { call, isMgr, has, toast } = useApp();
  const [runs, setRuns] = useState([]);
  const [busy, setBusy] = useState(false);
  const allowed = isMgr && has('scheduleDraft');
  const load = () => { if (allowed) call('schedulePlan.runs.list', { weekStart: ws }).then((r) => setRuns(r.runs || [])).catch(() => setRuns([])); };
  useEffect(load, [ws, allowed]);
  if (!allowed) return null;
  const applied = runs.find((r) => r.status === 'applied' && r.stillDraft > 0);
  const ready = !applied && runs.find((r) => r.status === 'preview');
  const undo = async () => {
    if (!window.confirm(t('aiDraft.undoConfirm', { count: applied.stillDraft }))) return;
    setBusy(true);
    try {
      const r = await call('schedulePlan.undo', { runId: applied.id });
      toast(t('aiDraft.undone', { count: r.removed }));
      load();
      onChange?.();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <div className="aid-bar no-print">
      <a className="btn sm" href={`#/draft-ai/${ws}`} title={t('aiDraft.buttonTitle')}><Icon name="sparkle" />{t('aiDraft.button')}</a>
      {applied && (
        <div className="aid-banner" role="status">
          <Icon name="sparkle" size={16} />
          <span>{t('aiDraft.banner', { when: stamp(applied.appliedAt), count: applied.stillDraft })}</span>
          <a className="link" href={`#/draft-ai/${ws}/${applied.id}`}>{t('aiDraft.bannerReview')}</a>
          <button type="button" className="btn sm ghost" disabled={busy} onClick={undo}><Icon name="x" />{t('aiDraft.bannerUndo')}</button>
        </div>
      )}
      {ready && (
        <a className="aid-banner ready" href={`#/draft-ai/${ws}/${ready.id}`}><Icon name="sparkle" size={16} /><span>{t('aiDraft.readyBanner')}</span></a>
      )}
    </div>
  );
}
