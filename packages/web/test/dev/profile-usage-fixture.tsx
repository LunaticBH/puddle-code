import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accountSchema, accountUsageSchema, type AccountUsage } from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { ProfilePanel } from '../../src/features/profile/ProfilePanel';
import { selectProfile } from '../../src/features/profile/profile-store';
import { applyAccountEvent } from '../../src/lib/queries/account-events';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: the profile popover with two Claude Code accounts (roadmap
 * responsiveness L2). `work` is logged in, `personal` is not. Usage reads are held until
 * `releaseUsage()`, then answer as a host that is still reading the windows
 * (`subscription_state: 'refreshing'`). `deliver()` switches the replies to read windows and
 * sends the account change event, as the host does when its background read ends.
 *
 * Sign in (responsiveness L5): POST /login is answered at once unless `holdLogin()` holds it.
 * Its release function answers with a login stream, or with the host's refusal when passed
 * `false`. The socket opens and stays silent, so the login terminal attaches to nothing.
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
/** An open socket that never speaks: the login terminal attaches, and nothing runs. */
class SilentSocket implements FrontendSocket {
  private events = new EventTarget();
  readyState: number = WebSocket.CONNECTING;
  constructor() {
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.events.dispatchEvent(new Event('open'));
      this.events.dispatchEvent(
        new MessageEvent('message', { data: JSON.stringify({ t: 'authenticated' }) }),
      );
    });
  }
  addEventListener<K extends 'open' | 'message' | 'close'>(
    type: K,
    listener: (event: WebSocketEventMap[K]) => void,
  ) {
    this.events.addEventListener(type, listener as EventListener);
  }
  send() {
    /* No login runs in the fixture. */
  }
  close() {
    this.readyState = WebSocket.CLOSED;
  }
}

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
    // Turns the host cannot place between the profile's accounts (fork 82, K18).
    ...(loggedIn
      ? {
          agent_usage_shared: {
            input_tokens: 1_500,
            output_tokens: 240,
            cache_read_input_tokens: 90_000,
            cache_creation_input_tokens: 0,
            message_count: 5,
          },
        }
      : {}),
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
  const logins: number[] = [];
  let loginHeld: Promise<boolean> | null = null;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path) => {
      const login = /^\/api\/accounts\/(\d+)\/login$/.exec(path);
      if (method === 'POST' && login) {
        const id = Number(login[1]);
        logins.push(id);
        const ok = loginHeld ? await loginHeld : true;
        loginHeld = null;
        if (!ok)
          return Response.json(
            { error: { code: 'binary_unavailable', message: 'claude is not on the host PATH' } },
            { status: 409 },
          );
        return Response.json({ stream: `login-${id}`, term: 'xterm-256color' });
      }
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
    socket: () => new SilentSocket(),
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
    logins,
    /** Holds the next login request; the returned function answers it, refused on `false`. */
    holdLogin: () => {
      let release: (ok: boolean) => void = () => undefined;
      loginHeld = new Promise<boolean>((resolve) => (release = resolve));
      return (ok = true) => release(ok);
    },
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
