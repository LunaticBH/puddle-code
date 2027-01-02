import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  type HostServiceReplacement,
  type HostShutdownServiceAction,
  type HostShutdownServicesResult,
} from '@puddle/shared';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { stopServiceForReplacement } from '../supervision/replacement.js';
import { acquireShutdownExclusion, requireShutdownHost, shutdownHostRefusal } from './exclusion.js';
import {
  publishLatestShutdown,
  readShutdownJournal,
  readUnrestoredConnector,
  ShutdownJournalWriter,
  type ShutdownJournal,
} from './journal.js';
import { connectorRestorable, dispatchConnectorRestore } from './restore.js';
import { proveDetachedExit, recordDetachedExit } from './detached-services.js';
import { journalActions as actions, servicesResult as result } from './result.js';
import type { WindowsShutdownSeams } from './windows/seams.js';
import {
  inspectWindowsShutdown,
  stopWindowsShutdownServices,
  withdrawWindowsShutdownExit,
} from './windows/services.js';
import {
  connectorStopped,
  daemonStopped,
  detachedConnector,
  readShutdownSupervisor,
  reviewDetachedDaemon,
  reviewShutdownConnector,
  reviewShutdownDaemon,
  shutdownManager,
  type ConnectorReview,
  type ShutdownTargetOptions,
} from './targets.js';

export interface ShutdownServiceOptions extends ShutdownTargetOptions {
  run?: CompilationCommandRunner;
  /** False once the helper was interrupted. Nothing is sent after that. */
  authorised?: () => boolean;
  bootIdentity?: () => Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** A native Windows home (fork 74): what its Shut down reaches. Tests replace each. */
  windows?: WindowsShutdownSeams;
}

const onWindows = (options: ShutdownServiceOptions) =>
  (options.platform ?? process.platform) === 'win32';
const windowsOptions = (options: ShutdownServiceOptions) => ({
  ...options.windows,
  authorised: options.authorised,
});

type Result = HostShutdownServicesResult;
/** As long as the reviewed runtime stop waits for an owner to exit. */
const STOP_CONFIRMATION_MS = 15_000;

/** A detached daemon's exit recorded as started and not yet proven. */
const unproven = (journal: ShutdownJournal) =>
  journal.actions.some((item) => item.action === 'stop-daemon' && item.state === 'started');

/** Read-only observation of a recorded attempt: never another stop. */
async function observe(
  home: string,
  journal: ShutdownJournal,
  supervisor: Result['supervisor'],
  options: ShutdownServiceOptions,
  run: CompilationCommandRunner,
  exclusive: boolean,
): Promise<Result> {
  const state = (action: HostShutdownServiceAction) =>
    journal.actions.find((item) => item.action === action)?.state;
  /** No stop was sent for it: absent (a carried restore), planned, or refused before dispatch. */
  const unsent = (action: HostShutdownServiceAction) =>
    [undefined, 'planned', 'skipped'].includes(state(action));
  const probe = async <T extends string>(read: () => Promise<T>): Promise<T | 'unknown'> =>
    read().catch(() => 'unknown' as const);
  const restored =
    state('restore-connector') === 'started' || state('restore-connector') === 'finished';
  const connector = journal.connector
    ? await probe(async () =>
        (await connectorStopped(home, journal.connector!, options, run))
          ? 'stopped'
          : unsent('stop-connector') || restored
            ? 'running'
            : 'unconfirmed',
      )
    : journal.connector_initial;
  // The controller claim is probed only under exclusion, so startup never sees it taken.
  const daemon = await probe(async () =>
    exclusive && (await daemonStopped(home, journal.daemon, run))
      ? 'stopped'
      : unsent('stop-daemon')
        ? 'running'
        : 'unconfirmed',
  );
  return result(journal.attempt_id, supervisor, {
    refusal: 'attempt_exists',
    journal: 'present',
    actions: actions(journal),
    connector,
    daemon,
  });
}

type Reviewed =
  | { kind: 'service'; connector: ConnectorReview; daemon: HostServiceReplacement }
  | { kind: 'detached'; pid: number; connector: 'running' | 'absent' };

/** Everything step 0 checks, before anything is stopped or written. */
async function review(
  home: string,
  release: string,
  attempt: string,
  supervisor: Result['supervisor'],
  options: ShutdownServiceOptions,
  run: CompilationCommandRunner,
): Promise<Result | Reviewed> {
  const refusal = shutdownHostRefusal(home);
  if (refusal) return result(attempt, supervisor, { refusal });
  if (realpathSync(join(home, 'bin/current')) !== release)
    throw new Error('Host management must use its own selected release');
  // P4: no service manager supervises a nohup daemon. It is identified by its records.
  if (supervisor === 'nohup') {
    const pid = await reviewDetachedDaemon(home);
    if (pid === null) return result(attempt, supervisor, { refusal: 'service_unknown' });
    return { kind: 'detached', pid, connector: await detachedConnector(home, options) };
  }
  const manager = await shutdownManager(home, supervisor, options, run);
  if (!manager) return result(attempt, supervisor, { refusal: 'unsupported_supervision' });
  try {
    const connector = await reviewShutdownConnector(home, manager, options, run);
    const daemon = await reviewShutdownDaemon(home, manager, options, run);
    return { kind: 'service', connector, daemon };
  } catch {
    return result(attempt, supervisor, { refusal: 'service_unknown' });
  }
}

