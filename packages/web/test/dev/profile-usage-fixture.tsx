import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accountSchema, accountUsageSchema, type AccountUsage } from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { ProfilePanel } from '../../src/features/profile/ProfilePanel';
import { selectProfile } from '../../src/features/profile/profile-store';
import { applyAccountEvent } from '../../src/lib/queries/account-events';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: the profile popover with two Claude Code accounts (roadmap
 * responsiveness L2). `work` is logged in, `personal` is not. Usage reads are held until
 * `releaseUsage()`, then answer as a host that is still reading the windows
 * (`subscription_state: 'refreshing'`). `deliver()` switches the replies to read windows and
 * sends the account change event, as the host does when its background read ends.
 */
const accounts = ['work', 'personal'].map((label, index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: 'claude-code',
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in: index === 0,
    created_at: profile.created_at,
  }),
);
const agents = [
  {
    id: 'claude-code',
    display_name: 'Claude Code',
    capabilities: { resume: true, skip_permissions: true },
    binary: 'claude',
    available: true,
  },
];
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function usageFor(id: number, read: boolean): AccountUsage {
  const loggedIn = id === 1;
  return accountUsageSchema.parse({
    account_id: id,
    logged_in: loggedIn,
    session_count: loggedIn ? 4 : 0,
    active_session_count: loggedIn ? 1 : 0,
    last_activity_at: loggedIn ? minutesAgo(12) : null,
    agent_usage: loggedIn
      ? {
          input_tokens: 12_345,
          output_tokens: 6_100,
          cache_read_input_tokens: 4_200_000,
          cache_creation_input_tokens: 0,
          message_count: 87,
        }
      : null,
    agent_usage_at: loggedIn ? minutesAgo(1) : null,
    live_usage: loggedIn
      ? {
          captured_at: minutesAgo(1),
          context_used_percentage: 41,
          total_cost_usd: null,
          model: null,
        }
      : null,
    subscription:
      loggedIn && read
        ? {
            windows: [
              { key: 'session', label: 'Current session', used_percentage: 38, resets: '4pm' },
              { key: 'week', label: 'Current week', used_percentage: 61, resets: 'Fri' },
              { key: 'opus', label: 'Week (Opus)', used_percentage: 92, resets: 'Fri' },
            ],
            captured_at: minutesAgo(0),
          }
        : null,
    subscription_state: loggedIn ? (read ? 'current' : 'refreshing') : undefined,
  });
}

export function mountProfileUsageFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const usageReads: number[] = [];
  const state = { read: false };
  let held: Array<() => void> = [];
  let holding = true;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path) => {
      if (method !== 'GET') throw new Error(`Profile usage fixture sends no ${method} ${path}`);
      if (path === '/api/version') return Response.json(version);
      if (path === '/api/agents') return Response.json(agents);
      if (path === '/api/profiles') return Response.json([profile]);
      if (path === `/api/accounts?profile=${profile.id}`) return Response.json(accounts);
      const usage = /^\/api\/accounts\/(\d+)\/usage$/.exec(path);
      if (usage) {
        const id = Number(usage[1]);
        usageReads.push(id);
        if (holding) await new Promise<void>((resolve) => held.push(resolve));
        return Response.json(usageFor(id, state.read));
      }
      throw new Error(`Profile usage fixture has no GET ${path}`);
    },
    socket: () => {
      throw new Error('Profile usage fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <main className="flex min-h-screen justify-start bg-surface p-5">
          <ProfilePanel />
        </main>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    usageReads,
    releaseUsage: () => {
      holding = false;
      for (const resolve of held) resolve();
      held = [];
    },
    /** The host's background read has ended: the replies carry windows and the event lands. */
    deliver: async () => {
      state.read = true;
      await applyAccountEvent(client, {
        account_id: 1,
        profile_id: profile.id,
        logged_in: true,
      });
    },
  };
}
