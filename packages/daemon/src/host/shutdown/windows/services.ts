import { z } from 'zod';
import type { HostShutdownServicesResult } from '@puddle/shared';
import {
  currentSupervisor,
  sameSupervisor,
  supervisorEnded,
  supervisorShutDown,
  waitForProof,
} from '../../supervision/windows/stop.js';
import { acquireShutdownExclusion, shutdownHostRefusal } from '../exclusion.js';
import {
  publishLatestShutdown,
  readWindowsShutdownJournal,
  WindowsShutdownJournalWriter,
  type WindowsShutdownAction,
  type WindowsShutdownJournal,
} from '../journal.js';
import { journalActions as actions, servicesResult as result } from '../result.js';
import { readShutdownSupervisor } from '../targets.js';
import {
  reportedConnector,
  reviewWindowsShutdown,
  windowsShutdownActions,
  type WindowsShutdownReview,
} from './review.js';
import {
  resolveWindowsShutdownSeams,
  type ResolvedWindowsShutdownSeams,
  type WindowsShutdownSeams,
} from './seams.js';

type Result = HostShutdownServicesResult;

export interface WindowsShutdownOptions extends WindowsShutdownSeams {
  /** False once the helper was interrupted. Nothing is sent after that. */
  authorised?: () => boolean;
}

/** Observation after a lost reply: the daemon and connector, then the supervisor's own exit. */
const STOP_MS = 15_000;
const SUPERVISOR_MS = 60_000;

type Reviewed = Pick<WindowsShutdownJournal['windows'], 'supervisor'>;

/** The reviewed supervisor's answer now: null once it has gone. Another supervisor throws. */
async function reviewedSupervisor(home: string, s: ResolvedWindowsShutdownSeams, w: Reviewed) {
  const reply = await currentSupervisor(home, s);
  if (reply !== null && !sameSupervisor(reply, w.supervisor))
    throw new Error('Host supervisor changed during shut down');
  if (reply === null && !(await supervisorEnded(s, w.supervisor)))
    throw new Error('Host supervisor does not answer');
  return reply;
}

/** The supervisor reports its connector stopped (or has gone) and the remote pipe is absent. */
async function connectorStopped(home: string, s: ResolvedWindowsShutdownSeams, w: Reviewed) {
  const reply = await reviewedSupervisor(home, s, w);
  if (reply !== null && reply.connector.state !== 'stopped') return false;
  return !(await s.pipeServed(home, 'remote'));
}

/**
 * The supervisor reports its daemon stopped (or has gone), the host pipe is absent and the
 * daemon-controller claim is free. An `accepted` stop is never read as a graceful exit:
 * the supervisor gives it after ending the daemon by handle too.
 */
async function daemonStopped(home: string, s: ResolvedWindowsShutdownSeams, w: Reviewed) {
  const reply = await reviewedSupervisor(home, s, w);
  if (reply !== null && reply.daemon.state !== 'stopped') return false;
  return !(await s.pipeServed(home, 'host')) && s.controllerReleased(home);
}

/**
 * Read-only observation of a recorded attempt: never another send, and nothing written.
 * The actions are returned as recorded, except one: under the exclusion, a supervisor proven
 * gone (its pipe and the host pipe absent, its pid and creation time ended) reads as a
 * finished `stop-supervisor`. A started one was sent and has exited since. A planned one
 * only when the daemon is proven stopped too: it was never asked, but went away by itself,
 * and is gone all the same. Reading it as left running would say something false.
 */
async function observe(
  home: string,
  journal: WindowsShutdownJournal,
  supervisor: Result['supervisor'],
  s: ResolvedWindowsShutdownSeams,
  exclusive: boolean,
): Promise<Result> {
  const w = journal.windows;
  const state = (action: WindowsShutdownAction) =>
    journal.actions.find((item) => item.action === action)?.state;
  const unsent = (action: WindowsShutdownAction) =>
    [undefined, 'planned', 'skipped'].includes(state(action));
  const probe = async <T extends string>(read: () => Promise<T>): Promise<T | 'unknown'> =>
    read().catch(() => 'unknown' as const);
  const connector = w.connector_supervised
    ? await probe(async () =>
        (await connectorStopped(home, s, w))
          ? 'stopped'
          : unsent('stop-connector')
            ? 'running'
            : 'unconfirmed',
      )
    : journal.connector_initial;
  // The controller claim is probed only under exclusion, so startup never sees it taken.
  const daemon = await probe(async () =>
    exclusive && (await daemonStopped(home, s, w))
      ? 'stopped'
      : unsent('stop-daemon')
        ? 'running'
        : 'unconfirmed',
  );
  const recorded = state('stop-supervisor');
  const supervisorGone =
    exclusive &&
    (recorded === 'started' || (recorded === 'planned' && daemon === 'stopped')) &&
    (await supervisorShutDown(home, s, w.supervisor).catch(() => false));
  return result(journal.attempt_id, supervisor, {
    refusal: 'attempt_exists',
    journal: 'present',
    actions: actions(journal).map((item) =>
      supervisorGone && item.name === 'stop-supervisor'
        ? { ...item, state: 'finished' as const }
        : item,
    ),
    connector,
    daemon,
  });
}

