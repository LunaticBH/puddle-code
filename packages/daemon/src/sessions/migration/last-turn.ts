import {
  continueTemplate,
  LAST_TURN_ENTRIES,
  lastTurnState,
  type LastTurnState,
  type Session,
} from '@puddle/shared';
import type { SessionServiceDeps } from '../service.js';
import type { TranscriptService } from '../transcript/service.js';

/**
 * A switch by hand continues an interrupted turn (SPEC §5, "Continue prompt").
 * The daemon decides before anything stops (`manualContinuePrompt`): the
 * profile's continue message is the launch prompt when the conversation's last
 * turn is unanswered or in flight, or when the transcript cannot say and a turn
 * runs or the owner recorded a usage limit from its hook or status row. A turn
 * that finished cleanly sends nothing.
 *
 * Assumption (fact 11, never observed on a real account): Claude Code 2.1.303
 * submits a positional prompt given after `--resume <ref>` as a user turn.
 * Automatic continue relies on the same.
 */

/**
 * How long a switch by hand waits for the last turn. The read runs inside the
 * lifecycle lock, so every other create, Resume and stop waits at most this
 * long behind it. A read still running then answers `unknown`, which sends the
 * message only at a hook or status-row limit or over a kept message, and
 * finishes in its transcript slot without holding the lock.
 */
export const LAST_TURN_WAIT_MS = 2000;

/** The last turn of a session's conversation. */
export type LastTurnReader = (sessionId: string) => Promise<LastTurnState>;

/**
 * The last turn from the newest transcript page of at most `LAST_TURN_ENTRIES`
 * entries, built by the transcript service: under the profiles folder only,
 * from the file's tail (at most 8 MiB of backward scan and 8 MiB of reading for
 * the page, 1 MiB each for its tail, `pages.ts`), and in one of its bounded
 * slots. A page still waiting for an unfinished line is `unknown`.
 */
export function transcriptLastTurn(transcripts: Pick<TranscriptService, 'page'>): LastTurnReader {
  return async (sessionId) => {
    const page = await transcripts.page(sessionId, { limit: LAST_TURN_ENTRIES });
    return page.pending ? 'unknown' : lastTurnState(page.entries);
  };
}

interface Timers {
  setTimeout(fire: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: Timers = {
  setTimeout: (fire, ms) => {
    const timer = setTimeout(fire, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * `read`'s answer, or `unknown` when it fails or does not answer within
 * `LAST_TURN_WAIT_MS`. The switch watch bounds its transcript read the same way.
 */
export async function boundedLastTurn<T extends string = LastTurnState>(
  read: () => Promise<T>,
  timers: Timers = realTimers,
): Promise<T | 'unknown'> {
  let handle: unknown;
  const late = new Promise<'unknown'>((resolve) => {
    handle = timers.setTimeout(() => resolve('unknown'), LAST_TURN_WAIT_MS);
  });
  try {
    return await Promise.race([read().catch((): 'unknown' => 'unknown'), late]);
  } finally {
    timers.clearTimeout(handle);
  }
}

type Dependencies = Pick<
  SessionServiceDeps,
  'sessions' | 'projects' | 'profiles' | 'lastTurn' | 'runtimeTurnIdle'
>;

/**
 * The continue message a switch by hand sends, or undefined for none. In order:
 *
 * - The transcript, when it can say, decides: an unanswered turn sends, and so
 *   does one in flight (a tool call with no result, K15), whatever the status
 *   says. A finished one never does, even at a recorded limit or while the
 *   status still reads `running`.
 * - When it cannot say (no deciding entry, an unfinished line, a failed read or
 *   one past `LAST_TURN_WAIT_MS`), a running turn sends (K15: the switch stops
 *   it and continues it on the other account), unless the owner serving the
 *   session says its turn control is idle (`runtimeTurnIdle`, K15 review: an
 *   owner started before the start-time wait can keep a stale `running` over
 *   an agent idle at its prompt). So does a limit from the hook
 *   or the status row, and a continue message a failed switch kept. A plain
 *   screen match never does: it can come from a reply that quotes the banner,
 *   as automatic continue knows (`AutoContinueStore`).
 *
 * The status is read after the wait, as the template is. The review the owner
 * confirmed bound `busy` in its fingerprint, so a turn that started since the
 * review refuses the switch before anything stops.
 */
export async function manualContinuePrompt(
  deps: Dependencies,
  id: string,
): Promise<string | undefined> {
  if (deps.sessions.get(id).kind !== 'agent') return undefined;
  const reader = deps.lastTurn;
  const turn = reader ? await boundedLastTurn(() => reader(id)) : 'unknown';
  if (turn === 'settled') return undefined;
  const session: Session = deps.sessions.get(id);
  // Read with the status, after the wait: both come from the owner's last
  // inspected state.
  const running = session.status === 'running' && deps.runtimeTurnIdle?.(id) !== true;
  if (turn === 'unknown' && !running && !keptMessage(deps, id)) {
    // The open limit of the owner serving this placement, on the session's own
    // account, read after the wait and before the stop, whose request hides it.
    const source = deps.sessions.limitSource(id);
    if (source === null || source === 'screen') return undefined;
  }
  // Read now, not before the wait: the setting may have changed meanwhile.
  const profileId = deps.projects.get(session.project_id).profile_id;
  const template = continueTemplate(deps.profiles.getSettings(profileId).autoContinueTemplate);
  return template.trim() ? template : undefined;
}

/**
 * A continue message a failed switch kept (K2, `continue_pending`), which is
 * evidence of an unanswered turn when the transcript cannot say (K4). The
 * failed switch's own limit no longer shows here: the session names the target
 * and the switch's stop hides the first owner's limit. The column is set only
 * when the transcript showed no record since the failed launch, and every
 * launch clears it, so a set value means the session has not run since. The
 * switch's launch still clears it at its guard, so it is sent at most once, as
 * this switch's prompt and never again on a Resume.
 */
function keptMessage(deps: Dependencies, id: string): boolean {
  try {
    return deps.sessions.pendingContinue(id) !== null;
  } catch {
    return false;
  }
}
