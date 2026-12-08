import {
  HOST_SHUTDOWN_FEATURE,
  hostUpdateTerminal,
  supportsApplicationFeature,
  type FrontendHostUpdateStatus,
  type FrontendStatus,
} from '@puddle/shared';

/**
 * Whether Settings, the palette and the host menu offer Shut down (2.2): only a local or SSH
 * frontend, never remote or mobile, on a daemon at the feature floor, whose own frontend says
 * it can stop the daemon (a supervised service or the SSH-attached daemon). nohup and none
 * hosts report `unsupported` and are not offered it. A window already showing Puddle stopped
 * offers Start Puddle instead: a review there could only wait for a daemon that is not running.
 */
export function shutdownOffered(input: {
  remote: boolean;
  protocol: { major: number; minor: number } | undefined;
  status: Pick<FrontendStatus, 'daemon_stop'> | undefined;
  stopped: boolean;
}): boolean {
  if (input.remote || input.stopped) return false;
  if (!supportsApplicationFeature(input.protocol, HOST_SHUTDOWN_FEATURE)) return false;
  const stop = input.status?.daemon_stop;
  return stop === 'service' || stop === 'attached';
}

/**
 * The refusal the dialog can show at once from the cached host-updates status: a dispatched
 * operation that has not ended. It is the helper's own criterion, so a staged or approved
 * update that was never dispatched does not refuse.
 */
export function cachedRefusal(
  updates: Pick<FrontendHostUpdateStatus, 'result'> | undefined,
): 'update_in_progress' | null {
  const operation = updates?.result?.operation;
  return operation?.dispatched && !hostUpdateTerminal(operation.phase)
    ? 'update_in_progress'
    : null;
}
