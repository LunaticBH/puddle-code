import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostRemovalServiceReview, SupervisorResponseV2 } from '@puddle/shared';
import { digest } from '@puddle/shared/node';
import { supervisorTaskAction, supervisorTaskName } from '@puddle/shared/node/platform';
import { readSupervisorMarker, WINDOWS_SUPERVISOR_MARKERS } from '../../supervision/marker.js';
import type { HostRemovalGuard } from '../guard.js';
import type { ResolvedWindowsRemovalSeams } from './seams.js';
import { exportRemovalTask, registerRemovalTask, unregisterRemovalTask } from './task.js';

/**
 * Host removal of a Windows home's supervision (stage 4 plan, S4-11), on
 * upstream's coordinator, guard, journal and restoration records. The one
 * service is the home's resident supervisor, started at logon by its task
 * (`task`) or by nothing durable (`detached`). Stopping it is `stop-connector`
 * then `stop-daemon` over its proven pipe; it stays resident so that a
 * runtime stop can still go through `stop-runtime`. Unregistering it is its
 * own `shutdown` (retained owners run on, as in S2-8), then the task's
 * deletion while it is exactly the reviewed task, then proof of absence. A
 * `detached` home has no task: that step is a verified no-op. Each dispatch
 * is made once; a lost answer is followed by observation only.
 */

export type WindowsRemovalReview = HostRemovalServiceReview & {
  target: Extract<HostRemovalServiceReview['target'], { kind: 'windows' }>;
  supervision: 'task' | 'detached';
};

export function isWindowsReview(review: HostRemovalServiceReview): review is WindowsRemovalReview {
  return review.target.kind === 'windows';
}

type Supervision = WindowsRemovalReview['supervision'];
type WindowsProcess = Extract<
  NonNullable<HostRemovalServiceReview['process']>,
  { kind: 'windows' }
>;

function seams(guard: HostRemovalGuard): ResolvedWindowsRemovalSeams {
  if (!guard.windows) throw new Error('Windows host removal on another platform');
  return guard.windows;
}

function requireAuthority(guard: HostRemovalGuard, authorised: () => boolean): void {
  guard.requireHeld();
  if (!authorised()) throw new Error('Host removal authority expired');
}

/** The task name and owner a review of this home must carry. */
function requireTarget(guard: HostRemovalGuard, review: WindowsRemovalReview): void {
  if (
    review.target.name !== supervisorTaskName(guard.home) ||
    review.target.domain !== seams(guard).userSid() ||
    review.definition !== `\\${review.target.name}`
  )
    throw new Error('Host removal service belongs to another user or home');
}

/** What the task's one action must be, compared as Task Scheduler compares it: case aside. */
function sameAction(home: string, execute: string, args: string): boolean {
  const action = supervisorTaskAction(home);
  return (
    execute.toLowerCase() === action.command.toLowerCase() &&
    args.toLowerCase() === action.arguments.toLowerCase()
  );
}

/** The identity a definition must keep: its supervision, its owner and its action. */
function definitionDigest(home: string, supervision: Supervision, sid: string): string {
  const action = supervisorTaskAction(home);
  return digest(
    JSON.stringify(
      supervision === 'task'
        ? {
            supervision,
            owner: sid,
            command: action.command.toLowerCase(),
            arguments: action.arguments.toLowerCase(),
          }
        : { supervision },
    ),
  );
}

async function marker(guard: HostRemovalGuard): Promise<Supervision> {
  const value = await readSupervisorMarker(guard.home, undefined, { platform: 'win32' });
  if (!(WINDOWS_SUPERVISOR_MARKERS as readonly string[]).includes(value))
    throw new Error('Unknown installed host supervision');
  return value as Supervision;
}

/**
 * The definition's bytes now, base64: the exported task XML of a `task`
 * home (only while it is this user's and runs exactly this home's
 * supervisor), or the marker's bytes of a `detached` one.
 */
