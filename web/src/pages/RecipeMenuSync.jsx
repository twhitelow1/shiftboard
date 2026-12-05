// Recipes → Menu training (core/recipe-menu.js): "Add to Menu training" / "Update in Menu training" on a recipe, and
// "Send beverage recipes to Menu training" on the list. A preview first (recipes.menuPreview): each recipe is new, an
// update or up to date, with every field's before → after. Safe changes (an empty field, or one still as the last send
// left it) are ticked; a field someone changed in Menu training is shown and only sent when ticked. Then recipes.menuSync.
// Managers and up (the server checks again). Words: web/src/i18n/en-decks.js (decks.sync*, decks.st_*, decks.field_*).
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, Icon, Modal, Field } from '../ui.jsx';
import { useT, translateError } from '../i18n/index.js';
import { categoryLabel } from '../../../core/training.js';

const SAFE = new Set(['fill', 'update']);

/** recipeIds: one recipe (the button on a recipe), or null for every beverage recipe (the list's bulk button). */
export function RecipeMenuSync({ recipeIds = null, onClose, onDone }) {
  const t = useT();
  const { call, toast } = useApp();
  const [prev, setPrev] = useState(null);
  const [pick, setPick] = useState({}); // recipeId → { on, section, fields: Set }
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call('recipes.menuPreview', recipeIds ? { recipeIds } : { kind: 'beverage' }).then((p) => {
      setPrev(p);
      setPick(Object.fromEntries(p.rows.map((r) => [r.recipeId, { on: r.status !== 'unchanged', section: '', fields: new Set(r.changes.filter((c) => SAFE.has(c.status)).map((c) => c.field)) }])));
    }).catch((e) => { toast(translateError(e.message), 'bad'); onClose(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = useMemo(() => (prev?.rows || []).filter((r) => pick[r.recipeId]?.on), [prev, pick]);
  const set = (id, patch) => setPick((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
  const toggleField = (id, f) => setPick((p) => { const fields = new Set(p[id].fields); if (fields.has(f)) fields.delete(f); else fields.add(f); return { ...p, [id]: { ...p[id], fields } }; });
  async function send() {
    setBusy(true);
    try {
      const items = chosen.map((r) => {
        const pk = pick[r.recipeId];
        return { recipeId: r.recipeId, ...(pk.section ? { section: pk.section } : {}), ...(r.status === 'update' ? { fields: [...pk.fields, ...(pk.section ? ['category'] : [])] } : {}) };
      });
      const out = await call('recipes.menuSync', { items });
      toast(t('decks.syncDone', { created: out.created, updated: out.updated }));
      onDone?.(out);
      onClose();
    } catch (e) { toast(translateError(e.message), 'bad'); } finally { setBusy(false); }
  }
  const one = recipeIds?.length === 1;
  const footer = (
    <><span className="spacer" /><button className="btn" onClick={onClose}>{t('common.cancel')}</button>
      <button className="btn primary" disabled={busy || !chosen.length} onClick={send}><Icon name="send" />{t('decks.send', { count: chosen.length })}</button></>
  );
  return (
    <Modal wide title={t('decks.syncTitle')} sub={t('decks.syncHelp')} onClose={onClose} footer={footer}>
      {!prev ? <div className="help">…</div> : !prev.rows.length ? <div className="help">{t('decks.nothingToSend')}</div> : (
        <div className="col rms" style={{ gap: 10 }}>
          {!one && prev.rows.every((r) => r.status === 'unchanged') && <div className="alert ok small"><Icon name="check" size={14} />{t('decks.allUpToDate')}</div>}
          {prev.rows.map((r) => {
            const pk = pick[r.recipeId] || {};
            return (
              <div key={r.recipeId} className={`card card-pad rms-row ${pk.on ? 'on' : ''}`}>
                <div className="row wrap" style={{ gap: 8 }}>
                  <label className="check" style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <input type="checkbox" checked={!!pk.on} disabled={r.status === 'unchanged'} onChange={(e) => set(r.recipeId, { on: e.target.checked })} />
                    <b>{r.name}</b>
                  </label>
                  <span className={`badge ${r.status === 'new' ? 'brand' : r.status === 'update' ? 'warn' : 'ok'}`}>{t(`decks.st_${r.status}`)}</span>
                </div>
                {r.match === 'name' && <div className="tiny muted">{t('decks.matched', { name: r.name })}</div>}
                {pk.on && (
                  <div className="col" style={{ gap: 6, marginTop: 6 }}>
                    <Field label={t('decks.section')}>
                      <select className="input" value={pk.section || (r.status === 'new' ? r.section : '')} onChange={(e) => set(r.recipeId, { section: e.target.value })}>
                        {r.status !== 'new' && <option value="">{t('decks.keepSection', { section: categoryLabel(r.section, t.lang) })}</option>}
                        {prev.sections.map((c) => <option key={c} value={c}>{categoryLabel(c, t.lang)}</option>)}
                      </select>
                    </Field>
                    {r.changes.filter((c) => c.field !== 'category').map((c) => (
                      <div key={c.field} className={`rms-change ${c.status === 'edited' ? 'edited' : ''}`}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          {r.status === 'update' ? (
                            <label className="check small" style={{ flex: 1 }}>
                              <input type="checkbox" checked={pk.fields?.has(c.field) || false} onChange={() => toggleField(r.recipeId, c.field)} />
                              <b>{t(`decks.field_${c.field}`)}</b>{c.status === 'edited' && <span className="muted"> · {t('decks.useRecipe')}</span>}
                            </label>
                          ) : <b className="small" style={{ flex: 1 }}>{t(`decks.field_${c.field}`)}</b>}
                          {c.status === 'edited' && <span className="badge warn">{t('decks.edited')}</span>}
                        </div>
                        <div className="rms-diff small">
                          {r.status === 'update' && <div className="rms-before">{c.before || t('decks.empty')}</div>}
                          <div className="rms-after">{c.after || t('decks.empty')}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
