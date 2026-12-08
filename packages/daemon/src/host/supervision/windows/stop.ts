import type { SupervisorResponseV2, SupervisorV2Verb } from '@puddle/shared';
import type { SupervisorServiceAnswer, WindowsProcess } from '@puddle/shared/node/platform';

/**
 * The proven-stop checks of a Windows home's resident supervisor, shared by host removal
 * (host/removal/windows/service.ts) and Shut down (host/shutdown/windows/). They only read:
 * one version 2 request, the host pipe's presence, the process table and whether a pid
 * lives. Nothing here ends a process, and a pid is never trusted without its creation time.
 */

/** What the checks read. Production passes the real ones, tests stand-ins. */
export interface WindowsStopProbes {
  /** One version 2 request to the home's supervisor. Only `daemon` is asked here. */
  supervisor(home: string, t: SupervisorV2Verb): Promise<SupervisorServiceAnswer>;
  /** Whether anything serves the home's host pipe (a daemon of the home runs). */
  hostPipeServed(home: string): Promise<boolean>;
  /** A fresh process table. */
  processes(): Promise<readonly WindowsProcess[]>;
  /** Whether a pid names a live process. */
  alive(pid: number): boolean;
}

export interface WindowsStopClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** The supervisor a review saw: its pid, and its creation time when it was shown. */
export interface ReviewedSupervisor {
  pid: number;
  created_at_ms: number | null;
}

/** The home's supervisor as it answers now: null when none serves its pipe. */
export async function currentSupervisor(
  home: string,
  probes: Pick<WindowsStopProbes, 'supervisor'>,
): Promise<SupervisorResponseV2 | null> {
  const answer = await probes.supervisor(home, 'daemon');
  if (answer.kind === 'absent') return null;
  if (answer.kind !== 'proven') throw new Error(`The home's supervisor is ${answer.kind}`);
  if (answer.reply.t !== 'supervisor')
    throw new Error("The home's supervisor cannot report its daemon");
  return answer.reply;
}

/** The same supervisor as reviewed: its pid, and its creation time when one was recorded. */
export function sameSupervisor(reply: SupervisorResponseV2, reviewed: ReviewedSupervisor): boolean {
  return (
    reply.pid === reviewed.pid &&
    (reviewed.created_at_ms === null || reply.created_at_ms === reviewed.created_at_ms)
  );
}

/**
 * Whether the reviewed supervisor has ended: its pid is dead, or now names a process
 * created at another time. Without a recorded creation time, a live pid is never taken for
 * a reused one. Nothing reviewed (no supervisor ran) has nothing to end.
 */
export async function supervisorEnded(
  probes: Pick<WindowsStopProbes, 'alive' | 'processes'>,
  reviewed: ReviewedSupervisor | null,
): Promise<boolean> {
  if (reviewed === null) return true;
  if (!probes.alive(reviewed.pid)) return true;
  if (reviewed.created_at_ms === null) return false;
  const entry = (await probes.processes()).find((each) => each.pid === reviewed.pid);
  return entry === undefined || entry.createdAtMs !== reviewed.created_at_ms;
}

/** The reviewed supervisor has ended and nothing serves the home's supervisor or host pipe. */
export async function supervisorShutDown(
  home: string,
  probes: WindowsStopProbes,
  reviewed: ReviewedSupervisor | null,
): Promise<boolean> {
  return (
    (await currentSupervisor(home, probes)) === null &&
    !(await probes.hostPipeServed(home)) &&
    (await supervisorEnded(probes, reviewed))
  );
}

/** Check every 100 ms until `check` proves the stop, or fail with `failure` at the deadline. */
export async function waitForProof(
  clock: WindowsStopClock,
  ms: number,
  check: () => Promise<boolean>,
  failure: string,
): Promise<void> {
  const deadline = clock.now() + ms;
  for (;;) {
    if (await check()) return;
    if (clock.now() >= deadline) throw new Error(failure);
    await clock.sleep(100);
  }
}