async function currentSource(guard: HostRemovalGuard, supervision: Supervision): Promise<string> {
  if ((await marker(guard)) !== supervision)
    throw new Error('Host service supervision changed during removal');
  if (supervision === 'detached')
    return readFileSync(join(guard.home, 'supervisor')).toString('base64');
  const sid = seams(guard).userSid();
  const task = await exportRemovalTask(supervisorTaskName(guard.home), seams(guard).powershell);
  if (task.state === 'absent') throw new Error('The home has no scheduled task to remove');
  if (task.me !== sid || task.owner !== sid)
    throw new Error('Host removal service belongs to another user');
  if (task.actions !== 1 || !sameAction(guard.home, task.execute, task.arguments))
    throw new Error('Loaded host service uses another definition');
  return task.source;
}

/** The source of a reviewed definition, again, for the journal. */
export async function windowsRemovalSource(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
): Promise<string> {
  requireTarget(guard, review);
  const source = await currentSource(guard, review.supervision);
  if (digest(source) !== review.sourceDigest)
    throw new Error('Host service source changed during removal');
  return source;
}

/** The home's supervisor as it answers now: null when none serves its pipe. */
async function supervisor(guard: HostRemovalGuard): Promise<SupervisorResponseV2 | null> {
  const answer = await seams(guard).supervisor(guard.home, 'daemon');
  if (answer.kind === 'absent') return null;
  if (answer.kind !== 'proven') throw new Error(`The home's supervisor is ${answer.kind}`);
  if (answer.reply.t !== 'supervisor')
    throw new Error("The home's supervisor cannot report its daemon");
  return answer.reply;
}

function same(reply: SupervisorResponseV2, process: WindowsProcess): boolean {
  return (
    reply.pid === process.pid &&
    (process.created_at_ms === null || reply.created_at_ms === process.created_at_ms)
  );
}

function windowsProcess(review: WindowsRemovalReview): WindowsProcess | null {
  const process = review.process;
  if (process === null) return null;
  if (process.kind !== 'windows') throw new Error('Inconsistent removal service evidence');
  return process;
}

/**
 * Whether the reviewed supervisor has ended: its pid is dead, or now names
 * a process created at another time. Without a recorded creation time, a
 * live pid is never taken for a reused one.
 */
async function supervisorEnded(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
): Promise<boolean> {
  const process = windowsProcess(review);
  if (process === null) return true;
  const s = seams(guard);
  if (!s.alive(process.pid)) return true;
  if (process.created_at_ms === null) return false;
  const entry = (await s.processes()).find((each) => each.pid === process.pid);
  return entry === undefined || entry.createdAtMs !== process.created_at_ms;
}

/** Inspect the supervision, its definition and its running supervisor before offering interruption. */
export async function reviewWindowsRemoval(guard: HostRemovalGuard): Promise<WindowsRemovalReview> {
  guard.requireHeld();
  const s = seams(guard);
  const supervision = await marker(guard);
  const sid = s.userSid();
  const name = supervisorTaskName(guard.home);
  const source = await currentSource(guard, supervision);
  const reply = await supervisor(guard);
  if (reply === null && (await s.hostPipeServed(guard.home)))
    throw new Error('Running service identity is unavailable');
  const review: WindowsRemovalReview = {
    target: { kind: 'windows', name, domain: sid },
    component: 'daemon',
    supervision,
    definition: `\\${name}`,
    sourceDigest: digest(source),
    definitionDigest: definitionDigest(guard.home, supervision, sid),
    process:
      reply === null
        ? null
        : {
            kind: 'windows',
            name,
            domain: sid,
            pid: reply.pid,
            invocation: null,
            controlGroup: null,
            created_at_ms: reply.created_at_ms,
          },
  };
  await windowsRemovalSource(guard, review);
  guard.requireHeld();
  return review;
}

/**
 * The definition's identity is unchanged: the marker, and a `task` home's
 * task still this user's with this home's action. After a restoration the
 * task's exported bytes may differ, so only the stop compares bytes.
 */
