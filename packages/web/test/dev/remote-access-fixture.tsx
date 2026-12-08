import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { frontendRemoteStatusSchema } from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { RemoteAccessSection } from '../../src/features/settings/remote-access/RemoteAccessSection';
import { selectProfile } from '../../src/features/profile/profile-store';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: Settings → Remote & Sync for a host whose remote access is enabled and
 * connected (roadmap responsiveness L5). Every status read is recorded in `reads`. `hold()`
 * holds the next reads until its release function runs, and `failNext()` makes the next read
 * fail as a lost host connection does. `poll()` reads again as the section's own poll would.
 * The "Remote & Sync" button shows and hides the section, as opening Settings again does.
 */
const status = frontendRemoteStatusSchema.parse({
  availability: 'ready',
  configured: true,
  enabled: true,
  connected: true,
  canDeleteRegistration: true,
  canManageMaintenance: true,
  supervisor: 'systemd',
  service: 'https://relay.example.test',
  app: 'https://app.example.test',
  devices: [],
});

export function mountRemoteAccessFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const reads: number[] = [];
  let held: Promise<void> | null = null;
  let fail = false;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path) => {
      if (method !== 'GET') throw new Error(`Remote access fixture sends no ${method} ${path}`);
      if (path === '/api/version') return Response.json(version);
      if (path === '/api/profiles') return Response.json([profile]);
      if (path === '/api/host')
        return Response.json({ username: 'preview', hostname: 'fixture-host', home: '/preview' });
      if (path === `/frontend/remote?profile=${encodeURIComponent(profile.id)}`) {
        reads.push(performance.now());
        if (held) await held;
        if (fail) {
          fail = false;
          return Response.json(
            {
              error: {
                code: 'remote_control_unavailable',
                message: 'Host control is unavailable. Check the host connection.',
              },
            },
            { status: 503 },
          );
        }
        return Response.json(status);
      }
      throw new Error(`Remote access fixture has no GET ${path}`);
    },
    socket: () => {
      throw new Error('Remote access fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Page() {
    const [shown, setShown] = useState(true);
    return (
      <main className="min-h-screen bg-surface p-5">
        <button type="button" className="mb-4 text-sm" onClick={() => setShown((v) => !v)}>
          Remote & Sync
        </button>
        <div data-remote-section className="max-w-2xl">
          {shown && <RemoteAccessSection />}
        </div>
      </main>
    );
  }
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <Page />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    reads,
    hold: () => {
      let release: () => void = () => undefined;
      held = new Promise<void>((resolve) => (release = resolve));
      return () => {
        held = null;
        release();
      };
    },
    failNext: () => {
      fail = true;
    },
    poll: () => client.refetchQueries({ queryKey: ['frontend-remote'] }),
  };
}
