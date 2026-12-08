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
  if (!checked.refusal) return null;
  if (daemonStop === 'attached' && checked.refusal === 'unsupported_supervision') return null;
  return helperRefusalReason(checked.refusal);
}

/**
 * The daemon's review refined by the helper's read-only preflight: a refusal the helper
 * would make is shown before confirmation, and only the helper can see a stopped connector.
 */
export function refineReview(
  review: FrontendShutdownReview,
  checked: HostShutdownServicesResult,
): FrontendShutdownReview {
  if (hostRefusal(checked.refusal))
    return { ...review, availability: 'refused', refusal: checked.refusal };
  const refusal = preflightRefusal(checked, review.daemon_stop);
  return {
    ...review,
    ...(refusal ? { daemon_stop: 'unsupported' as const } : {}),
    ...(checked.refusal === null && checked.connector !== 'unknown'
      ? { connector: checked.connector === 'unconfirmed' ? 'unknown' : checked.connector }
      : {}),
  };
}
