import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { profileSettingsSchema } from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { SessionsSection } from '../../src/features/settings/sections/sessions';
import { selectProfile } from '../../src/features/profile/profile-store';
import { applyTheme } from '../../src/lib/appearance/theme';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: Settings → Sessions against a Windows host whose agent
 * starts through cmd.exe, as the daemon's settings route answers there. A
 * continue message with `%`, `!` or a quote is refused with 400
 * `invalid_continue_prompt`, and any other is stored. Every PATCH is recorded
 * in `patches`. `theme()` switches between light and dark. `?stored=retired`
 * starts from a profile that saved the retired default text with Reset to default.
 */
export function mountContinueMessageFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const patches: unknown[] = [];
  const retired =
    new URLSearchParams(window.location.search).get('stored') === 'retired'
      ? {
          autoContinueTemplate:
            'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.',
        }
      : {};
  // A daemon answers through the shared schema, which fills every default (peerLimits too).
  let settings: Record<string, unknown> = {
    ...profileSettingsSchema.parse({}),
    autoContinue: true,
    ...retired,
  };
  const settingsPath = `/api/profiles/${profile.id}/settings`;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET' && path === '/api/version') return Response.json(version);
      if (method === 'GET' && path === '/api/profiles') return Response.json([profile]);
      if (method === 'GET' && path === settingsPath) return Response.json(settings);
      if (method === 'PATCH' && path === settingsPath) {
        const patch = (typeof body === 'string' ? JSON.parse(body) : body) as Record<
          string,
          unknown
        >;
        patches.push(patch);
        const text = patch['autoContinueTemplate'];
        const refused = typeof text === 'string' ? /[%!"]/.exec(text)?.[0] : undefined;
        if (refused)
          return Response.json(
            {
              error: {
                code: 'invalid_continue_prompt',
                message: `Claude Code starts through cmd.exe on this host, so the continue message cannot contain '${refused}'.`,
              },
            },
            { status: 400 },
          );
        settings = { ...settings, ...patch };
        return Response.json(settings);
      }
      // The history skill report (fork 94), as the preview answers it: no accounts, so no lines.
      if (method === 'GET' && path === `/api/profiles/${profile.id}/history-skill`)
        return Response.json({
          enabled: settings['historySkill'] === true,
          shared: 'off',
          accounts: [],
          accounts_cut: false,
        });
      if (method === 'GET') return Response.json([]);
      throw new Error(`Continue message fixture has no ${method} ${path}`);
    },
    socket: () => {
      throw new Error('Continue message fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <main className="min-h-screen bg-surface p-5">
          <div data-sessions-section className="max-w-2xl">
            <SessionsSection />
          </div>
        </main>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    patches,
    theme: (theme: 'light' | 'dark') => applyTheme(theme),
  };
}
