import {
  ceilingAdmits,
  describeCeiling,
  describeSchema,
  legacySchema,
  maxSchema,
  LEGACY_SCHEMA_BASE,
  LEGACY_SCHEMA_CEILING,
  UPSTREAM_SCHEMA_CEILING,
  type DatabaseSchema,
  type HostInspection,
  type ReleaseCeiling,
  type SupervisorRuntime,
} from '@puddle/shared';
import {
  WINDOWS_DAEMON_READY_MS,
  type SupervisorServiceAnswer,
} from '@puddle/shared/node/platform';
import { CliError, type Logger, silentLogger } from '../../types.js';
import type { HostPipeState } from './pipes.js';

/**
 * `puddle upgrade daemon` on a Windows host (stage 4 plan, S4-12). Windows
 * hosts have no managed host updates: the coordinator answers `unsupported`
 * to every mutation, since no Windows update worker lifetime exists (roadmap
 * open question 6). In its place a host with no live work is upgraded by
 * stopping, selecting and starting:
 *
 * 1. Refusals before anything else: no selected release, an unfinished
 *    installation, a removal or update record, a fork-era home.
 * 2. Proven authority: the home's host pipe answers with its proof (a
 *    stopped daemon is started once, as upstream's upgrade starts the
 *    selected service for inspection), and its inspection reports no live
 *    session. The supervisor's `runtimes` lists no owner in use, and it
 *    parents the daemon (contract version 2).
 * 3. Under the install lock: the candidate is staged into a fresh generation
 *    with its receipt (and its runtime default, when the release keeps an
 *    older one), and its database ceiling is checked against the schema.
 * 4. One `stop-daemon`. An answer of `refused` (it still runs after being
 *    ended) or no proven answer is not quiescence: the upgrade ends there,
 *    nothing selected, and the stop is not repeated.
 * 5. Still under the lock, with the daemon positively stopped: owners,
 *    records, the selection and the schema are read again. Then the release's
 *    runtime default and the daemon are selected.
 * 6. The lock is released and the selected release's helper runs
 *    `--start-daemon` once. Readiness is authenticated inspection answering
 *    the new release. An uncertain start is observed, never repeated.
 *
 * There is no automatic rollback: the previous generation is retained under
 * `bin\versions`, and the way back is an upgrade to the earlier version, which
 * stages it afresh (docs/engineering/host/windows-native.md); junctions are never moved by hand.
 * A refusal after the stop and before any selection starts the unchanged
 * selected daemon once again, which only puts back what the upgrade stopped.
 * A selection that fails part way leaves the daemon stopped and keeps every
 * generation: which release the junctions name is then not known.
 *
 * The orchestration is platform-neutral so its decisions are tested on every
 * OS with injected steps; the real steps (upgrade-steps.ts) exist only on a
 * Windows host.
 */

/** A staged candidate, not yet selected. */
export interface UpgradeCandidate {
  version: string;
  /** The daemon's fresh generation under `bin\versions`. */
  daemon: { name: string };
  /** The release's runtime default to select, or null when `runtime-current` already names it. */
  runtime: { name: string; release: string } | null;
  /** The candidate's SQLite migration ceiling; null when its metadata names none. */
  ceiling: number | null;
  /**
   * Its FORK_CAPABILITIES.json pair (docs/roadmap/upstream-merge.md 1.6). Absent
   * or null for a pre-merge release, whose single `ceiling` then applies.
   */
  forkCeiling?: ForkCeiling | null;
}

/** A release's database pair from FORK_CAPABILITIES.json. */
export interface ForkCeiling {
  upstream: number;
  fork: number;
}

/**
 * The database schema as the steps read it, or why it is unknown. `version`
 * is `user_version`. `fork` is the fork track's counter from `application_id`,
 * absent for a single-counter file (docs/roadmap/upstream-merge.md 1.5).
 */
