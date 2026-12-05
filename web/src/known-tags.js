// The shift tags typing and the shift dialog offer (managers): settings.tags, then the tags shifts already carry (the
// server's list of recent and upcoming ones, shifts.tags.list, plus any the caller passes, like the week's on screen),
// merged case-insensitively in core/cell-entry.js knownTags. Imported schedules use tags never saved in Settings.
import { useEffect, useMemo, useState } from 'react';
import { useApp } from './ui.jsx';
import { knownTags } from '../../core/cell-entry.js';

const TTL = 60_000;
let cache = null; // { call, at, promise, tags }

/** The server's list, fetched at most once a minute (shared by the sheet and the shift dialog). */
function usedTags(call) {
  if (cache && cache.call === call && Date.now() - cache.at < TTL) return cache.promise;
  const entry = { call, at: Date.now(), tags: cache?.call === call ? cache.tags : [] };
  entry.promise = call('shifts.tags.list', {}).then((r) => { entry.tags = Array.isArray(r?.tags) ? r.tags : []; return entry.tags; }, () => entry.tags);
  cache = entry;
  return entry.promise;
}

/** A tag was just saved on a shift: the next read asks the server again, and has it already. */
export function rememberTag(tag) {
  if (!cache || !tag) return;
  cache = { ...cache, at: 0, tags: knownTags(cache.tags, [tag]) };
}

/** settings.tags ∪ the tags in use ∪ extra (strings, or shifts with a tag). */
export function useKnownTags(extra = []) {
  const { settings, call, isMgr } = useApp();
  const [used, setUsed] = useState(() => (cache && cache.call === call ? cache.tags : []));
  useEffect(() => {
    if (!isMgr) return undefined;
    let live = true;
    usedTags(call).then((tags) => { if (live) setUsed(tags); });
    return () => { live = false; };
  }, [call, isMgr]);
  const extraTags = (extra || []).map((x) => (typeof x === 'string' ? x : x?.tag)).filter(Boolean);
  const key = extraTags.join('\u0001');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => knownTags(settings?.tags || [], used, extraTags), [settings?.tags, used, key]);
}
