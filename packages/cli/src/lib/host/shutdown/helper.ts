import {
  HOST_SHUTDOWN_FEATURE,
  frontendShutdownAcceptedSchema,
  hostShutdownServicesResultSchema,
  supportsApplicationFeature,
  type HostShutdownServicesResult,
} from '@puddle/shared';
import type { Transport } from '../../transport/transport.js';
import { selectedHostCapabilities, selectedHostHelper } from '../../installation/host/helper.js';

/** The selected host helper's shut down verbs (P1b). Its output never reaches a browser. */
export interface ShutdownHelper {
  /** Read-only step 0. A recorded attempt is observed through its journal. */
  inspect(attemptId: string): Promise<HostShutdownServicesResult>;
  /**
   * One journalled stop per service, never called twice for one attempt. A detached daemon's
   * (P4) second call sends nothing: it only proves the exit the engine asked for.
   */
  stop(attemptId: string): Promise<HostShutdownServicesResult>;
  /**
   * P4: the detached daemon's exit recorded by `stop` was never sent. Records only that
   * fact, so the journal matches what was dispatched. Sends nothing.
   */
  withdraw(attemptId: string): Promise<HostShutdownServicesResult>;
}

/** The selected release predates the helper verbs. Nothing was run. */
export class UnsupportedShutdownHelper extends Error {
  constructor() {
    super('The selected host helper cannot shut down');
    this.name = 'UnsupportedShutdownHelper';
  }
}

/**
 * Each supervisor command the helper runs is bounded at 15 s and each stop waits up to 15 s
 * more for its proof. Its review, two stops and a restore stay within about twenty commands.
 * Over SSH this timeout ends only the local client, so the engine observes afterwards.
 */
const STOP_TIMEOUT_MS = 360_000;
const INSPECT_TIMEOUT_MS = 30_000;
const OUTPUT_LIMIT = 4096;

export function selectedShutdownHelper(transport: Transport): ShutdownHelper {
  const run = async (
    verb: '--inspect-shutdown' | '--stop-services' | '--withdraw-exit',
    input: string,
  ) => {
    const attempt = frontendShutdownAcceptedSchema.shape.attempt_id.parse(input);
    // These verbs run a POSIX command line. A Windows host has no such helper yet.
    if (transport.hostPlatform === 'win32') throw new UnsupportedShutdownHelper();
    // An older selected release must never receive a management flag it does not know.
    // Read each time: an update can change the selected release under a running frontend.
    const capabilities = await selectedHostCapabilities(transport).catch(() => null);
    if (
      !capabilities ||
      !supportsApplicationFeature(capabilities.application, HOST_SHUTDOWN_FEATURE)
    )
      throw new UnsupportedShutdownHelper();
    const result = await transport.exec(`${selectedHostHelper} ${verb} --attempt ${attempt}`, {
      timeoutMs: verb === '--stop-services' ? STOP_TIMEOUT_MS : INSPECT_TIMEOUT_MS,
    });
    // Diagnostics may name private paths. Only the bounded, strict result is read.
    if (result.code !== 0 || Buffer.byteLength(result.stdout) > OUTPUT_LIMIT)
      throw new Error('The host shut down helper did not answer');
    const parsed = hostShutdownServicesResultSchema.parse(JSON.parse(result.stdout));
    if (parsed.attempt_id !== attempt)
      throw new Error('The host shut down helper answered another attempt');
    return parsed;
  };
  return {
    inspect: (attemptId) => run('--inspect-shutdown', attemptId),
    stop: (attemptId) => run('--stop-services', attemptId),
    withdraw: (attemptId) => run('--withdraw-exit', attemptId),
  };
}
