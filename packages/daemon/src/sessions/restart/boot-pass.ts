import type { RuntimeStore } from '../../db/stores/runtimes.js';
import { ApiError } from '../../http/errors.js';
import type { SessionService } from '../service.js';

/**
 * The daemon's boot pass (SPEC §4, "Auto-resume", and upstream reboot
 * recovery): each reboot mark is consumed once before its placement resumes,
 * then, with automatic resume on, every interrupted placement resumes. It runs
 * after the server listens, so resumed agents get the signal variables too.
 * Moved out of `daemon.ts` so tests run the same pass (account switching K26.1).
 */
export interface BootPassDeps {
  runtimes: Pick<
    RuntimeStore,
    'rebootResumeCandidates' | 'takeRebootResume' | 'unstartedHuddleSessions'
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
  warn?: (message: string) => void;
}

/** Runs the pass. Resolves to the sessions it asked to resume, in order. */
export async function runBootPass(deps: BootPassDeps): Promise<string[]> {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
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
  if (deps.hostBootId) {
    for (const runtimeId of deps.runtimes.rebootResumeCandidates(deps.hostBootId)) {
      const id = deps.runtimes.takeRebootResume(runtimeId, deps.hostBootId, deps.autoResume);
      if (id) await resumeAtBoot(id);
    }
  }
  if (deps.autoResume) {
    for (const id of new Set([...deps.interrupted, ...deps.autoResumeIds()])) {
      await resumeAtBoot(id);
    }
  }
  return resumed;
}
