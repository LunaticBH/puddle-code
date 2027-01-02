import type { DaemonLease } from './frontend.js';

export interface TunnelReadinessOptions {
  /** The SSH-attached daemon this frontend holds, if any. */
  lease?: Pick<DaemonLease, 'ensureRunning' | 'suspended'>;
  /** True after this frontend's own Shut down stopped the host (fork 67). */
  stoppedOnRequest(): boolean;
  /** End-to-end probe through the forward's local port. */
  probe(localPort: number): Promise<boolean>;
}

/**
 * The SSH forward's readiness. After a Shut down nothing is meant to answer behind it, so
 * the local listener the caller already waited for is enough: a dropped link reconnects
 * once and the tunnel's loop goes quiet, rather than probing a stopped daemon every 10 s.
 * A failed restart of the attached daemon is a forward that is not ready, never a throw.
 */
export function tunnelReadiness(options: TunnelReadinessOptions) {
  return async (localPort: number): Promise<boolean> => {
    if (options.stoppedOnRequest() || options.lease?.suspended) return true;
    try {
      await options.lease?.ensureRunning();
    } catch {
      return false;
    }
    return options.probe(localPort);
  };
}
