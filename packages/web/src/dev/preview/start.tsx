import { createRoot } from 'react-dom/client';
import { installBrowserTransport } from '../../lib/transport/browser-transport';
import { tokenStore } from '../../lib/transport/auth';
import { profileStore } from '../../features/profile/profile-store';
import { profile, project } from './data';
import { previewRequest } from './requests';
import { live, PreviewSocket } from './socket';

export async function startPreview() {
  installBrowserTransport({
    scope: 'ui-preview',
    request: previewRequest,
    socket: () => {
      const socket = new PreviewSocket();
      live.add(socket);
      return socket;
    },
    input: async () => {
      throw new Error('Terminals need a daemon.');
    },
  });
  // Raw transfer/frontend callers also terminate in fixtures. Vite's preview
  // mode has no gateway, so even an unhandled URL cannot reach the daemon.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin === location.origin && /^\/(api|frontend|proxy)(\/|$)/.test(url.pathname)) {
      return previewRequest(
        init?.method ?? (input instanceof Request ? input.method : 'GET'),
        url.href,
      );
    }
    return nativeFetch(input, init);
  };
  tokenStore.set('sample-data-only');
  profileStore.set(profile.id);
  if (location.pathname === '/') history.replaceState(null, '', `/project/${project.id}`);
  const { App } = await import('../../App');
  createRoot(document.getElementById('root')!).render(<App />);
}