export type SchemaReading =
  | {
      known: true;
      version: number;
      fork?: number;
      /**
       * Only in a lower bound (`lowerBound`): the header's single counter, a
       * legacy one the running merged release has not bridged yet or one at
       * 52 or below it has not migrated past.
       */
      single?: number;
      /** Only in a lower bound: the header's single counter, which may be official or legacy. */
      ambiguous?: number;
    }
  | { known: false; reason: string };

/** The steps of a Windows upgrade; real ones in upgrade-steps.ts, injected in tests. */
export interface WindowsUpgradeSteps {
  /**
   * The selected daemon release, after the passive refusals (no release, an
   * unfinished installation, removal or update records, a fork-era home).
   * Called again under the lock after the stop.
   */
  installed(): { version: string; generation: string };
  hostPipe(): Promise<HostPipeState>;
  /** Authenticated inspection over the proven host pipe; null when it cannot be had. */
  inspect(): Promise<HostInspection | null>;
  /** One version 2 supervisor request. */
  supervisor(t: 'runtimes' | 'daemon' | 'stop-daemon'): Promise<SupervisorServiceAnswer>;
  /** Acquire the install lock; refuses when another installation holds it. */
  lock(): void;
  /** Release the install lock (idempotent). */
  unlock(): void;
  /** Stage the candidate under the lock. */
  stage(): Promise<UpgradeCandidate>;
  /** Remove the candidate's generations that no selector names. */
  discard(candidate: UpgradeCandidate): void;
  /** The database schema. `stopped`: no daemon has it open, so its log must be checkpointed. */
  schema(state: 'running' | 'stopped'): SchemaReading;
  /** The selected release's own migration ceiling, null when unknown. */
  runningCeiling(): number | null;
  /** The selected release's FORK_CAPABILITIES.json pair, null for a pre-merge release. */
  runningForkCeiling?(): ForkCeiling | null;
  /** Under the lock: publish the runtime default (when any), then the daemon. */
  select(candidate: UpgradeCandidate): void;
  /** One `--start-daemon` run of the selected release's helper. */
  start(): Promise<void>;
  /** Whether the host pipe answers with the home's proof within `ms`. */
  waitProven(ms: number): Promise<boolean>;
  /** Whether nothing serves the host pipe within `ms`. */
  waitAbsent(ms: number): Promise<boolean>;
}

export interface WindowsUpgradeRequest {
  version: string;
  logger?: Logger;
  /** How long the started daemon may take to answer; 60 s by default. */
  readyMs?: number;
  /** How long the stopped daemon's pipe may take to close; 30 s by default. */
  stopMs?: number;
}

export interface WindowsUpgradeResult {
  outcome: 'upgraded' | 'current';
  from: string;
  to: string;
  /** The selected daemon generation afterwards. */
  generation: string;
}

/**
 * How long a started daemon may take to answer: WINDOWS_DAEMON_READY_MS,
 * which allows its supervisor's ready step and its own start to stall
 * (docs/engineering/host/windows-native.md, decision 8). It was 60 s.
 */
const READY_MS = WINDOWS_DAEMON_READY_MS;
const STOP_MS = 30_000;

/** States in which an owner holds work: anything but `exited`. */
const OWNER_IN_USE: ReadonlySet<SupervisorRuntime['state']> = new Set([
  'starting',
  'running',
  'stopping',
]);

