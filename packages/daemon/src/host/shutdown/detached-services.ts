import { setTimeout as delay } from 'node:timers/promises';
import type { HostShutdownServicesResult } from '@puddle/shared';
import { publishLatestShutdown, ShutdownJournalWriter, type ShutdownJournal } from './journal.js';
import { journalActions, servicesResult } from './result.js';
import { controllerReleased } from './targets.js';

type Result = HostShutdownServicesResult;

/** As long as the reviewed runtime stop waits for an owner to exit. */
export const DETACHED_EXIT_CONFIRMATION_MS = 15_000;

interface DetachedOptions {
  boot: string | null;
  requireCurrent: () => void;
  authorised: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * P4, first call: a daemon no service manager supervises is stopped by its own exit, which
 * the engine sends once on the attempt's channel. The intent is recorded here, before that
 * send, as `stop-daemon` started. Nothing is run and no process is signalled. A connector
 * no manager supervises was started outside Puddle and is left running.
 */
export function recordDetachedExit(
  home: string,
  attempt: string,
  supervisor: Result['supervisor'],
  reviewed: { pid: number; connector: 'running' | 'absent' },
  options: DetachedOptions,
): Result {
  const writer = ShutdownJournalWriter.create(
    home,
    {
      format: 1,
      attempt_id: attempt,
      boot_id: options.boot,
      connector_initial: reviewed.connector,
      connector: null,
      daemon: null,
      detached_pid: reviewed.pid,
      actions: [{ action: 'stop-daemon', state: 'planned' }],
    },
    options.requireCurrent,
  );
  publishLatestShutdown(home, attempt);
  writer.begin('stop-daemon');
  return servicesResult(attempt, supervisor, {
    journal: 'present',
    actions: journalActions(writer.read()),
    connector: reviewed.connector,
    daemon: 'running',
  });
}

/**
 * P4, second call: prove the exit the engine sent. Proof is the released daemon-controller
 * claim, read under the shut down exclusion so no start can race it. Only proof is
 * recorded. Nothing is sent, so a call whose reply is lost can be followed by observation.
 */
export async function proveDetachedExit(
  home: string,
  journal: ShutdownJournal,
  supervisor: Result['supervisor'],
  options: DetachedOptions,
): Promise<Result> {
  const writer = ShutdownJournalWriter.open(home, journal.attempt_id, options.requireCurrent);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const deadline = now() + DETACHED_EXIT_CONFIRMATION_MS;
  let stopped = false;
  for (;;) {
    if (!options.authorised()) throw new Error('Host shut down was interrupted');
    if (controllerReleased(home)) {
      stopped = true;
      break;
    }
    if (now() >= deadline) break;
    await sleep(100);
  }
  if (stopped) await writer.observe('stop-daemon', async () => {});
  return servicesResult(journal.attempt_id, supervisor, {
    journal: 'present',
    actions: journalActions(writer.read()),
    connector: journal.connector_initial,
    daemon: stopped ? 'stopped' : 'unconfirmed',
  });
}
