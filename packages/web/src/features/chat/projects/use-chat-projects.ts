import { useDaemonVersion } from '../../../lib/queries/queries';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { chatProjectsOffered } from './chat-projects';

/**
 * Whether this window offers "New chat project" (fork 65, local and SSH only).
 * The daemon-free UI preview installs a transport of its own and answers the
 * route itself, so it is not a remote transport.
 */
export function useChatProjectsOffered(): boolean {
  const protocol = useDaemonVersion().data?.protocol;
  return chatProjectsOffered(
    protocol,
    browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
  );
}
