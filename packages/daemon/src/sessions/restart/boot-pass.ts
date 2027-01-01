import type { RuntimeStore } from '../../db/stores/runtimes.js';
import { ApiError } from '../../http/errors.js';
import type { SessionService } from '../service.js';

/**
 * The daemon's boot pass (SPEC §4, "Auto-resume", and upstream reboot
 * recovery), moved out of `daemon.ts` so tests run the same pass (account
 * switching K26.1). It runs after the server listens, so resumed agents get
 * the signal variables too. In order:
 *
 * 0. Switches a restart cut off are settled once (`settleSwitches`, K26.6,
 *    K26.7): each continues once with its message or is cleared, and every
 *    claim of an automatic switch is settled. The steps below leave those
 *    sessions alone.
 * 1. Automatic continue decides first (`decide`): due second decisions, then
 *    limits whose owner a reboot took (K26.9, K26.10). Its own launches select
 *    new owners, so nothing below repeats them. It runs whatever the automatic
 *    resume setting is: a continue automatic continue promised, or was asked
 *    to make at a limit, is not an auto-resume (K26.14).
 * 2. Each reboot mark is consumed once before its placement resumes, then,
 *    with automatic resume on, every interrupted placement resumes. A session
 *    whose second decision still waits for its reset is held, with automatic
 *    resume on or off: it is skipped and keeps its mark, so no boot launch
 *    takes it before the reset and the decision still finds its proof.
 * 3. The coordinator's own timer starts (`started`).
 */
export interface BootPassDeps {
  runtimes: Pick<
    RuntimeStore,
    'rebootResumeCandidates' | 'takeRebootResume' | 'unstartedHuddleSessions' | 'get'
  >;
  service: Pick<SessionService, 'resume'>;
  /** The current kernel boot id, or null where the host cannot read one. */
  hostBootId: string | null | undefined;
  /** The host's automatic resume setting. */
  autoResume: boolean;
  /** Sessions the legacy reconcile pass marked interrupted. */
  interrupted: readonly string[];
  /** The independent reconciler's auto-resume ids, read after the reboot marks. */
  autoResumeIds: () => readonly string[];
  /** Step 0: settles cut-off switches. Resolves to the sessions it handled. */
  settleSwitches?: () => Promise<ReadonlySet<string>>;
  /** Automatic continue's boot decisions (step 1), awaited before any resume. */
  decide?: () => Promise<void>;
  /** Whether a second decision holds the session until its reset (K26.9). */
  held?: (sessionId: string) => boolean;
  /** Starts the coordinator's own timer once the pass has launched what it will. */
  started?: () => void;
  warn?: (message: string) => void;
}

/** Runs the pass. Resolves to the sessions it asked to resume, in order. */
export async function runBootPass(deps: BootPassDeps): Promise<string[]> {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  let switched: ReadonlySet<string> = new Set();
  const held = (id: string) => deps.held?.(id) ?? false;
  const resumed: string[] = [];
  const resumeAtBoot = async (id: string) => {
    // A consumed orchestrator action must not become a fresh boot-time launch.
    if (deps.runtimes.unstartedHuddleSessions().has(id)) return;
    resumed.push(id);
    try {
      // A kept continue message goes in place of the restart note, consumed at
      // the launch's guard as the Resume consumes it. The pass is not the
      // owner: the unattended mark stays (account switching K26.3).
      await deps.service.resume(id, { continuePending: true, atBoot: true });
    } catch (error) {
      // A Windows host that cannot carry the message refuses before anything
      // starts. That message can never be sent here, so the session comes back
      // with the restart note, which drops it.
      if (error instanceof ApiError && error.code === 'invalid_continue_prompt') {
        await deps.service
          .resume(id)
          .catch((e: Error) => warn(`auto-resume ${id} failed: ${e.message}`));
        return;
      }
      warn(`auto-resume ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    if (deps.settleSwitches) {
      try {
        switched = await deps.settleSwitches();
      } catch (error) {
        warn(
          `switch settlement at boot failed: ${error instanceof Error ? error.name : 'unknown'}`,
        );
      }
    }
    // With automatic resume off the plain boot resumes below do not run, and
    // the marks of sessions nothing holds are consumed unused.
    if (deps.decide) {
      try {
        await deps.decide();
      } catch (error) {
        warn(`auto-continue at boot failed: ${error instanceof Error ? error.name : 'unknown'}`);
      }
    }
    if (deps.hostBootId) {
      for (const runtimeId of deps.runtimes.rebootResumeCandidates(deps.hostBootId)) {
        const session = deps.runtimes.get(runtimeId)?.active_session_id;
        // Step 0 handled it: its mark is consumed unused.
        if (session && switched.has(session)) {
          deps.runtimes.takeRebootResume(runtimeId, deps.hostBootId, false);
          continue;
        }
        // Held until its reset: the mark stays, as the decision's proof (K26.9).
        if (session && held(session)) continue;
        const id = deps.runtimes.takeRebootResume(runtimeId, deps.hostBootId, deps.autoResume);
        if (id) await resumeAtBoot(id);
      }
    }
    if (deps.autoResume) {
      for (const id of new Set([...deps.interrupted, ...deps.autoResumeIds()])) {
        if (held(id) || switched.has(id)) continue;
        await resumeAtBoot(id);
      }
    }
  } finally {
    deps.started?.();
  }
  return resumed;
}