/**
 * `--inspect-shutdown` on a native Windows home: read-only. It takes the exclusion without
 * waiting and releases it. The actions `--stop-services` would plan are listed as
 * planned with no journal, so a kept connector (running, with no stop) can be told apart.
 */
export async function inspectWindowsShutdown(
  home: string,
  release: string,
  attemptInput: string,
  options: WindowsShutdownOptions = {},
): Promise<Result> {
  const attempt = z.uuid().parse(attemptInput);
  const s = resolveWindowsShutdownSeams(options);
  const supervisor = await readShutdownSupervisor(home, { platform: 'win32' });
  const exclusion = acquireShutdownExclusion(home, 'win32');
  const exclusive = typeof exclusion !== 'string';
  try {
    const journal = readWindowsShutdownJournal(home, attempt);
    if (journal) return await observe(home, journal, supervisor, s, exclusive);
    if (!exclusive) return result(attempt, supervisor, { refusal: exclusion });
    const reviewed = await reviewWindowsShutdown(home, release, attempt, supervisor, s);
    if ('attempt_id' in reviewed) return reviewed;
    return result(attempt, supervisor, {
      actions: windowsShutdownActions(reviewed).map(({ action, state }) => ({
        name: action,
        state,
      })),
      connector: reportedConnector(reviewed.connector),
      daemon: 'running',
    });
  } finally {
    if (exclusive) exclusion.release();
  }
}

/** `--withdraw-exit` on Windows: the engine sends no exit there, so it only observes. */
export async function withdrawWindowsShutdownExit(
  home: string,
  release: string,
  attemptInput: string,
  options: WindowsShutdownOptions = {},
): Promise<Result> {
  const attempt = z.uuid().parse(attemptInput);
  const s = resolveWindowsShutdownSeams(options);
  const supervisor = await readShutdownSupervisor(home, { platform: 'win32' });
  const exclusion = acquireShutdownExclusion(home, 'win32');
  if (typeof exclusion === 'string') return result(attempt, supervisor, { refusal: exclusion });
  try {
    if (s.selected(home) !== release)
      throw new Error('Host management must use its own selected release');
    const journal = readWindowsShutdownJournal(home, attempt);
    if (!journal) return result(attempt, supervisor, {});
    return await observe(home, journal, supervisor, s, true);
  } finally {
    exclusion.release();
  }
}

/**
 * `--stop-services` on a native Windows home (fork 74): the connector the supervisor parents,
 * then the daemon, then the supervisor itself. Each is recorded as started and then sent
 * once over the supervisor's proven pipe, and proven stopped by observation. A lost reply
 * is followed by observation only, never a second send. Nothing is killed. A survivor
 * stops the sequence, so whatever runs stays visible.
 */
