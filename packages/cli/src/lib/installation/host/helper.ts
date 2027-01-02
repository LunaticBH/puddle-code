import {
  hostReleaseCapabilitiesSchema,
  hostRemovalStatusSchema,
  releasePeerProtocol,
  type HostReleaseCapabilities,
  type HostRemovalStatus,
  type PeerProtocol,
} from '@puddle/shared';
import { windowsOps } from '../../host/windows/ops.js';
import { hostPaths } from '../../paths.js';
import type { Transport } from '../../transport/transport.js';
import { CliError } from '../../types.js';

export const selectedHostHelper = `${hostPaths.current}/bin/node ${hostPaths.current}/daemon/host-update.mjs --home ${hostPaths.home}`;
export const removalFailure = () =>
  new CliError(
    'upgrade_failed',
    'The recorded host removal could not be completed',
    'Inspect the recorded removal before continuing; no uncertain service action was automatically retried',
  );

/** Public passive metadata only; older executables must never receive unknown management flags. */
export async function selectedHostCapabilities(
  transport: Transport,
): Promise<HostReleaseCapabilities | null> {
  const windows = windowsOps(transport);
  if (windows) {
    const text = await windows
      .readSelectedFile('HOST_CAPABILITIES.json', 32768)
      .catch((): never => {
        throw removalFailure();
      });
    if (text === null) return null;
    try {
      return hostReleaseCapabilitiesSchema.parse(JSON.parse(text));
    } catch {
      throw removalFailure();
    }
  }
  const path = `${hostPaths.current}/HOST_CAPABILITIES.json`;
  const result = await transport.exec(
    `if [ -f ${path} ] && [ ! -L ${path} ]; then head -c 32769 ${path}; ` +
      `elif [ -e ${path} ] || [ -L ${path} ]; then exit 1; else exit 3; fi`,
    { timeoutMs: 15_000, purpose: 'read the installed host capabilities' },
  );
  if (result.code === 3) return null;
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > 32768) throw removalFailure();
  try {
    return hostReleaseCapabilitiesSchema.parse(JSON.parse(result.stdout));
  } catch {
    throw removalFailure();
  }
}

/**
 * The selected release's protocol as two counters (docs/roadmap/fork-protocol-counter.md
 * 5.1): `HOST_CAPABILITIES.json` read as above, then `FORK_CAPABILITIES.json` beside it.
 * Null when no release is selected. A fork file that cannot be read reads as fork 0, so an
 * offline gate never offers a fork feature on metadata it could not check.
 */
export async function selectedHostProtocol(transport: Transport): Promise<PeerProtocol | null> {
  const capabilities = await selectedHostCapabilities(transport);
  if (!capabilities) return null;
  return releasePeerProtocol(capabilities, await selectedForkCapabilities(transport));
}

/** The selected release's `FORK_CAPABILITIES.json` text, null when it has none. */
async function selectedForkCapabilities(transport: Transport): Promise<string | null> {
  const unreadable = '';
  const windows = windowsOps(transport);
  if (windows)
    return windows.readSelectedFile('FORK_CAPABILITIES.json', 32768).catch(() => unreadable);
  const path = `${hostPaths.current}/FORK_CAPABILITIES.json`;
  const result = await transport
    .exec(
      `if [ -f ${path} ] && [ ! -L ${path} ]; then head -c 32769 ${path}; ` +
        `elif [ -e ${path} ] || [ -L ${path} ]; then exit 1; else exit 3; fi`,
      { timeoutMs: 15_000, purpose: 'read the installed fork capabilities' },
    )
    .catch(() => null);
  if (result?.code === 3) return null;
  if (!result || result.code !== 0 || Buffer.byteLength(result.stdout) > 32768) return unreadable;
  return result.stdout;
}

export async function inspectHostRemoval(transport: Transport): Promise<HostRemovalStatus> {
  const windows = windowsOps(transport);
  const result = windows
    ? await windows.runSelectedHelper(['--inspect-removal'], 15_000)
    : await transport.exec(`${selectedHostHelper} --inspect-removal`, {
        timeoutMs: 15_000,
      });
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > 4096) throw removalFailure();
  try {
    return hostRemovalStatusSchema.parse(JSON.parse(result.stdout));
  } catch {
    throw removalFailure();
  }
}