export async function quiescentWindowsUpgrade(
  steps: WindowsUpgradeSteps,
  request: WindowsUpgradeRequest,
): Promise<WindowsUpgradeResult> {
  const logger = request.logger ?? silentLogger;
  const installed = steps.installed();
  if (installed.version === request.version) {
    logger.info(`puddled ${request.version} is already the selected release`);
    return {
      outcome: 'current',
      from: installed.version,
      to: request.version,
      generation: installed.generation,
    };
  }

  // Proven authority and quiescence, before anything is written.
  let pipe = await steps.hostPipe();
  if (pipe === 'absent') {
    logger.info(`starting the selected puddled ${installed.version} to inspect it`);
    // Once, observed through the proven pipe; never repeated.
    await steps.start().catch(() => {});
    if (!(await steps.waitProven(request.readyMs ?? READY_MS)))
      throw new CliError(
        'daemon_start_timeout',
        `the selected puddled ${installed.version} did not come up to be inspected`,
        'inspect puddle logs; the start is not retried and nothing was changed',
      );
    pipe = 'proven';
  }
  requireProvenPipe(pipe);
  requireQuiescent(await steps.inspect(), await steps.supervisor('runtimes'));
  requireSupervisedDaemon(await steps.supervisor('daemon'));

  let stopped = false;
  let selecting = false;
  let selected = false;
  let candidate: UpgradeCandidate | undefined;
  try {
    // Inside the try: a fence recheck that refuses after the lock was taken
    // must still release it (the catch's unlock), or a long-lived process
    // (a launch, the desktop shell) would hold the permanent lock.
    steps.lock();
    logger.info(`staging puddled ${request.version}`);
    candidate = await steps.stage();
    // While the daemon runs its log may not be checkpointed: the selected
    // release's own ceiling (to which it migrated the database) and the file
    // header bound the schema from below. Read exactly once it has stopped.
    requireCeiling(
      candidate,
      lowerBound(
        steps.schema('running'),
        steps.runningCeiling(),
        steps.runningForkCeiling?.() ?? null,
      ),
    );

    logger.info(`stopping puddled ${installed.version}`);
    requireStopped(await steps.supervisor('stop-daemon'));
    stopped = true;
    if (!(await steps.waitAbsent(request.stopMs ?? STOP_MS)))
      throw uncertain('puddled reported stopped, but its host pipe is still served');
    requireStoppedState(await steps.supervisor('daemon'));

    // Everything again, now that nothing can start an owner or a daemon:
    // the daemon is stopped and the install lock is held.
    const now = steps.installed();
    if (now.generation !== installed.generation)
      throw new CliError(
        'upgrade_failed',
        'the selected puddled release changed during the upgrade',
        'inspect it, then upgrade again',
      );
    requireNoOwners(await steps.supervisor('runtimes'));
    requireCeiling(candidate, steps.schema('stopped'));

    selecting = true;
    steps.select(candidate);
    selected = true;
  } catch (error) {
    if (selecting && !selected && candidate !== undefined) {
      // A selection that failed part way may have moved either junction, or
      // left one dangling: neither the old nor the new release is known to
      // be selected. Its generations are kept for a later collection and
      // nothing is started on a selection nobody knows.
      steps.unlock();
      throw uncertainSelection(error, installed, candidate);
    }
    if (candidate !== undefined && !selected) steps.discard(candidate);
    steps.unlock();
    if (stopped && !selected) throw await restartUnchanged(steps, error, request, installed);
    throw error;
  } finally {
    steps.unlock();
  }

  logger.info(`starting puddled ${request.version}`);
  await steps.start().catch(() => {});
  const previous = `the previous release stays in bin\\versions\\${installed.generation}`;
  if (!(await steps.waitProven(request.readyMs ?? READY_MS)))
    throw new CliError(
      'daemon_start_timeout',
      `puddled ${request.version} is selected but did not come up`,
      `inspect puddle logs; the start is not retried, and ${previous} (docs/engineering/host/windows-native.md)`,
    );
  const after = await steps.inspect();
  if (after === null || after.version.version !== request.version)
    throw new CliError(
      'upgrade_failed',
      `puddled ${request.version} is selected, but the host answers ` +
        `${after === null ? 'no inspection' : `puddled ${after.version.version}`}`,
      `inspect puddle logs; ${previous} (docs/engineering/host/windows-native.md)`,
    );
  logger.info(`puddled ${installed.version} → ${request.version}; ${previous}`);
  return {
    outcome: 'upgraded',
    from: installed.version,
    to: request.version,
    generation: candidate.daemon.name,
  };
}