export async function stopWindowsShutdownServices(
  home: string,
  release: string,
  attemptInput: string,
  options: WindowsShutdownOptions = {},
): Promise<Result> {
  const attempt = z.uuid().parse(attemptInput);
  const s = resolveWindowsShutdownSeams(options);
  const authorised = options.authorised ?? (() => true);
  const requireAuthorised = () => {
    if (!authorised()) throw new Error('Host shut down was interrupted');
  };
  requireAuthorised();
  const supervisor = await readShutdownSupervisor(home, { platform: 'win32' });
  const exclusion = acquireShutdownExclusion(home, 'win32');
  if (typeof exclusion === 'string') return result(attempt, supervisor, { refusal: exclusion });
  try {
    const requireCurrent = () => {
      requireAuthorised();
      if (shutdownHostRefusal(home, 'win32') !== null)
        throw new Error('Host state changed during shut down');
      if (s.selected(home) !== release)
        throw new Error('Selected release changed during shut down');
    };
    const existing = readWindowsShutdownJournal(home, attempt);
    if (existing) return await observe(home, existing, supervisor, s, true);
    const reviewed = await reviewWindowsShutdown(home, release, attempt, supervisor, s);
    if ('attempt_id' in reviewed) return reviewed;
    const boot = await s.bootIdentity().catch(() => null);
    requireCurrent();
    const w = windowsBlock(reviewed);
    const writer = WindowsShutdownJournalWriter.create(
      home,
      {
        format: 2,
        attempt_id: attempt,
        boot_id: boot,
        connector_initial: reportedConnector(reviewed.connector),
        connector: null,
        daemon: null,
        windows: w,
        actions: windowsShutdownActions(reviewed),
      },
      requireCurrent,
    );
    publishLatestShutdown(home, attempt);

    /**
     * One send, then observation only. A proven refusal is reported, never retried.
     * `unrecorded` is a stop proven by observation whose `finished` the journal could not
     * take, because the writer's recheck after the proof failed. It reads as stopped, and
     * nothing further is sent: the journal no longer allows the next action.
     */
    const stopOnce = async (
      action: WindowsShutdownAction,
      verb: 'stop-connector' | 'stop-daemon' | 'shutdown',
      ms: number,
      proven: () => Promise<boolean>,
    ): Promise<'stopped' | 'unrecorded' | 'unconfirmed' | 'running'> => {
      let started = false;
      let dispatched = false;
      let proof = false;
      try {
        await writer.run(action, async () => {
          started = true;
          const now = await currentSupervisor(home, s);
          if (now === null || !sameSupervisor(now, w.supervisor))
            throw new Error('Host supervisor changed during shut down');
          requireCurrent();
          dispatched = true;
          const answer = await s.supervisor(home, verb).catch(() => null);
          if (
            answer?.kind === 'proven' &&
            answer.reply.t === 'supervisor' &&
            answer.reply.outcome === 'refused'
          )
            throw new Error('The supervisor refused the stop');
          await waitForProof(
            s,
            ms,
            async () => {
              requireAuthorised();
              return proven().catch(() => false);
            },
            'Host service shutdown is unconfirmed',
          );
          proof = true;
        });
        return 'stopped';
      } catch (error) {
        // Its own checks refused it before the one send: record that it was never sent.
        // The result has no supervisor field, so a refused `stop-supervisor` goes back to
        // planned: `skipped` would read as unnecessary while the supervisor still runs.
        if (started && !dispatched)
          writer.withdraw(action, action === 'stop-supervisor' ? 'planned' : 'skipped');
        if (!authorised()) throw error;
        if (proof) return 'unrecorded';
        return dispatched ? 'unconfirmed' : 'running';
      }
    };

    // A kept connector is reported running and left as it is.
    let connector: Result['connector'] = reportedConnector(reviewed.connector);
    if (reviewed.connector === 'running') {
      const stopped = await stopOnce('stop-connector', 'stop-connector', STOP_MS, () =>
        connectorStopped(home, s, w),
      );
      connector = stopped === 'unrecorded' ? 'stopped' : stopped;
      if (stopped !== 'stopped') return done(attempt, supervisor, writer, connector, 'running');
    }
    const stopped = await stopOnce('stop-daemon', 'stop-daemon', STOP_MS, () =>
      daemonStopped(home, s, w),
    );
    // Proven but not recorded: the daemon has stopped, and `stop-supervisor` stays planned,
    // the same shape as a supervisor that did not exit.
    const daemon = stopped === 'unrecorded' ? 'stopped' : stopped;
    // The daemon has stopped whatever becomes of the supervisor. A supervisor that does
    // not exit leaves `stop-supervisor` started, one that could not be asked leaves it
    // planned. Either is short of finished, and the supervisor is never killed. One proven
    // gone whose `finished` the journal could not take reads as finished, as observe() does.
    const exited =
      stopped === 'stopped' &&
      (await stopOnce('stop-supervisor', 'shutdown', SUPERVISOR_MS, () =>
        supervisorShutDown(home, s, w.supervisor),
      )) === 'unrecorded';
    return done(attempt, supervisor, writer, connector, daemon, exited);
  } finally {
    exclusion.release();
  }
}

function windowsBlock(reviewed: WindowsShutdownReview): WindowsShutdownJournal['windows'] {
  return {
    marker: reviewed.marker,
    supervisor: reviewed.supervisor,
    daemon: reviewed.daemon,
    connector_supervised: reviewed.connector === 'running',
  };
}

function done(
  attempt: string,
  supervisor: Result['supervisor'],
  writer: WindowsShutdownJournalWriter,
  connector: Result['connector'],
  daemon: Result['daemon'],
  supervisorExited = false,
): Result {
  return result(attempt, supervisor, {
    journal: 'present',
    actions: actions(writer.read()).map((item) =>
      supervisorExited && item.name === 'stop-supervisor'
        ? { ...item, state: 'finished' as const }
        : item,
    ),
    connector,
    daemon,
  });
}
