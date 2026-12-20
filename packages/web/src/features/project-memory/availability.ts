import { PROJECT_MEMORY_FEATURE, supportsApplicationFeature } from '@puddle/shared';
import { useDaemonVersion } from '../../lib/queries/queries';
import { browserTransport } from '../../lib/transport/browser-transport';

type Protocol = { major: number; minor: number } | null | undefined;

/**
 * Whether this window offers the memory view (memory and history M18b). The
 * memory routes are local and SSH only, so a remote transport never offers
 * it, and a host below `PROJECT_MEMORY_FEATURE` has no routes to read.
 */
export function memoryOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, PROJECT_MEMORY_FEATURE);
}

/**
 * `memoryOffered` for this window. A version not read yet, or a failed read,
 * offers nothing and sends nothing. The daemon-free UI preview installs a
 * transport of its own and answers the routes itself, so it is not remote.
 */
export function useProjectMemoryOffered(): boolean {
  const version = useDaemonVersion();
  const remote = browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
  return memoryOffered(version.data?.protocol, remote);
}