/** Starts the unchanged selected daemon once, then returns the original refusal. */
async function restartUnchanged(
  steps: WindowsUpgradeSteps,
  error: unknown,
  request: WindowsUpgradeRequest,
  installed: { version: string },
): Promise<unknown> {
  await steps.start().catch(() => {});
  const back = await steps.waitProven(request.readyMs ?? READY_MS).catch(() => false);
  const note = back
    ? `puddled ${installed.version} was started again, unchanged`
    : `puddled ${installed.version} was started again once, but did not answer: inspect puddle logs`;
  if (error instanceof CliError)
    return new CliError(
      error.code,
      error.message,
      error.hint === undefined ? note : `${error.hint}; ${note}`,
    );
  return new CliError('upgrade_failed', (error as Error).message, note);
}

/** The selection's outcome is unknown: the daemon stays stopped and every generation is kept. */
function uncertainSelection(
  error: unknown,
  installed: { version: string; generation: string },
  candidate: UpgradeCandidate,
): CliError {
  const generations = [
    installed.generation,
    candidate.daemon.name,
    ...(candidate.runtime !== null && candidate.runtime.name !== candidate.daemon.name
      ? [candidate.runtime.name]
      : []),
  ];
  return new CliError(
    'upgrade_failed',
    `the selection of puddled ${candidate.version} did not finish ` +
      `(${(error as Error).message}), so which release is selected is uncertain`,
    `puddled stays stopped and bin\\versions keeps ${generations.join(', ')}: inspect ` +
      'bin\\current and bin\\runtime-current, then run puddle launch or upgrade again',
  );
}

function uncertain(message: string): CliError {
  return new CliError(
    'upgrade_failed',
    message,
    'the stop is not repeated: inspect puddle logs, then upgrade again',
  );
}

/** Only the home's own daemon, proven over its host pipe, is authority for an upgrade. */
export function requireProvenPipe(pipe: HostPipeState): void {
  switch (pipe) {
    case 'proven':
      return;
    case 'foreign':
      throw new CliError(
        'daemon_unreachable',
        "a programme that is not this home's daemon answers on its host pipe",
        'run puddle launch, which renames the pipes away from it, then upgrade again',
      );
    case 'silent':
      throw new CliError(
        'already_running',
        'a programme holds the host pipe of this Puddle home and does not answer',
        'it may be a daemon that is busy or hung: wait, or stop it, then upgrade again',
      );
    case 'absent':
      throw new CliError('daemon_unreachable', 'puddled does not serve this Puddle home');
  }
}

/**
 * The upgrade replaces the daemon only while nothing depends on it: its
 * inspection reports no live session and the supervisor no owner in use.
 * Nothing proves that owners would be adopted across an unmanaged
 * replacement, so live work refuses, naming the counts.
 */
export function requireQuiescent(
  inspection: HostInspection | null,
  runtimes: SupervisorServiceAnswer,
): void {
  if (inspection === null)
    throw new CliError(
      'daemon_unreachable',
      'the running puddled could not be inspected',
      'inspect puddle logs, then upgrade again',
    );
  const owners = ownersInUse(runtimes);
  if (inspection.liveSessions > 0 || owners > 0)
    throw new CliError(
      'upgrade_failed',
      `this Windows host has ${inspection.liveSessions} live session(s) and ${owners} ` +
        'running runtime(s); upgrading its daemon needs a host with no live work',
      'stop or archive them, then upgrade again: managed updates that keep them running are ' +
        'not available on Windows hosts',
    );
}

export function requireNoOwners(runtimes: SupervisorServiceAnswer): void {
  const owners = ownersInUse(runtimes);
  if (owners > 0)
    throw new CliError(
      'upgrade_failed',
      `${owners} runtime(s) started on this Windows host during the upgrade`,
      'stop them, then upgrade again',
    );
}

/** Owners the supervisor reports in use; refuses any answer that is not proven. */
export function ownersInUse(answer: SupervisorServiceAnswer): number {
  const reply = provenV2(answer, "the home's supervisor could not list its runtimes");
  return (reply.runtimes ?? []).filter((runtime) => OWNER_IN_USE.has(runtime.state)).length;
}

