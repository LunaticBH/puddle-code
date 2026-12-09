import type {
  FrontendDaemonStop,
  FrontendShutdownProgress,
  FrontendShutdownReview,
  HostShutdownOwner,
  HostShutdownReview,
} from '@puddle/shared';

type HostShutdownBlocker = NonNullable<HostShutdownOwner['blocker']>;

/** The fixed wording of the Shut down dialog (roadmap shutdown.md 2.3, 2.6 and 2.7). */
export const COPY = {
  checking: 'Checking what is running…',
  nothing: 'Nothing is running.',
  workingAgents:
    'Stopping a session mid-turn loses the unfinished turn. Its conversation is kept and you can resume it from the sidebar.',
  workingTerminals:
    'The agent running in this terminal is stopped. Resuming the terminal opens a fresh shell, not that agent’s conversation.',
  terminals: 'Commands running in terminals are ended and not restarted.',
  connector: 'Remote access stops until Puddle next starts.',
  /** A connector no service manager supervises (P4): Puddle neither stops nor restarts it. */
  connectorKept: 'Remote access was started outside Puddle and keeps running.',
  afterwards:
    'Stopped sessions stay stopped. Resume any of them from the sidebar when you want it back. Agent conversations resume where they were saved. Huddles stay stopped until you start them.',
  neverKilled: 'Nothing was killed. Sessions that did not stop were left running.',
  servicesKept:
    'The daemon and remote access were left running, so what did not stop stays visible.',
  daemonKept: 'The daemon was left running, so what did not stop stays visible.',
  unavailable: 'Shut down could not check this host. Nothing was stopped.',
  lost: 'The connection to Puddle was lost during shut down. What stopped is unknown. Reconnect to see it.',
} as const;

/**
 * What Shut down stops, for its entry and the dialog's description. Remote access is named
 * only where a service manager runs it and the services step stops it. On Windows that is a
 * connector the home's supervisor runs, known only once the review shows its step.
 */
export function shutdownDescription(
  daemonStop: FrontendDaemonStop | undefined,
  connector = false,
): string {
  if (daemonStop === 'windows')
    return connector
      ? 'Stops every session, the daemon and remote access on this computer.'
      : 'Stops every session and the daemon on this computer.';
  return daemonStop === 'service'
    ? 'Stops every session, the daemon and remote access on this host.'
    : 'Stops every session and the daemon on this host.';
}

/** Writes made while Puddle was stopped that were dropped, never sent to the new daemon. */
export function writesNotSent(count: number): string {
  return count === 1
    ? 'One change made while Puddle was stopped was not sent. Make it again if you still want it.'
    : `${count} changes made while Puddle was stopped were not sent. Make them again if you still want them.`;
}

type Refusal = NonNullable<HostShutdownReview['refusal']>;

/** A refusal shown with only a Close button. Nothing was stopped. */
export function refusalLine(refusal: Refusal | string): string {
  switch (refusal) {
    case 'update_in_progress':
      return 'An update is being applied. Shut down after it finishes.';
    case 'busy':
      return 'Puddle is preparing an update. Try again shortly.';
    case 'removal_in_progress':
      return 'Puddle is being removed from this host, so it cannot be shut down now.';
    case 'shutdown_in_progress':
      return 'An earlier shut down is still running.';
    case 'unsupported_supervision':
      return 'Puddle cannot stop its daemon on this host. Nothing was stopped.';
    case 'unavailable':
      return 'Puddle could not identify its services on this host. Nothing was stopped.';
    default:
      return 'Shut down is not available now. Nothing was stopped.';
  }
}

/** Why a reviewed session will be left running, after its name. */
export function blockerNote(blocker: HostShutdownBlocker | string): string {
  switch (blocker) {
    case 'unsaved':
      return 'still saving, left running';
    case 'stop_pending':
      return 'an earlier stop is not confirmed, left running';
    case 'huddle_cleanup':
      return 'its agents’ stop is not confirmed, left running';
    case 'unavailable':
      return 'could not be inspected, left running';
    default:
      return 'left running';
  }
}

