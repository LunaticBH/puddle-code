import type {
  FrontendShutdownProgress,
  HostShutdownAttempt,
  HostShutdownServicesResult,
} from '@puddle/shared';
import type { HostControlClient } from '@puddle/shared/node/host-control';
import type { DaemonLease } from '../../connection/frontend.js';
import type { ShutdownHelper } from './helper.js';
import { servicesNotStarted, servicesProgress, sessionsProgress } from './progress.js';

/** The attempt's own private control channel, opened for it alone. */
export type AttemptConnection = Pick<
  HostControlClient,
  'state' | 'generation' | 'establish' | 'hostShutdown' | 'close'
>;

export interface AttemptRun {
  readonly id: string;
  /** Null once the daemon was lost: the outcome is unknown and answered without detail. */
  progress: FrontendShutdownProgress | null;
  /** services-stopping was sent: only this engine may withdraw the attempt now. */
  services: boolean;
  /** The helper's preflight saw the connector running. */
  connector: boolean;
}

export interface AttemptDependencies {
  helper: ShutdownHelper;
  lease?: DaemonLease;
  sleep(ms: number): Promise<void>;
  /** The daemon is proven stopped and the attempt's channel is closed. */
  stopped(): void;
}

/** Status is read once a second, then more slowly, within one channel's request budget. */
const POLL = { fastMs: 1000, fast: 300, slowMs: 30_000 } as const;

/**
 * After the daemon accepted: wait for its sessions step, then stop the services. The
 * attempt's channel stays open until the services step has ended, because its closing
 * lifts the daemon's launch fence and withdraws host-stopping. Nothing is ever resent.
 */
export async function continueAttempt(
  run: AttemptRun,
  connection: AttemptConnection,
  accepted: HostShutdownAttempt,
  deps: AttemptDependencies,
): Promise<void> {
  const generation = connection.generation;
  const lost = () => connection.generation !== generation || connection.state !== 'ready';
  let proven = false;
  try {
    let attempt = accepted;
    for (let polls = 0; attempt.phase === 'stopping'; polls++) {
      await deps.sleep(polls < POLL.fast ? POLL.fastMs : POLL.slowMs);
      if (lost()) throw new Error('The attempt channel was lost');
      const reply = await connection.hostShutdown({ action: 'status', attempt_id: run.id });
      if (reply.kind !== 'attempt') throw new Error('The daemon no longer reports the attempt');
      attempt = reply.attempt;
      run.progress = sessionsProgress(attempt);
    }
    if (attempt.phase === 'incomplete') return;
    const base: FrontendShutdownProgress = {
      ...sessionsProgress(attempt),
      phase: run.connector && !deps.lease ? 'stopping_connector' : 'stopping_daemon',
    };
    run.progress = base;
    if (lost()) throw new Error('The attempt channel was lost');
    run.services = true;
    const notice = await connection.hostShutdown({
      action: 'services-stopping',
      attempt_id: run.id,
    });
    // The attempt is over, for example abandoned: never run the services step anyway.
    if (notice.kind !== 'attempt') {
      run.progress = servicesNotStarted(base, 'changed');
      return;
    }
    run.progress = deps.lease
      ? await stopAttached(base, deps.lease)
      : await stopServices(run, base, deps);
    proven = run.progress.phase === 'stopped';
    // The daemon may still run: withdraw the fence once, on this channel. A lost reply is left.
    if (!proven)
      await connection.hostShutdown({ action: 'abandon', attempt_id: run.id }).catch(() => {});
  } catch {
    run.progress = null;
  } finally {
    connection.close();
    if (proven) deps.stopped();
  }
}

async function stopServices(
  run: AttemptRun,
  base: FrontendShutdownProgress,
  deps: AttemptDependencies,
): Promise<FrontendShutdownProgress> {
  let result: HostShutdownServicesResult | null;
  let lost = false;
  try {
    result = await deps.helper.stop(run.id);
  } catch {
    // Observed through its journal, never followed by another stop.
    lost = true;
    result = await deps.helper.inspect(run.id).catch(() => null);
  }
  return servicesProgress(base, result, lost);
}

/** The SSH-attached daemon: suspended first, so this frontend never starts it again itself. */
async function stopAttached(
  base: FrontendShutdownProgress,
  lease: DaemonLease,
): Promise<FrontendShutdownProgress> {
  lease.suspend();
  const exited = await lease.stop().catch(() => null);
  return {
    ...base,
    phase: exited ? 'stopped' : 'incomplete',
    stopped: exited ? [...base.stopped, { what: 'daemon' }] : base.stopped,
    not_stopped: exited
      ? base.not_stopped
      : [
          ...base.not_stopped,
          {
            what: 'daemon',
            reason: exited === null ? 'service_reply_lost' : 'service_unconfirmed',
          },
        ],
  };
}
