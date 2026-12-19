import { useDaemonVersion } from '../../../lib/queries/queries';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { continueOffered } from '../continue/availability';
import {
  archiveOffered,
  importOffered,
  linksState,
  searchOffered,
  type LinksState,
} from './availability';

/**
 * What this window offers of the archive, as `useChatProjectsOffered` decides
 * for chat projects: the daemon-free UI preview installs a transport of its
 * own and answers the routes itself, so it is not a remote transport.
 */
export function usePastChatsOffered(): {
  archive: boolean;
  import: boolean;
  links: boolean;
  linksState: LinksState;
  search: boolean;
  /** "Continue this chat" (memory and history M17a). */
  continue: boolean;
} {
  const version = useDaemonVersion();
  const protocol = version.data?.protocol;
  const remote = browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
  const links = linksState(protocol, remote, version.isError);
  return {
    archive: archiveOffered(protocol, remote),
    import: importOffered(protocol, remote),
    links: links === 'yes',
    linksState: links,
    search: searchOffered(protocol, remote),
    continue: continueOffered(protocol, remote),
  };
}
