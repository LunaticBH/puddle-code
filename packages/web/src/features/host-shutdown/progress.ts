import type { FrontendShutdownProgress } from '@puddle/shared';
import {
  CONNECTOR_PENDING,
  COPY,
  SUPERVISOR_CONNECTOR_OFF,
  SUPERVISOR_LEFT,
  refusalLine,
  serviceLine,
  survivorLine,
} from './copy';

type Phase = FrontendShutdownProgress['phase'];

export interface ShutdownStep {
  label: 'Sessions' | 'Remote access' | 'Daemon';
  state: 'waiting' | 'active' | 'done';
}

const ORDER: Phase[] = [
  'checking',
  'stopping_sessions',
  'stopping_connector',
  'stopping_daemon',
  'stopped',
];

/** The Stopping list, ticked as each part completes. Remote access only when it runs. */
export function shutdownSteps(phase: Phase, connector: boolean): ShutdownStep[] {
  const at = Math.max(0, ORDER.indexOf(phase));
  // Each step is done from the phase after its own. Checking counts as the sessions step.
  const state = (done: number): ShutdownStep['state'] =>
    at >= done ? 'done' : Math.max(at, 1) === done - 1 ? 'active' : 'waiting';
  return [
    { label: 'Sessions', state: state(2) },
    ...(connector ? [{ label: 'Remote access' as const, state: state(3) }] : []),
    { label: 'Daemon', state: state(4) },
  ];
}

export function finalPhase(phase: Phase): boolean {
  return phase === 'stopped' || phase === 'incomplete' || phase === 'refused';
}

export type ShutdownOutcome =
  | { view: 'stopping' }
  | { view: 'stopped'; sessions: number; connector: boolean }
  | { view: 'incomplete'; lines: string[] }
  | { view: 'refused'; line: string };

/**
 * What the dialog shows for an attempt's progress. Every survivor is named, never blank.
 * `connector`: whether remote access was running when the attempt began. `windows`: the
 * attempt stops a Windows home's supervisor, whose exit is the last step.
 */
export function shutdownOutcome(
  progress: FrontendShutdownProgress,
  name: (sessionId: string) => string | null,
  connector: boolean,
  windows = false,
): ShutdownOutcome {
  const stopped = (what: 'session' | 'connector' | 'daemon') =>
    progress.stopped.filter((item) => item.what === what).length;
  if (progress.phase === 'refused')
    return { view: 'refused', line: refusalLine(progress.not_stopped[0]?.reason ?? '') };
  if (progress.phase === 'stopped')
    return { view: 'stopped', sessions: stopped('session'), connector: stopped('connector') > 0 };
  if (progress.phase !== 'incomplete') return { view: 'stopping' };
  const lines = progress.not_stopped.map((item) =>
    item.what === 'session'
      ? survivorLine(item.reason, item.session_id ? name(item.session_id) : null)
      : serviceLine(item.what, item.reason),
  );
  if (progress.not_stopped.some((item) => item.what === 'session')) lines.push(COPY.neverKilled);
  const daemon = progress.not_stopped.find((item) => item.what === 'daemon');
  const sent = daemon?.reason === 'service_reply_lost' || daemon?.reason === 'service_unconfirmed';
  // Remote access is named as left running only on a host where it was running and still is.
  if (!stopped('daemon') && !sent)
    lines.push(connector && !stopped('connector') ? COPY.servicesKept : COPY.daemonKept);
  if (progress.connector_restore === 'pending') lines.push(CONNECTOR_PENDING);
  // Windows: the one incomplete stop that lists the daemon as stopped. Its supervisor is
  // not proven gone, and nothing was killed.
  if (windows && stopped('daemon')) {
    lines.push(SUPERVISOR_LEFT);
    // Start sends only start-daemon to a resident supervisor, which starts its connector
    // only when it starts itself.
    if (stopped('connector')) lines.push(SUPERVISOR_CONNECTOR_OFF);
  }
  return { view: 'incomplete', lines };
}

/** The Stopped view's summary of what stopped. */
export function stoppedLine(sessions: number, connector: boolean): string {
  const parts = [
    sessions > 0 ? `${sessions} ${sessions === 1 ? 'session' : 'sessions'}` : null,
    connector ? 'remote access' : null,
    'the daemon',
  ].filter((part): part is string => part !== null);
  const list =
    parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Stopped ${list}.`;
}
