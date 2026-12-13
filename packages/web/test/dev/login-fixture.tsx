import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  accountSchema,
  supportsApplicationFeature,
  type LoginCloseResponse,
  type WsServerMessage,
} from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { Toaster } from '../../src/components/ui/sonner';
import { AccountsSection } from '../../src/features/settings/sections/accounts';
import { selectProfile } from '../../src/features/profile/profile-store';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, settings, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: the login watch in Settings, Accounts (K21, protocol 28.73). `work` is
 * logged in and `personal` is not. Every non-GET request is recorded in `requests`.
 * `emit(message)` delivers a daemon message on every open socket, as the host's account event
 * would. `state.close` is the reply to the next close request. `hold()` keeps the next login
 * request unanswered until `release()`. `?protocol=28.72` serves a host from before the watch.
 * Claude Code imports an existing folder and Gemini CLI does not (K22, 28.74): a host from before
 * 28.74 says neither. Antigravity keeps one sign-in for the computer user (K23, 28.75): a host
 * from before 28.75 does not list it. Creating its account answers 409 `single_account`, as a
 * host whose other profile holds it would, and `?antigravity=held` gives this profile its one.
 */
const SINGLE_NOTE =
  'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.';
const query = new URLSearchParams(location.search);
const accounts = [
  ...['work', 'personal'].map((label, index) => ({
    agent_type: 'claude-code',
    label,
    logged_in: index === 0,
  })),
  ...(query.get('antigravity') === 'held'
    ? [{ agent_type: 'antigravity', label: 'mine', logged_in: false }]
    : []),
].map(({ agent_type, label, logged_in }, index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type,
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in,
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
    account_import: { example: '~/.claude' },
  },
  {
    id: 'gemini-cli',
    display_name: 'Gemini CLI',
    capabilities: { resume: true, skip_permissions: true },
    binary: 'gemini',
    available: true,
  },
  {
    id: 'antigravity',
    display_name: 'Antigravity',
    capabilities: { resume: true, skip_permissions: true },
    binary: 'agy',
    available: true,
    single_account: { note: SINGLE_NOTE },
  },
];

/** The agent list a host of `protocol` sends. */
function agentsFor(protocol: { major: number; minor: number }) {
  return agents
    .filter(
      (agent) =>
        agent.id !== 'antigravity' ||
        supportsApplicationFeature(protocol, { major: 28, minor: 75 }),
    )
    .map((agent) =>
      supportsApplicationFeature(protocol, { major: 28, minor: 74 })
        ? agent
        : (({ account_import: _, ...rest }) => rest)(agent),
    );
}

const sockets = new Set<FixtureSocket>();

class FixtureSocket implements FrontendSocket {
  private events = new EventTarget();
  readyState: number = WebSocket.CONNECTING;
  constructor() {
    sockets.add(this);
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.events.dispatchEvent(new Event('open'));
      this.deliver({ t: 'authenticated' });
    });
  }
  addEventListener<K extends 'open' | 'message' | 'close'>(
    type: K,
    listener: (event: WebSocketEventMap[K]) => void,
  ) {
    this.events.addEventListener(type, listener as EventListener);
  }
  deliver(message: WsServerMessage) {
    this.events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  send() {
    /* No login terminal runs in the fixture. */
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    sockets.delete(this);
  }
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export function mountLoginFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const requests: RecordedRequest[] = [];
  const state: { close: LoginCloseResponse } = {
    close: { logged_in: false, login_state: null, running: true },
  };
  let held: Promise<void> | null = null;
  let release: (() => void) | null = null;
  const [major, minor] = (query.get('protocol') ?? '').split('.').map(Number);
  const protocol = major && minor !== undefined ? { major, minor } : version.protocol;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET') {
        if (path === '/api/version') return Response.json({ ...version, protocol });
        if (path === '/api/agents') return Response.json(agentsFor(protocol));
        if (path.startsWith('/api/accounts')) return Response.json(accounts);
        if (path === `/api/profiles/${profile.id}/settings`) return Response.json(settings);
        throw new Error(`Login fixture has no GET ${path}`);
      }
      requests.push({ method, path, body });
      if (
        method === 'POST' &&
        path === '/api/accounts' &&
        (body as { agent_type?: unknown } | undefined)?.agent_type === 'antigravity'
      )
        return Response.json(
          { error: { code: 'single_account', message: SINGLE_NOTE } },
          { status: 409 },
        );
      if (method === 'POST' && path === '/api/accounts/verify')
        return Response.json({ checking: 2 }, { status: 202 });
      const login = /^\/api\/accounts\/(\d+)\/login$/.exec(path);
      if (method === 'POST' && login) {
        await held;
        return Response.json({
          stream: `login-${login[1]}`,
          term: 'agent',
          hint: 'A first sign-in closes this window by itself.',
        });
      }
      if (method === 'POST' && /^\/api\/accounts\/\d+\/login\/close$/.test(path))
        return Response.json(state.close);
      throw new Error(`Login fixture sends no ${method} ${path}`);
    },
    socket: () => new FixtureSocket(),
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <main className="mx-auto max-w-2xl bg-surface p-5">
          <AccountsSection />
        </main>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    requests,
    state,
    profile: profile.id,
    sockets: () => sockets.size,
    hold: () => {
      held = new Promise<void>((resolve) => (release = resolve));
    },
    release: () => {
      release?.();
      held = null;
    },
    emit: (message: WsServerMessage) => {
      for (const socket of sockets) socket.deliver(message);
    },
  };
}
