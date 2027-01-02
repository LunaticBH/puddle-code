import type { HostShutdownServicesResult, SupervisorResponseV2 } from '@puddle/shared';
import { shutdownHostRefusal } from '../exclusion.js';
import type { WindowsShutdownJournal } from '../journal.js';
import { servicesResult as result } from '../result.js';
import type { ResolvedWindowsShutdownSeams } from './seams.js';

type Result = HostShutdownServicesResult;

/** What a Windows review proved, by pid and creation time. Nothing in it is signalled. */
export interface WindowsShutdownReview {
  marker: 'task' | 'detached';
  supervisor: { pid: number; created_at_ms: number };
  daemon: { pid: number; created_at_ms: number };
  /** `running` and supervised, `kept` (another process serves the remote pipe) or `absent`. */
  connector: 'running' | 'kept' | 'absent';
}

/** Creation times as the process table shows them: within a millisecond is the same. */
export const sameCreation = (a: number | null, b: number | null) =>
  a !== null && b !== null && Math.abs(a - b) <= 1;

/** The actions `--stop-services` plans for a review, in order. */
export function windowsShutdownActions(
  review: Pick<WindowsShutdownReview, 'connector'>,
): WindowsShutdownJournal['actions'] {
  return [
    ...(review.connector === 'running' ? (['stop-connector'] as const) : []),
    'stop-daemon' as const,
    'stop-supervisor' as const,
  ].map((action) => ({ action, state: 'planned' as const }));
}

/** The connector as the result reports it: a kept connector runs and is left as it is. */
export const reportedConnector = (connector: WindowsShutdownReview['connector']) =>
  connector === 'absent' ? ('absent' as const) : ('running' as const);

/**
 * Everything a Windows Shut down checks before anything is written or sent (fork 74). The
 * caller holds the update claims and `bin\.install-lock`. The supervisor is asked `daemon`
 * once. Any check that fails refuses: `unsupported_supervision` for a supervision Shut
 * down cannot stop with proof, `service_unknown` for anything it cannot identify.
 */
export async function reviewWindowsShutdown(
  home: string,
  release: string,
  attempt: string,
  supervisor: Result['supervisor'],
  s: ResolvedWindowsShutdownSeams,
): Promise<Result | WindowsShutdownReview> {
  const refusal = shutdownHostRefusal(home, 'win32');
  if (refusal) return result(attempt, supervisor, { refusal });
  if (s.selected(home) !== release)
    throw new Error('Host management must use its own selected release');
  const refuse = (refusal: 'unsupported_supervision' | 'service_unknown') =>
    result(attempt, supervisor, { refusal });
  if (supervisor !== 'windows_task' && supervisor !== 'windows_detached')
    return refuse('unsupported_supervision');
  const answer = await s.supervisor(home, 'daemon').catch(() => null);
  // No supervisor answers: nothing Shut down could stop with proof.
  if (answer?.kind === 'absent') return refuse('unsupported_supervision');
  if (answer?.kind !== 'proven') return refuse('service_unknown');
  // A contract 1 supervisor cannot report or stop its daemon.
  if (answer.reply.t !== 'supervisor') return refuse('unsupported_supervision');
  const reply: SupervisorResponseV2 = answer.reply;
  if (reply.stopping || reply.contained) return refuse('unsupported_supervision');
  if (reply.created_at_ms === null) return refuse('service_unknown');
  const recorded = s.daemonProcess(home);
  if (
    reply.daemon.state !== 'running' ||
    recorded === null ||
    reply.daemon.pid !== recorded.pid ||
    !sameCreation(reply.daemon.created_at_ms, recorded.created_at_ms)
  )
    return refuse('service_unknown');
  if ((await s.hostPipe(home).catch(() => 'silent')) !== 'proven') return refuse('service_unknown');
  let connector: WindowsShutdownReview['connector'];
  if (reply.connector.state === 'running') connector = 'running';
  else if (reply.connector.state !== 'stopped') return refuse('service_unknown');
  else {
    const served = await s.pipeServed(home, 'remote').catch(() => null);
    if (served === null) return refuse('service_unknown');
    connector = served ? 'kept' : 'absent';
  }
  return {
    marker: supervisor === 'windows_task' ? 'task' : 'detached',
    supervisor: { pid: reply.pid, created_at_ms: reply.created_at_ms },
    daemon: { pid: recorded.pid, created_at_ms: recorded.created_at_ms! },
    connector,
  };
}