async function requireIdentity(guard: HostRemovalGuard, review: WindowsRemovalReview) {
  requireTarget(guard, review);
  if ((await marker(guard)) !== review.supervision)
    throw new Error('Host service supervision changed during removal');
  if (
    definitionDigest(guard.home, review.supervision, seams(guard).userSid()) !==
    review.definitionDigest
  )
    throw new Error('Host service configuration changed during removal');
}

/**
 * Whether the daemon and the connector are positively stopped: the
 * reviewed supervisor reports both stopped and nothing serves the home's
 * host pipe, or the supervisor is gone (its children ended with it) and
 * nothing serves the pipe. Another supervisor than the reviewed one refuses.
 */
async function stoppedNow(guard: HostRemovalGuard, review: WindowsRemovalReview): Promise<boolean> {
  const reply = await supervisor(guard);
  const process = windowsProcess(review);
  if (reply !== null) {
    if (process === null) throw new Error('Host service started after removal review');
    if (!same(reply, process)) throw new Error('Host supervisor changed during removal');
    if (reply.daemon.state !== 'stopped' || reply.connector.state !== 'stopped') return false;
  } else if (!(await supervisorEnded(guard, review))) return false;
  return !(await seams(guard).hostPipeServed(guard.home));
}

/** Observe a consumed stop after interruption; never issue another supervisor request. */
export async function verifyWindowsRemovalStopped(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
): Promise<void> {
  requireAuthority(guard, authorised);
  await requireIdentity(guard, review);
  if (!(await stoppedNow(guard, review))) throw new Error('Host service shutdown is unconfirmed');
  requireAuthority(guard, authorised);
}

const STOP_DEADLINE_MS = 15_000;
const SHUTDOWN_DEADLINE_MS = 60_000;

async function waitFor(
  guard: HostRemovalGuard,
  ms: number,
  check: () => Promise<boolean>,
  failure: string,
): Promise<void> {
  const s = seams(guard);
  const deadline = s.now() + ms;
  for (;;) {
    if (await check()) return;
    if (s.now() >= deadline) throw new Error(failure);
    await s.sleep(100);
  }
}

/**
 * One reviewed stop: `stop-connector`, then `stop-daemon` only when the
 * connector stop was answered. A refusal (one that still runs after being
 * ended) is never quiescence. Lost answers are followed by observation only.
 */
export async function stopWindowsRemovalService(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
  beforeStop: () => void,
): Promise<void> {
  const s = seams(guard);
  const current = async () => {
    requireAuthority(guard, authorised);
    await windowsRemovalSource(guard, review);
    requireAuthority(guard, authorised);
  };
  await current();
  const reply = await supervisor(guard);
  const process = windowsProcess(review);
  if (process === null) {
    if (reply !== null || (await s.hostPipeServed(guard.home)))
      throw new Error('Host service started after removal review');
    requireAuthority(guard, authorised);
    beforeStop();
  } else if (reply !== null) {
    if (!same(reply, process)) throw new Error('Host supervisor changed during removal');
    requireAuthority(guard, authorised);
    beforeStop();
    const connector = await s.supervisor(guard.home, 'stop-connector');
    if (
      connector.kind === 'proven' &&
      connector.reply.t === 'supervisor' &&
      connector.reply.outcome !== 'refused'
    )
      await s.supervisor(guard.home, 'stop-daemon');
  }
  // A supervisor gone since the review took its children with it: observe only.
  await waitFor(
    guard,
    STOP_DEADLINE_MS,
    async () => {
      await current();
      return stoppedNow(guard, review);
    },
    'Host service shutdown is unconfirmed',
  );
}

async function shutDownNow(guard: HostRemovalGuard, review: WindowsRemovalReview) {
  return (
    (await supervisor(guard)) === null &&
    !(await seams(guard).hostPipeServed(guard.home)) &&
    (await supervisorEnded(guard, review))
  );
}

/** The reviewed supervisor has ended and nothing serves the home's pipes. */
export async function verifyWindowsSupervisorShutdown(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
): Promise<void> {
  guard.requireController();
  requireAuthority(guard, authorised);
  await requireIdentity(guard, review);
  if (!(await shutDownNow(guard, review)))
    throw new Error('Host supervisor shutdown is unconfirmed');
  guard.requireController();
  requireAuthority(guard, authorised);
}

