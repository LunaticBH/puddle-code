import type {
  FrontendDaemonStop,
  FrontendShutdownProgress,
  FrontendShutdownReview,
  HostShutdownServicesResult,
} from '@puddle/shared';
import { helperRefusalReason } from './progress.js';

type Reason = FrontendShutdownProgress['not_stopped'][number]['reason'];

const HOST_REFUSALS = ['update_in_progress', 'busy', 'removal_in_progress'] as const;
type HostRefusal = (typeof HOST_REFUSALS)[number];
const hostRefusal = (refusal: string | null): refusal is HostRefusal =>
  (HOST_REFUSALS as readonly string[]).includes(refusal ?? '');

/**
 * Whether step 0 lets this attempt go on. An attached daemon has no service to stop, so
 * the helper's unsupported_supervision follows only once its update and removal checks
 * passed (they come first), and is no refusal there.
 */
export function preflightRefusal(
  checked: HostShutdownServicesResult,
  daemonStop: FrontendDaemonStop,
): Reason | null {
  if (!checked.refusal) {
    // A Windows stop needs the helper to have read the home's Windows marker itself.
    if (daemonStop === 'windows' && !windowsStart(checked)) return 'unsupported_supervision';
    return null;
  }
  if (daemonStop === 'attached' && checked.refusal === 'unsupported_supervision') return null;
  return helperRefusalReason(checked.refusal);
}

/**
 * What starts Puddle again after a Windows Shut down ends the supervisor: the home's logon
 * task at the next sign-in, or nothing until Puddle is opened. Null for any other host.
 */
function windowsStart(
  checked: HostShutdownServicesResult,
): FrontendShutdownReview['windows_start'] | null {
  if (checked.supervisor === 'windows_task') return 'sign_in';
  return checked.supervisor === 'windows_detached' ? 'launch' : null;
}

/**
 * The daemon's review refined by the helper's read-only preflight: a refusal the helper
 * would make is shown before confirmation, and only the helper can see a stopped connector.
 * On Windows only the helper knows what starts Puddle again: the daemon still reports that
 * host's supervisor as `unknown`, for older CLIs.
 */
export function refineReview(
  review: FrontendShutdownReview,
  checked: HostShutdownServicesResult,
): FrontendShutdownReview {
  if (hostRefusal(checked.refusal))
    return { ...review, availability: 'refused', refusal: checked.refusal };
  const refusal = preflightRefusal(checked, review.daemon_stop);
  const start = review.daemon_stop === 'windows' && !refusal ? windowsStart(checked) : null;
  return {
    ...review,
    ...(refusal ? { daemon_stop: 'unsupported' as const } : {}),
    ...(start ? { windows_start: start } : {}),
    ...(checked.refusal === null && checked.connector !== 'unknown'
      ? { connector: connectorShown(checked) }
      : {}),
    ...(checked.refusal === null && windowsConnectorKept(review.daemon_stop, checked)
      ? { connector_kept: true as const }
      : {}),
  };
}

function connectorShown(checked: HostShutdownServicesResult): FrontendShutdownReview['connector'] {
  return checked.connector === 'unconfirmed' ? 'unknown' : checked.connector;
}

/**
 * On Windows a connector that another process serves reads `running` too, but only one the
 * supervisor parents has a stop planned. The other keeps running, and the dialog says so
 * (fork 75), as it does for a connector a nohup host's owner started.
 */
function windowsConnectorKept(
  daemonStop: FrontendDaemonStop,
  checked: HostShutdownServicesResult,
): boolean {
  return (
    daemonStop === 'windows' &&
    checked.connector === 'running' &&
    !checked.actions.some((action) => action.name === 'stop-connector')
  );
}
