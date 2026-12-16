import { useDaemonVersion } from '../../../lib/queries/queries';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { archiveOffered, importOffered } from './availability';

/**
 * What this window offers of the archive, as `useChatProjectsOffered` decides
 * for chat projects: the daemon-free UI preview installs a transport of its
 * own and answers the routes itself, so it is not a remote transport.
 */
export function usePastChatsOffered(): { archive: boolean; import: boolean } {
  const protocol = useDaemonVersion().data?.protocol;
  const remote = browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
  return { archive: archiveOffered(protocol, remote), import: importOffered(protocol, remote) };
}
