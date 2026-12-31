import type { SupervisorResponse } from '@puddle/shared';
import {
  supervisorRequest,
  WINDOWS_ENTRY_JOB_MS,
  WINDOWS_START_STALL_MS,
  type SupervisorAnswer,
  type SupervisorRequestOptions,
} from '@puddle/shared/node/platform';

/**
 * The daemon's side of the resident Windows supervisor (stage 2 plan, S2-9):
 * choosing it as an owner's lifetime, starting an owner through it once, and
 * confirming that an inactive owner is gone. Every answer is believed only
 * with its proof (supervisorRequest); a pipe that answers without one, does
 * not answer, or belongs to a supervisor that would end its owners with it is
 * never routed around.
 */

/** One request over the home's supervisor pipe; tests substitute one. */
export type WindowsSupervisorClient = (
  home: string,
  verb: Parameters<typeof supervisorRequest>[1],
  options?: SupervisorRequestOptions,
) => Promise<SupervisorAnswer>;

const ask: WindowsSupervisorClient = (home, verb, options) =>
  supervisorRequest(home, verb, { platform: 'win32', ...options });

/**
 * A `start-runtime` is answered only once the supervisor's serial launch queue
 * reaches this owner, and each launch before it queries the process table
 * (8 s per query, and up to 30 s more when the table's worker has to start,
 * since starting a programme on Windows was seen to stall for up to 16.2 s:
 * docs/engineering/host/windows-native.md, decision 8), so a restored window or an auto-resume can
 * queue several. The 5 s client default would turn an accepted, queued start
 * into `unavailable`. It stays below the supervisor's 120 s answering bound.
 * It was 60 s.
 */
export const WINDOWS_RUNTIME_START_ANSWER_MS = 90_000;

/** How long a launch waits, after its one dispatch, for its owner to be adopted (POSIX). */
export const RUNTIME_READY_WAIT_MS = 15_000;

/**
 * The launch's readiness wait on `platform`: RUNTIME_READY_WAIT_MS, and on
 * Windows also an owner's entry job reading (a `host_session` owner takes
 * it first, up to WINDOWS_ENTRY_JOB_MS) and one stalled start for its boot
 * read through reg.exe. The wait ends as soon as the owner is adopted, and
 * at its end the launch is reported unconfirmed, never dispatched again.
 */
export function runtimeReadyWaitMs(platform: NodeJS.Platform): number {
  return platform === 'win32'
    ? RUNTIME_READY_WAIT_MS + WINDOWS_ENTRY_JOB_MS + WINDOWS_START_STALL_MS
    : RUNTIME_READY_WAIT_MS;
}

/** A `stop-runtime` waits for the owner's graceful stop (20 s), its end by handle and the reap. */
const STOP_TIMEOUT_MS = 60_000;

function proven(answer: SupervisorAnswer): SupervisorResponse | null {
  return answer.kind === 'proven' && answer.reply.t === 'supervisor' ? answer.reply : null;
}

/**
 * The lifetime a new Windows owner gets: `windows` when the home's supervisor
 * proves itself and may start owners, `detached` (a `host_session` owner the
 * daemon starts through WMI) when no supervisor serves the home. A foreign,
 * silent or unopenable pipe, a supervisor in a job that would end its owners
 * (`contained`), one that is shutting down, or an answer this contract does
 * not know throws, which the launcher reports as an unavailable lifetime.
 */
export async function selectWindowsSupervisor(
  home: string,
  client: WindowsSupervisorClient = ask,
): Promise<'windows' | 'detached'> {
  const answer = await client(home, 'status');
  if (answer.kind === 'absent') return 'detached';
  const reply = proven(answer);
  if (!reply) throw new Error(`The Windows supervisor is ${answer.kind}`);
  if (reply.contained)
    throw new Error('The Windows supervisor runs in a job that would end its owners');
  if (reply.stopping) throw new Error('The Windows supervisor is stopping');
  return 'windows';
}

/**
 * Ask the supervisor to start runtime `id` from its records. It throws unless
 * a proven supervisor accepted the start or already holds that owner; the
 * caller records the attempt first and never asks again after an uncertain
 * reply.
 */
export async function startWindowsRuntime(
  home: string,
  id: string,
  client: WindowsSupervisorClient = ask,
): Promise<void> {
  const answer = await client(home, 'start-runtime', {
    runtimeId: id,
    timeoutMs: WINDOWS_RUNTIME_START_ANSWER_MS,
  });
  const reply = proven(answer);
  if (!reply) throw new Error(`The Windows supervisor is ${answer.kind}`);
  if (reply.outcome !== 'accepted' && reply.outcome !== 'already')
    throw new Error(`The Windows supervisor refused the start: ${reply.message ?? 'no reason'}`);
}

/**
 * Ask the supervisor to stop runtime `id` (cancelling a start it has not
 * spawned). True once a proven supervisor answers that the owner has exited
 * and its consoles were reaped (`accepted` or `already`), or when no
 * supervisor serves the home (its owners would have died with it or been
 * re-adopted by a later one, which then answers). A refusal, such as consoles
 * not yet reaped or a recorded owner it could not verify, is false, so the
 * caller keeps the record and asks again later.
 */
export async function stopWindowsRuntime(
  home: string,
  id: string,
  client: WindowsSupervisorClient = ask,
): Promise<boolean> {
  const answer = await client(home, 'stop-runtime', { runtimeId: id, timeoutMs: STOP_TIMEOUT_MS });
  if (answer.kind === 'absent') return true;
  const reply = proven(answer);
  return reply !== null && (reply.outcome === 'accepted' || reply.outcome === 'already');
}

/**
 * True when no owner of runtime `id` lives under the home's supervisor: no
 * supervisor serves the home, or a proven one lists that runtime as exited or
 * not at all. Anything unproven is false: unknown is never absent.
 */
export async function windowsRuntimeRemoved(
  home: string,
  id: string,
  client: WindowsSupervisorClient = ask,
): Promise<boolean> {
  const answer = await client(home, 'runtimes');
  if (answer.kind === 'absent') return true;
  const reply = proven(answer);
  if (!reply || reply.runtimes === undefined) return false;
  return !reply.runtimes.some((owner) => owner.runtime_id === id && owner.state !== 'exited');
}