export function huddleNote(lifecycle: 'stopped' | 'armed' | 'interrupted' | null): string | null {
  if (lifecycle === 'armed') return 'armed: its triggers stop firing';
  if (lifecycle === 'interrupted') return 'interrupted';
  return null;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Daemon-owned work a daemon stop interrupts, or null when there is none. */
export function daemonWorkLine(work: HostShutdownReview['daemon_work']): string | null {
  const parts = [
    work.kernels && plural(work.kernels, 'notebook kernel', 'notebook kernels'),
    work.programmes && plural(work.programmes, 'running programme', 'running programmes'),
    work.compilations && plural(work.compilations, 'compilation watch', 'compilation watches'),
    work.terminals && plural(work.terminals, 'daemon terminal', 'daemon terminals'),
  ].filter((part): part is string => !!part);
  if (parts.length === 0) return null;
  const total = work.kernels + work.programmes + work.compilations + work.terminals;
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `${list} ${total === 1 ? 'is' : 'are'} interrupted and not replayed.`;
}

const WINDOWS_START = {
  // The home's logon task is left as it is (roadmap shutdown.md 2.9).
  sign_in:
    "Puddle's background supervisor stops too. Puddle starts again when you sign in to Windows, open Puddle or choose Start Puddle.",
  launch:
    "Puddle's background supervisor stops too. Nothing starts Puddle again until you open it or choose Start Puddle.",
} as const;

/**
 * How the daemon comes back, by the way this frontend stops it. Null until it is known. On
 * Windows the daemon's own review says `unknown`: the line comes from `windows_start`, which
 * the CLI read from the selected helper.
 */
export function supervisionLine(
  daemonStop: FrontendDaemonStop | undefined,
  supervisor: HostShutdownReview['supervisor'] | undefined,
  windowsStart?: FrontendShutdownReview['windows_start'],
): string | null {
  if (daemonStop === 'windows') return windowsStart ? WINDOWS_START[windowsStart] : null;
  if (daemonStop === 'attached')
    return 'The daemon stops with this connection and starts at the next launch.';
  // No service manager starts it, so nothing is promised at boot or login.
  if (daemonStop === 'detached')
    return 'The daemon stays stopped until the next launch, or Start Puddle. Nothing starts it with the host.';
  if (supervisor === 'systemd')
    return 'The system service stays installed and stopped. It starts again at the next boot or launch.';
  if (supervisor === 'launchd')
    return 'The launch agent stays installed and stopped. It starts again at the next login or launch.';
  return null;
}

/**
 * The invisible text that holds the supervision line's space until the review names it: the
 * longest line the kind can show, so the dialog keeps its height when the review lands.
 */
export function supervisionPlaceholder(daemonStop: FrontendDaemonStop | undefined): string {
  return daemonStop === 'windows'
    ? WINDOWS_START.sign_in
    : 'The system service stays installed and stopped. It starts again at the next boot or launch.';
}

/**
 * Windows only. No job object holds an agent's children there: closing its console ends what
 * is attached to it, and nothing ends a program that left it (its own window, or a detached
 * background process). POSIX hosts stop the whole service group, so they say nothing.
 */
export function windowsNote(daemonStop: FrontendDaemonStop | undefined): string | null {
  return daemonStop === 'windows'
    ? 'Programs an agent opened in their own window or in the background may keep running.'
    : null;
}

/** Windows: the daemon is proven stopped, but the supervisor's exit is not. Nothing is killed. */
export const SUPERVISOR_LEFT =
  "The daemon stopped, but Puddle's background supervisor did not exit. Nothing was killed. Signing out of Windows ends it.";

/**
 * A Start that did not bring Puddle back. Its refresh ended this window's own frontend before
 * the launch failed, so nothing serves the window any more and its Start cannot work again.
 * After a Windows supervisor that did not exit, the daemon's start is refused until it does,
 * and puddle refresh meets the same refusal: Puddle has to be opened again once it has gone.
 * Signing out ends it, and opening Puddle afterwards also covers a home with no logon task.
 * Otherwise puddle refresh starts a new frontend, on Windows too.
 */
export function startFailedLine(supervisorLeft: boolean): string {
  return supervisorLeft
    ? 'Puddle did not start. Its old background supervisor may still be exiting. Wait a moment, then open Puddle again. If it still does not start, sign out of Windows and back in, then open Puddle.'
    : 'Puddle did not start. Run puddle refresh in a terminal.';
}

/** The stopped strip's one line, from the window's stopped state. */
export function stoppedStripLine(state: {
  startFailed: boolean;
  starting: boolean;
  supervisorLeft: boolean;
}): string {
  if (state.startFailed) return startFailedLine(state.supervisorLeft);
  if (state.starting) return 'Starting Puddle.';
  return state.supervisorLeft ? `Puddle is stopped. ${SUPERVISOR_LEFT}` : 'Puddle is stopped.';
}

/** Windows: a connector that supervisor stopped, which only its own next start brings back. */
export const SUPERVISOR_CONNECTOR_OFF =
  "Remote access stays off until Puddle's background supervisor next starts.";

type ReviewedServices = Pick<HostShutdownReview, 'connector'> &
  Pick<FrontendShutdownReview, 'connector_kept'> & {
    daemon_stop: FrontendDaemonStop;
  };

/**
 * Whether the attempt shows a Remote access step: only a connector Puddle stops. A nohup host's
 * connector, and a Windows one another process serves (`connector_kept`), keep running.
 */
export function connectorStep(review: ReviewedServices): boolean {
  return (
    review.connector === 'running' && review.daemon_stop !== 'detached' && !review.connector_kept
  );
}

/** The lines under the inventory: daemon-owned work, then what happens to remote access. */
export function alsoStopsLines(
  review: ReviewedServices & Pick<HostShutdownReview, 'daemon_work'>,
): string[] {
  const connector =
    review.connector !== 'running'
      ? null
      : connectorStep(review)
        ? COPY.connector
        : COPY.connectorKept;
  return [daemonWorkLine(review.daemon_work), connector].filter((line): line is string => !!line);
}

type Reason = FrontendShutdownProgress['not_stopped'][number]['reason'];

/**
 * Why one session was left running (2.6). A reason this window does not know still gets a
 * plain line, never a blank row.
 */
export function survivorLine(reason: Reason | string, name: string | null): string {
  const who = name ?? 'A session';
  switch (reason) {
    case 'unconsented_work':
      return `${who} started working after you reviewed. It was left running.`;
    case 'stop_unconfirmed':
      return `${who} was asked to stop but has not confirmed. Its conversation is saved. Check it, then shut down again.`;
    case 'unsaved':
      return `${who} is still saving. It was left running.`;
    case 'unavailable':
      return `${who} could not be inspected. It was left running.`;
    case 'huddle_cleanup':
      return `${who} has agents whose stop is not confirmed.`;
    case 'launched_during_shutdown':
      return 'A session started during shut down. It was left running.';
    case 'stop_pending':
      return `${who} was asked to stop earlier and has not confirmed. It was left running.`;
    case 'changed':
      return `${who} changed after you reviewed. It was left running.`;
    default:
      return `${who} was not stopped. It was left running.`;
  }
}

/** Why the daemon or remote access did not stop. */
export function serviceLine(what: 'daemon' | 'connector', reason: Reason | string): string {
  const service = what === 'daemon' ? 'The daemon' : 'Remote access';
  switch (reason) {
    case 'service_reply_lost':
      return `${service}: the stop was sent but not confirmed. Puddle will not send it again.`;
    case 'service_unconfirmed':
      return `${service} was asked to stop but has not confirmed. Puddle will not ask again.`;
    case 'changed':
      return `${service} was not stopped because something changed during shut down. It was left running.`;
    case 'update_in_progress':
      return `${service} was left running because an update is being applied.`;
    case 'busy':
      return `${service} was left running because Puddle is preparing an update.`;
    case 'removal_in_progress':
      return `${service} was left running because Puddle is being removed from this host.`;
    case 'unsupported_supervision':
      return `${service} was left running because Puddle cannot stop it on this host.`;
    case 'unavailable':
      return `${service} was left running because Puddle could not identify its service.`;
    default:
      return `${service} was not stopped. It was left running.`;
  }
}

/** Said when the connector this attempt stopped stays stopped beside a daemon that may run. */
export const CONNECTOR_PENDING =
  'Remote access was stopped and stays off until Puddle is next started after a shut down, or the host restarts.';
