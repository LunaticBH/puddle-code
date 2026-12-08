import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { SessionStatus } from '@puddle/shared';
import { keyedStore } from '../composer/keyed-store';
import {
  loadApplyRecord,
  observeApplyStatus,
  storeApplyRecord,
  type ApplyRecord,
} from './agent-settings';

/** One record per session for the whole window, as drafts and pending messages are. */
const applyRecords = keyedStore<ApplyRecord>(
  (session) => loadApplyRecord(session),
  (session, record) => storeApplyRecord(session, record),
);

/**
 * The window's model and effort record for a session (`agent-settings.ts`):
 * whether a stored change still needs Apply, and what the last Apply chose.
 * A session that stops forgets the pending change, since its resume applies it.
 */
export function useApplyRecord(session: string, status: SessionStatus) {
  const record = useSyncExternalStore(
    useCallback((listener: () => void) => applyRecords.subscribe(session, listener), [session]),
    () => applyRecords.get(session),
  );
  useEffect(() => {
    const current = applyRecords.get(session);
    const next = observeApplyStatus(current, status);
    if (next !== current) applyRecords.set(session, next);
  }, [session, status]);
  const update = useCallback(
    (change: (current: ApplyRecord) => ApplyRecord) =>
      applyRecords.set(session, change(applyRecords.get(session))),
    [session],
  );
  return { record, update };
}
