import type {
  FrontendShutdownProgress,
  HostShutdownAttempt,
  HostShutdownServicesResult,
} from '@puddle/shared';
import type { HostControlClient } from '@puddle/shared/node/host-control';
import type { DaemonLease } from '../../connection/frontend.js';
import { UnsupportedShutdownHelper, type ShutdownHelper } from './helper.js';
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
  /** A daemon no service manager supervises: stopped by its own exit on this channel (P4). */
  detached?: boolean;
  sleep(ms: number): Promise<void>;
  /**
   * The daemon is proven stopped and the attempt's channel is closed. `supervisorLeft`: on
   * Windows, the home's supervisor is not proven to have exited.
   */
  stopped(supervisorLeft: boolean): void;
}

/** Status is read once a second, then more slowly, within one channel's request budget. */
const POLL = { fastMs: 1000, fast: 300, slowMs: 30_000 } as const;
/**
 * After a lost helper reply the helper may still be running on the host, holding its
 * exclusion. Its journal is read again, a bounded number of times, until it has settled.
 */
const OBSERVE = { reads: 6, intervalMs: 10_000 } as const;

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
    // A channel lost with the reply also withdrew it: the daemon lifted its fence.
    if (notice.kind !== 'attempt' || lost()) {
      run.progress = servicesNotStarted(base, 'changed');
      return;
    }
    run.progress = deps.lease
      ? await stopAttached(base, deps.lease)
      : deps.detached
        ? await stopDetached(run, base, connection, deps)
        : await stopServices(run, base, deps);
    // The daemon's own proof. A Windows supervisor that did not exit leaves the attempt
    // incomplete with the daemon stopped: there is no fence left to withdraw then.
    proven = run.progress.stopped.some((item) => item.what === 'daemon');
    // The daemon may still run: withdraw the fence once, on this channel. A lost reply is left.
    if (!proven)
      await connection.hostShutdown({ action: 'abandon', attempt_id: run.id }).catch(() => {});
  } catch {
    run.progress = null;
  } finally {
    connection.close();
    // Only a Windows supervisor that did not exit ends incomplete with the daemon stopped.
    if (proven) deps.stopped(run.progress?.phase === 'incomplete');
  }
}

async function stopServices(
  run: AttemptRun,
  base: FrontendShutdownProgress,
  deps: AttemptDependencies,
): Promise<FrontendShutdownProgress> {
  try {
    return servicesProgress(base, await deps.helper.stop(run.id), false);
  } catch (error) {
    if (error instanceof UnsupportedShutdownHelper) return servicesNotStarted(base, 'changed');
    // Observed through its journal, never followed by another stop.
    return servicesProgress(base, await observe(run, deps), true);
  }
}

/** A lost helper reply: its journal is read a bounded number of times until it settled. */
async function observe(
  run: AttemptRun,
  deps: AttemptDependencies,
): Promise<HostShutdownServicesResult | null> {
  let result: HostShutdownServicesResult | null = null;
  for (let reads = 0; reads < OBSERVE.reads; reads++) {
    if (reads > 0) await deps.sleep(OBSERVE.intervalMs);
    result = await deps.helper.inspect(run.id).catch(() => null);
    if (result && settled(result)) break;
  }
  return result;
}

/**
 * P4: the helper records the stop before anything is sent, the daemon's exit is asked once on
 * the attempt's own channel, and the helper's second call only proves it by the released
 * controller claim. A lost first reply sends no exit. A refused exit is not proved or resent.
 * Either way the journal is told the exit was never sent, and the daemon is left running.
 */
async function stopDetached(
  run: AttemptRun,
  base: FrontendShutdownProgress,
  connection: AttemptConnection,
  deps: AttemptDependencies,
): Promise<FrontendShutdownProgress> {
  let recorded: HostShutdownServicesResult;
  try {
    recorded = await deps.helper.stop(run.id);
  } catch (error) {
    // Nothing ran, so nothing was recorded: no exit, no observation and no withdrawal.
    if (error instanceof UnsupportedShutdownHelper) return servicesNotStarted(base, 'changed');
    const observed = await observe(run, deps);
    // Its own refusal before anything was recorded keeps its reason.
    if (observed?.journal === 'absent' && observed.refusal && observed.refusal !== 'busy')
      return servicesProgress(base, observed, false);
    if (observed?.daemon === 'stopped') return servicesProgress(base, observed, true);
    return exitNotSent(run, base, deps);
  }
  const intent =
    recorded.refusal === null &&
    recorded.daemon === 'running' &&
    recorded.actions.some((action) => action.name === 'stop-daemon' && action.state === 'started');
  if (!intent) return servicesProgress(base, recorded, false);
  let lost = false;
  try {
    const reply = await connection.hostShutdown({ action: 'exit-daemon', attempt_id: run.id });
    if (reply.kind !== 'attempt') return exitNotSent(run, base, deps);
  } catch {
    // The daemon may have accepted and closed before its reply: only proof can tell.
    lost = true;
  }
  try {
    return servicesProgress(base, await deps.helper.stop(run.id), lost);
  } catch {
    return servicesProgress(base, await observe(run, deps), true);
  }
}

/**
 * The exit the helper may have recorded as started was never sent: its first reply was lost,
 * or the daemon refused it. The daemon was left running, and the helper is told once so its
 * journal matches what was dispatched. A lost answer to that leaves the journal as it is.
 */
async function exitNotSent(
  run: AttemptRun,
  base: FrontendShutdownProgress,
  deps: AttemptDependencies,
): Promise<FrontendShutdownProgress> {
  await deps.helper.withdraw(run.id).catch(() => null);
  return servicesNotStarted(base, 'changed');
}

/**
 * The daemon is proven stopped, or no recorded stop is still waiting for its outcome. A busy
 * answer with no journal yet is a helper still reviewing under its exclusion.
 */
function settled(result: HostShutdownServicesResult): boolean {
  if (result.journal === 'absent') return result.refusal !== 'busy';
  return (
    result.daemon === 'stopped' ||
    !result.actions.some(
      (action) =>
        action.name !== 'restore-connector' &&
        (action.state === 'planned' || action.state === 'started'),
    )
  );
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
