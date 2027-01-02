import {
  HOST_SHUTDOWN_FEATURE,
  WINDOWS_SHUTDOWN_FEATURE,
  frontendShutdownAcceptedSchema,
  hostReleaseCapabilitiesSchema,
  hostShutdownServicesResultSchema,
  releasePeerProtocol,
  supportsForkFeature,
  type HostShutdownServicesResult,
} from '@puddle/shared';
import type { ExecResult, Transport } from '../../transport/transport.js';
import { selectedHostHelper, selectedHostProtocol } from '../../installation/host/helper.js';
import { windowsOps, type WindowsHostOps } from '../windows/ops.js';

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

/** What Shut down needs of a local Windows home's operations (P5b). */
export type WindowsShutdownHost = Pick<
  WindowsHostOps,
  'supervisorMarker' | 'readSelectedFile' | 'runSelectedHelper'
>;

/**
 * The selected release predates the helper verbs, or its capabilities could not be read.
 * Thrown only before a command runs, so nothing was run and there is no journal to observe.
 */
export class UnsupportedShutdownHelper extends Error {
  constructor() {
    super('The selected host helper cannot shut down');
    this.name = 'UnsupportedShutdownHelper';
  }
}

/**
 * Each supervisor command the helper runs is bounded at 15 s and each stop waits up to 15 s
 * more for its proof. Its review, two stops and a restore stay within about twenty commands.
 * On Windows the supervisor's own exit is observed for up to 60 s more. Over SSH this
 * timeout ends only the local client, so the engine observes afterwards. On Windows it ends
 * the helper by handle, and the engine observes its journal the same way.
 */
const STOP_TIMEOUT_MS = 360_000;
const INSPECT_TIMEOUT_MS = 30_000;
const OUTPUT_LIMIT = 4096;

/**
 * Whether the local Windows home's selected release has the Windows helper verbs (fork 74),
 * read from its release metadata as two counters. Read each time: an update can change the
 * selected release under a running frontend.
 */
export async function windowsShutdownCapable(
  host: Pick<WindowsShutdownHost, 'readSelectedFile'>,
): Promise<boolean> {
  const text = await host.readSelectedFile('HOST_CAPABILITIES.json', 32768);
  if (text === null) return false;
  const capabilities = hostReleaseCapabilitiesSchema.parse(JSON.parse(text));
  const fork = await host.readSelectedFile('FORK_CAPABILITIES.json', 32768).catch(() => '');
  return supportsForkFeature(releasePeerProtocol(capabilities, fork), WINDOWS_SHUTDOWN_FEATURE);
}

type Verb = '--inspect-shutdown' | '--stop-services' | '--withdraw-exit';

/**
 * `windows` stands in for the home's operations on a local Windows host. Absent, they are
 * this machine's own (`windowsOps`).
 */
export function selectedShutdownHelper(
  transport: Transport,
  windows?: WindowsShutdownHost,
): ShutdownHelper {
  const timeout = (verb: Verb) =>
    verb === '--stop-services' ? STOP_TIMEOUT_MS : INSPECT_TIMEOUT_MS;
  const runPosix = async (verb: Verb, attempt: string): Promise<ExecResult> => {
    // An older selected release must never receive a management flag it does not know.
    // Read each time: an update can change the selected release under a running frontend.
    const release = await selectedHostProtocol(transport).catch(() => null);
    if (!supportsForkFeature(release, HOST_SHUTDOWN_FEATURE)) throw new UnsupportedShutdownHelper();
    return transport.exec(`${selectedHostHelper} ${verb} --attempt ${attempt}`, {
      timeoutMs: timeout(verb),
    });
  };
  // A local Windows home: argv to the selected release's node.exe, no shell, hidden. Its
  // helper over SSH does not exist, so such a host never reaches a command.
  const runWindows = async (verb: Verb, attempt: string): Promise<ExecResult> => {
    if (transport.kind !== 'local') throw new UnsupportedShutdownHelper();
    let host: WindowsShutdownHost | null;
    try {
      host = windows ?? windowsOps(transport);
    } catch {
      throw new UnsupportedShutdownHelper();
    }
    if (!host || !(await windowsShutdownCapable(host).catch(() => false)))
      throw new UnsupportedShutdownHelper();
    return host.runSelectedHelper([verb, '--attempt', attempt], timeout(verb));
  };
  const run = async (verb: Verb, input: string) => {
    const attempt = frontendShutdownAcceptedSchema.shape.attempt_id.parse(input);
    const result =
      transport.hostPlatform === 'win32'
        ? await runWindows(verb, attempt)
        : await runPosix(verb, attempt);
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