/**
 * `--inspect-shutdown`: read-only. It takes the update and installer exclusion without
 * waiting and releases it. A recorded attempt is observed through its journal.
 */
export async function inspectShutdownServices(
  home: string,
  release: string,
  attemptInput: string,
  options: ShutdownServiceOptions = {},
): Promise<Result> {
  if (onWindows(options))
    return inspectWindowsShutdown(home, release, attemptInput, windowsOptions(options));
  const attempt = z.uuid().parse(attemptInput);
  const supervisor = await readShutdownSupervisor(home, options);
  const exclusion = acquireShutdownExclusion(home);
  const exclusive = typeof exclusion !== 'string';
  try {
    const run = exclusive
      ? exclusion.commands(options.run)
      : (command: Parameters<CompilationCommandRunner>[0]) =>
          (options.run ?? runCompilationCommand)({ ...command, detached: false });
    const journal = readShutdownJournal(home, attempt);
    if (journal) return await observe(home, journal, supervisor, options, run, exclusive);
    if (!exclusive) return result(attempt, supervisor, { refusal: exclusion });
    const reviewed = await review(home, release, attempt, supervisor, options, run);
    if ('attempt_id' in reviewed) return reviewed;
    const connector = reviewed.kind === 'detached' ? reviewed.connector : reviewed.connector.state;
    return result(attempt, supervisor, { connector, daemon: 'running' });
  } finally {
    if (exclusive) exclusion.release();
  }
}

/**
 * `--withdraw-exit` (P4): the engine never sent the exit this attempt recorded as started,
 * because the first reply was lost or the daemon refused it. Only the engine can know that,
 * and it says so once. The started `stop-daemon` of a detached journal becomes skipped, so
 * observation reports the daemon as left running. Nothing is sent. Anything else, including
 * a journal that is busy, absent, proven or not detached, is only observed.
 */
export async function withdrawShutdownExit(
  home: string,
  release: string,
  attemptInput: string,
  options: ShutdownServiceOptions = {},
): Promise<Result> {
  if (onWindows(options))
    return withdrawWindowsShutdownExit(home, release, attemptInput, windowsOptions(options));
  const attempt = z.uuid().parse(attemptInput);
  const supervisor = await readShutdownSupervisor(home, options);
  const exclusion = acquireShutdownExclusion(home);
  if (typeof exclusion === 'string') return result(attempt, supervisor, { refusal: exclusion });
  try {
    const run = exclusion.commands(options.run);
    if (realpathSync(join(home, 'bin/current')) !== release)
      throw new Error('Host management must use its own selected release');
    const journal = readShutdownJournal(home, attempt);
    if (!journal) return result(attempt, supervisor, {});
    if (journal.daemon === null && unproven(journal) && !(await daemonStopped(home, null, run)))
      ShutdownJournalWriter.open(home, attempt, () => {}).withdraw('stop-daemon');
    const current = readShutdownJournal(home, attempt)!;
    return await observe(home, current, supervisor, options, run, true);
  } finally {
    exclusion.release();
  }
}

/**
 * The daemon stop was never sent, so no explicit start will restore the connector this
 * attempt stopped. Restore it now, once, when its stop is proven. A connector that has not
 * stopped keeps its restore recorded, and the next attempt carries it.
 */
async function restoreBeforeReturn(
  home: string,
  writer: ShutdownJournalWriter,
  options: ShutdownServiceOptions,
  run: CompilationCommandRunner,
): Promise<Result['connector'] | null> {
  const journal = writer.read();
  const connector = journal.connector;
  const state = (action: HostShutdownServiceAction) =>
    journal.actions.find((item) => item.action === action)?.state;
  if (!connector || state('restore-connector') !== 'planned') return null;
  const stop = state('stop-connector');
  if (stop === 'planned' || stop === 'skipped') return null;
  if (stop === 'started') {
    if (!(await connectorStopped(home, connector, options, run).catch(() => false))) return null;
    await writer.observe('stop-connector', async () => {});
  }
  if (state('stop-daemon') === 'planned') writer.skip('stop-daemon');
  if (await connectorRestorable(home, connector, run))
    await dispatchConnectorRestore(home, writer, connector, run);
  else writer.skip('restore-connector');
  const stopped = await connectorStopped(home, connector, options, run).catch(() => null);
  return stopped === null ? 'unknown' : stopped ? 'stopped' : 'running';
}

