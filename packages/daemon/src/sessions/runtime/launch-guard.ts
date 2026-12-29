import type { RuntimeIdentity } from '@puddle/shared';
import type { RuntimeStore } from '../../db/stores/runtimes.js';

/** Before preparation there is no owner; admission may only retain this exact prepared intent. */
export function matchesLaunchOwner(
  runtimes: RuntimeStore | undefined,
  sessionId: string,
  prepared?: RuntimeIdentity,
): boolean {
  const owner = runtimes?.ownerOf(sessionId);
  if (!prepared) return !owner;
  return (
    prepared.session_id === sessionId &&
    owner?.state === 'prepared' &&
    owner.runtime_id === prepared.runtime_id &&
    owner.incarnation === prepared.incarnation &&
    owner.launch_id === prepared.launch_id &&
    owner.active_session_id === sessionId &&
    !runtimes!.stopRequested(owner.runtime_id)
  );
}
