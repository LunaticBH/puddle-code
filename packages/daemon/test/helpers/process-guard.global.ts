import { startRunGuard } from '../../../shared/test/helpers/process-guard/run-guard.js';

/**
 * Vitest global setup (see process-guard.ts): the shared run guard
 * (shared/test/helpers/process-guard/run-guard.ts). Windows only: the run
 * gets a temporary directory of its own, inherited as TEMP and TMP, and any
 * process whose command line names it once the run ends is stopped and fails
 * the run. Off Windows it does nothing.
 */
export {
  startRunGuard,
  type RunGuardOptions,
} from '../../../shared/test/helpers/process-guard/run-guard.js';

export default function setup(): (() => Promise<void>) | undefined {
  return startRunGuard();
}
