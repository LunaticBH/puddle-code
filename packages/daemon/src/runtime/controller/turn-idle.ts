import type { RuntimeState } from '@puddle/shared';
import type { RuntimeBinding } from '../../db/stores/runtimes.js';

interface Dependencies {
  runtimes: { selectedOwner(sessionId: string): RuntimeBinding | null };
  connections: { get(id: string): { state: RuntimeState | null } | null };
}

/**
 * Whether the owner serving agent session `sessionId` says, in the state it
 * last reported, that no turn of its conversation is open (K15 review). True
 * only when its native turns are fully observed (`native_sync: full`,
 * `native_turn_events`) and its turn control is ready: a turn's start hook makes
 * the control busy until the turn's end hook. False for anything less (no
 * connected owner, another placement, an owner that observes no turns, a turn
 * open, a draft typed), which is never evidence either way. Nothing is read:
 * the state is the one the reconciler last inspected, as the session's status
 * is, and no owner is asked.
 */
export function runtimeTurnIdle(deps: Dependencies, sessionId: string): boolean {
  const owner = deps.runtimes.selectedOwner(sessionId);
  if (
    !owner ||
    owner.agent_type === null ||
    owner.active_session_id !== sessionId ||
    owner.state !== 'running'
  )
    return false;
  const state = deps.connections.get(owner.runtime_id)?.state;
  const agent = state?.agent;
  return (
    state?.binding?.session_id === sessionId &&
    state.binding.segment_id === owner.active_segment_id &&
    agent?.native_sync === 'full' &&
    agent.native_turn_events === 1 &&
    agent.control_ready
  );
}