/** The daemon must be the supervisor's running child, so that `stop-daemon` stops it. */
export function requireSupervisedDaemon(answer: SupervisorServiceAnswer): void {
  const reply = provenV2(answer, "the home's supervisor could not report its daemon");
  if (reply.stopping)
    throw new CliError('upgrade_failed', "the home's supervisor is shutting down");
  if (reply.daemon.state !== 'running')
    throw new CliError(
      'upgrade_failed',
      `puddled is ${reply.daemon.state} under its supervisor, not running`,
      'a daemon this supervisor does not run cannot be stopped for an upgrade: inspect puddle logs',
    );
}

/**
 * The single `stop-daemon`. `accepted` is answered only once the daemon has
 * exited, `already` when it was not running. `refused` means it still runs
 * after being ended, which is never quiescence, and anything unproven is
 * uncertain. Neither is retried.
 */
export function requireStopped(answer: SupervisorServiceAnswer): void {
  if (answer.kind !== 'proven')
    throw uncertain(`the daemon stop got no proven answer (${answer.kind})`);
  const reply = answer.reply;
  if (reply.t !== 'supervisor') throw uncertain('the supervisor did not accept the daemon stop');
  if (reply.outcome === 'accepted' || reply.outcome === 'already') return;
  throw uncertain(
    reply.outcome === 'refused'
      ? `puddled still runs after being stopped${reply.message ? ` (${reply.message})` : ''}`
      : 'the daemon stop was not answered with an outcome',
  );
}

export function requireStoppedState(answer: SupervisorServiceAnswer): void {
  const reply = provenV2(answer, "the home's supervisor could not report its stopped daemon");
  if (reply.daemon.state !== 'stopped')
    throw uncertain(`puddled is ${reply.daemon.state} after its stop, not stopped`);
}

function provenV2(answer: SupervisorServiceAnswer, what: string) {
  if (answer.kind !== 'proven')
    throw new CliError(
      'daemon_unreachable',
      `${what} (${answer.kind})`,
      'nothing was changed; inspect puddle logs, then upgrade again',
    );
  if (answer.reply.t !== 'supervisor')
    throw new CliError(
      'upgrade_failed',
      `${what}: it does not support daemon supervision`,
      'reinstall the selected release (puddle install daemon) to update the supervisor',
    );
  return answer.reply;
}

/**
 * A single counter an official build could also have written (review finding
 * F1): 53 up to the newest upstream migration this release carries, with no
 * fork counter. An official home copied or restored onto a Windows host reads
 * the same as a legacy fork file there, so neither reading can be assumed.
 */
function ambiguousSingle(reading: { version: number; fork?: number }): boolean {
  return (
    reading.fork === undefined &&
    reading.version > LEGACY_SCHEMA_BASE &&
    reading.version <= Math.min(UPSTREAM_SCHEMA_CEILING, LEGACY_SCHEMA_CEILING)
  );
}

/** A release's single ceiling, or an unambiguous single counter, as its pair. */
function singleSchema(version: number): DatabaseSchema {
  return version <= LEGACY_SCHEMA_CEILING
    ? legacySchema(version)
    : { upstream: version, fork: 0, single: version };
}

/**
 * A known reading as its pair. A single counter above the official ones, up to
 * 67, is a legacy fork file, read as (52, n - 52). One an official build could
 * also have written reads as both at once, (n, n - 52), with no single
 * reading: a candidate must be able to open either.
 */
export function readingSchema(reading: {
  version: number;
  fork?: number;
  single?: number;
}): DatabaseSchema {
  if (reading.fork !== undefined)
    return reading.single === undefined
      ? { upstream: reading.version, fork: reading.fork }
      : { upstream: reading.version, fork: reading.fork, single: reading.single };
  if (ambiguousSingle(reading))
    return { upstream: reading.version, fork: reading.version - LEGACY_SCHEMA_BASE };
  return singleSchema(reading.version);
}