/**
 * `--stop-services`: stop the connector, then the daemon, each with one journalled
 * supervisor command and positive proof. Nothing is disabled. A survivor stops the
 * sequence, so the daemon stays running and visible.
 */
export async function stopShutdownServices(
  home: string,
  release: string,
  attemptInput: string,
  options: ShutdownServiceOptions = {},
): Promise<Result> {
  if (onWindows(options))
    return stopWindowsShutdownServices(home, release, attemptInput, windowsOptions(options));
  const attempt = z.uuid().parse(attemptInput);
  const authorised = options.authorised ?? (() => true);
  const requireAuthorised = () => {
    if (!authorised()) throw new Error('Host shut down was interrupted');
  };
  requireAuthorised();
  const supervisor = await readShutdownSupervisor(home, options);
  const exclusion = acquireShutdownExclusion(home);
  if (typeof exclusion === 'string') return result(attempt, supervisor, { refusal: exclusion });
  try {
    const run = exclusion.commands(options.run);
    const requireCurrent = () => {
      requireAuthorised();
      requireShutdownHost(home, release);
    };
    const detached = { requireCurrent, authorised, now: options.now, sleep: options.sleep };
    const existing = readShutdownJournal(home, attempt);
    // P4: the engine has sent the detached daemon's exit since the first call. Prove it.
    if (existing?.daemon === null && unproven(existing))
      return await proveDetachedExit(home, existing, supervisor, { ...detached, boot: null });
    if (existing) return await observe(home, existing, supervisor, options, run, true);
    const reviewed = await review(home, release, attempt, supervisor, options, run);
    if ('attempt_id' in reviewed) return reviewed;
    const boot = await (
      options.bootIdentity ?? (() => readHostBootIdentity({ platform: options.platform }))
    )();
    requireCurrent();
    if (reviewed.kind === 'detached')
      return recordDetachedExit(home, attempt, supervisor, reviewed, { ...detached, boot });
    const { connector, daemon } = reviewed;
    // A connector an earlier attempt stopped and never restored keeps its restore duty here.
    const carried = connector.state === 'stopped' ? readUnrestoredConnector(home, boot) : null;
    const recorded = connector.service ?? carried;
    const writer = ShutdownJournalWriter.create(
      home,
      {
        format: 1,
        attempt_id: attempt,
        boot_id: boot,
        connector_initial: connector.state,
        connector: recorded,
        daemon,
        actions: [
          ...(connector.service ? (['stop-connector'] as const) : []),
          'stop-daemon' as const,
          ...(recorded ? (['restore-connector'] as const) : []),
        ].map((action) => ({ action, state: 'planned' as const })),
      },
      requireCurrent,
    );
    publishLatestShutdown(home, attempt);
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? ((ms: number) => delay(ms));
    /** One supervisor stop, then observation only. A lost reply is never followed by a resend. */
    const stopOnce = async (
      action: HostShutdownServiceAction,
      service: HostServiceReplacement,
      proven: () => Promise<boolean>,
    ): Promise<'stopped' | 'unconfirmed' | 'running'> => {
      let started = false;
      let dispatched = false;
      try {
        await writer.run(action, async () => {
          started = true;
          try {
            await stopServiceForReplacement(
              home,
              service,
              () => {
                requireCurrent();
                dispatched = true;
              },
              run,
            );
          } catch (error) {
            if (!dispatched) throw error;
          }
          const deadline = now() + STOP_CONFIRMATION_MS;
          for (;;) {
            requireAuthorised();
            if (await proven().catch(() => false)) return;
            if (now() >= deadline) throw new Error('Host service shutdown is unconfirmed');
            await sleep(100);
          }
        });
        return 'stopped';
      } catch (error) {
        // Its own checks refused it before the one command: record that it was never sent.
        if (started && !dispatched) writer.withdraw(action);
        if (!authorised()) throw error;
        return dispatched ? 'unconfirmed' : 'running';
      }
    };
    let connectorState: Result['connector'] = connector.state;
    if (connector.service) {
      const service = connector.service;
      connectorState = await stopOnce('stop-connector', service, () =>
        connectorStopped(home, service, options, run),
      );
    }
    const daemonState =
      connectorState === 'running' || connectorState === 'unconfirmed'
        ? 'running'
        : await stopOnce('stop-daemon', daemon, () => daemonStopped(home, daemon, run));
    if (daemonState === 'running') {
      try {
        const restored = await restoreBeforeReturn(home, writer, options, run);
        if (restored) connectorState = restored;
      } catch (error) {
        if (!authorised()) throw error;
        // A lost start reply stays recorded as started and is never sent again.
        connectorState = 'unknown';
      }
    }
    return result(attempt, supervisor, {
      journal: 'present',
      actions: actions(writer.read()),
      connector: connectorState,
      daemon: daemonState,
    });
  } finally {
    exclusion.release();
  }
}