/** The supervisor's own `shutdown`, once; its owners run on. */
export async function shutDownWindowsSupervisor(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
  beforeShutdown: () => void,
): Promise<void> {
  guard.requireController();
  await verifyWindowsRemovalStopped(guard, review, authorised);
  const reply = await supervisor(guard);
  if (reply !== null) {
    const process = windowsProcess(review);
    if (process === null || !same(reply, process))
      throw new Error('Another supervisor serves this home during removal');
    guard.requireController();
    requireAuthority(guard, authorised);
    beforeShutdown();
    await seams(guard).supervisor(guard.home, 'shutdown');
  } else beforeShutdown();
  await waitFor(
    guard,
    SHUTDOWN_DEADLINE_MS,
    async () => {
      guard.requireController();
      requireAuthority(guard, authorised);
      return shutDownNow(guard, review);
    },
    'Host supervisor shutdown is unconfirmed',
  );
}

async function taskAbsent(guard: HostRemovalGuard, review: WindowsRemovalReview): Promise<boolean> {
  if (review.supervision === 'detached') return true;
  const task = await exportRemovalTask(review.target.name, seams(guard).powershell);
  if (task.me !== review.target.domain)
    throw new Error('Host removal service belongs to another user');
  return task.state === 'absent';
}

/**
 * Positive absence: the supervisor is shut down, and a `task` home's task
 * reads as absent (an unreadable Task Scheduler is never absence). A
 * `detached` home keeps its marker and has no task to read.
 */
export async function verifyWindowsRemovalUnregistered(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
): Promise<void> {
  await verifyWindowsSupervisorShutdown(guard, review, authorised);
  if (!(await taskAbsent(guard, review)))
    throw new Error('Host service unregistration is unconfirmed');
  guard.requireController();
  requireAuthority(guard, authorised);
}

/** Delete the task while it is exactly the reviewed one, then prove its absence. */
export async function deleteWindowsTask(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
  beforeDelete: () => void,
): Promise<void> {
  await verifyWindowsSupervisorShutdown(guard, review, authorised);
  if (review.supervision === 'task') {
    const source = await windowsRemovalSource(guard, review);
    const action = supervisorTaskAction(guard.home);
    guard.requireController();
    requireAuthority(guard, authorised);
    beforeDelete();
    await unregisterRemovalTask(
      review.target.name,
      {
        owner: review.target.domain,
        command: action.command,
        arguments: action.arguments,
        source,
      },
      seams(guard).powershell,
    );
  } else beforeDelete();
  await verifyWindowsRemovalUnregistered(guard, review, authorised);
}

/** The recorded definition is in place again: the task re-registered, or the marker kept. */
export async function verifyWindowsTaskRestored(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  authorised: () => boolean,
): Promise<void> {
  requireAuthority(guard, authorised);
  await requireIdentity(guard, review);
  if (review.supervision === 'task') await currentSource(guard, 'task');
  else if (digest(await currentSource(guard, 'detached')) !== review.sourceDigest)
    throw new Error('Restored service definition changed');
  requireAuthority(guard, authorised);
}

/**
 * Re-register the recorded task definition, never over a task of the name.
 * A `detached` home has nothing to register. The supervisor is started
 * afterwards by the ordinary selected-daemon start, once.
 */
export async function restoreWindowsTask(
  guard: HostRemovalGuard,
  review: WindowsRemovalReview,
  source: string,
  authorised: () => boolean,
): Promise<void> {
  guard.requireController();
  await verifyWindowsRemovalUnregistered(guard, review, authorised);
  if (digest(source) !== review.sourceDigest)
    throw new Error('Removal service source does not match its review');
  if (review.supervision === 'task')
    await registerRemovalTask(review.target.name, source, seams(guard).powershell);
  await verifyWindowsTaskRestored(guard, review, authorised);
}