/** The larger of what the database header shows and what the running release migrated to. */
export function lowerBound(
  reading: SchemaReading,
  ceiling: number | null,
  forkCeiling: ForkCeiling | null = null,
): SchemaReading {
  const known = reading.known ? reading.version : null;
  if (known === null && ceiling === null && forkCeiling === null)
    return { known: false, reason: reading.known ? 'unknown' : reading.reason };
  const ambiguous = reading.known && ambiguousSingle(reading) ? reading.version : undefined;
  // Single counters on both sides: a pre-merge release and a file it migrated.
  if (
    forkCeiling === null &&
    ambiguous === undefined &&
    (!reading.known || reading.fork === undefined)
  )
    return { known: true, version: Math.max(known ?? 0, ceiling ?? 0) };
  const running = forkCeiling ?? (ceiling === null ? null : singleSchema(ceiling));
  const header = reading.known ? readingSchema(reading) : null;
  const schema =
    header === null ? running! : running === null ? header : maxSchema(header, running);
  // A single-counter header the running merged release has not bridged or
  // migrated past 52 (review finding F5): a legacy file of 53 to 67, or one at
  // 52 or below, as a merged open that failed inside upstream 053 leaves it. A
  // build that opens it unchanged may still take it. The exact reading after
  // the stop is checked again.
  const single = header?.single;
  return {
    known: true,
    version: schema.upstream,
    fork: schema.fork,
    ...(single === undefined ? {} : { single }),
    ...(ambiguous === undefined ? {} : { ambiguous }),
  };
}

/** The candidate's ceiling: its fork pair, else its single number. */
function candidateCeiling(candidate: UpgradeCandidate): ReleaseCeiling | null {
  if (candidate.forkCeiling) return { kind: 'pair', ...candidate.forkCeiling };
  return candidate.ceiling === null ? null : { kind: 'single', version: candidate.ceiling };
}

/**
 * A daemon refuses a database newer than its own migrations, and a schema
 * migration is never rolled back. A candidate whose ceiling is below the
 * schema, or unknown, or a schema that cannot be read, refuses. Both counters
 * are compared. A candidate without fork metadata is a pre-merge build: it
 * takes only a database it reads by one number, never one on the fork track.
 */
export function requireCeiling(candidate: UpgradeCandidate, schema: SchemaReading): void {
  if (!schema.known)
    throw new CliError(
      'upgrade_failed',
      `the database schema of this host could not be read (${schema.reason})`,
      'inspect puddle logs, then upgrade again',
    );
  const ceiling = candidateCeiling(candidate);
  if (ceiling === null)
    throw new CliError(
      'upgrade_failed',
      `puddled ${candidate.version} does not state which database schema it supports`,
      'choose a release with HOST_CAPABILITIES.json database metadata',
    );
  const current = readingSchema(schema);
  const ambiguous = schema.ambiguous ?? (ambiguousSingle(schema) ? schema.version : undefined);
  if (ceiling.kind === 'single' && ambiguous !== undefined)
    throw new CliError(
      'upgrade_failed',
      `this host's database has schema ${ambiguous} and no fork counter, so it could be an ` +
        'official database or a fork database made before the fork track, and puddled ' +
        `${candidate.version} does not know the fork database track to tell them apart`,
      'choose a release with FORK_CAPABILITIES.json database metadata',
    );
  if (ceiling.kind === 'single' && current.single === undefined && current.fork > 0)
    throw new CliError(
      'upgrade_failed',
      `puddled ${candidate.version} does not know the fork database track, and this host's ` +
        `database is at schema ${describeSchema(current)}`,
      'choose a release with FORK_CAPABILITIES.json database metadata',
    );
  if (!ceilingAdmits(ceiling, current))
    throw new CliError(
      'upgrade_failed',
      `puddled ${candidate.version} supports database schema ${describeCeiling(ceiling)}, but this ` +
        `host's database is at schema ${describeSchema(
          ceiling.kind === 'pair' ? { upstream: current.upstream, fork: current.fork } : current,
        )}`,
      'a newer schema is never rolled back: choose a release at least as new',
    );
}
