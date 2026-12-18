import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  accountSchema,
  connectorsCheckResponseSchema,
  profileParitySchema,
  type ParityAccount,
  type ParityConfigItem,
  type SharedConfigCategory,
} from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { Toaster } from '../../src/components/ui/sonner';
import { AccountsSection } from '../../src/features/settings/sections/accounts';
import { selectProfile } from '../../src/features/profile/profile-store';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { profile, settings, version } from '../../src/dev/preview/data';
import '../../src/styles/app.css';

/**
 * Synthetic data only: two Claude Code accounts of one profile. `work` is logged in and in
 * sync. `personal` is logged out and has drifted. `?protocol=28.43` serves a host from
 * before the parity route. Every non-GET request is recorded in `requests`, except the
 * accounts re-check Settings → Accounts sends as it opens (K21, 28.73), which goes to
 * `verifies` with its body. Each parity read is recorded in `parityReads`. Set `state.adoptChanged` to answer the next adopt with 409, and
 * `state.holdConnectors` to hold the connectors check until `releaseConnectors()`.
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
const digest = (digit: string) => digit.repeat(64);
const item = (
  name: string,
  state: ParityConfigItem['state'],
  account: string | null = digest('a'),
  shared: string | null = digest('a'),
): ParityConfigItem => ({ name, state, account_sha256: account, shared_sha256: shared });
const categories = (items: Partial<Record<SharedConfigCategory, ParityConfigItem[]>>) => {
  const all: SharedConfigCategory[] = [
    'claude_md',
    'skills',
    'agents',
    'output_styles',
    'settings',
    'mcp_servers',
    'memory',
  ];
  return Object.fromEntries(
    all.map((category) => [
      category,
      {
        // The host compares Claude's MCP servers. Memory is not compared yet.
        checked: category !== 'memory',
        items: items[category] ?? [],
      },
    ]),
  ) as ParityAccount['config']['categories'];
};
const usage = (remaining: number | null) => ({
  windows:
    remaining === null
      ? null
      : [
          {
            key: 'session',
            label: 'Current session',
            used_percentage: 100 - remaining,
            resets: '4pm (UTC)',
          },
        ],
  captured_at: remaining === null ? null : profile.created_at,
  live_report: null,
  remaining_percentage: remaining,
  source: remaining === null ? null : ('usage' as const),
});
const notChecked = { state: 'not_checked' as const, names: [], missing: [] };
const parity = profileParitySchema.parse({
  agent_type: 'claude-code',
  connectors_url: 'https://claude.ai/customize/connectors',
  accounts: [
    {
      account_id: 1,
      label: 'work',
      logged_in: true,
      login_check: 'checked',
      retention_days: 3650,
      usage: usage(62),
      config: {
        shared_config: true,
        error: null,
        categories: categories({
          claude_md: [item('CLAUDE.md', 'in_sync')],
          agents: [item('agents/review.md', 'in_sync')],
          skills: [{ name: 'deploy', state: 'in_sync' }],
          settings: [item('model', 'in_sync')],
          mcp_servers: [item('github', 'in_sync', digest('e'), digest('e'))],
        }),
      },
      connectors: notChecked,
    },
    {
      account_id: 2,
      label: 'personal',
      logged_in: false,
      login_check: 'checked',
      retention_days: 3650,
      usage: usage(null),
      config: {
        shared_config: true,
        error: null,
        categories: categories({
          claude_md: [item('CLAUDE.md', 'local_change', digest('b'), digest('a'))],
          agents: [
            item('agents/review.md', 'missing', null, digest('a')),
            item('agents/notes.md', 'extra', digest('c'), null),
          ],
          skills: [{ name: 'deploy', state: 'conflict' }],
          settings: [item('model', 'local_change', digest('d'), digest('a'))],
          mcp_servers: [
            item('github', 'missing', null, digest('e')),
            item('local-db', 'extra', digest('f'), null),
          ],
        }),
      },
      connectors: notChecked,
    },
  ],
});
const connectors = connectorsCheckResponseSchema.parse({
  agent_type: 'claude-code',
  connectors_url: parity.connectors_url,
  accounts: [
    {
      account_id: 1,
      connectors: { state: 'checked', names: ['claude.ai Gmail', 'claude.ai Drive'], missing: [] },
    },
    { account_id: 2, connectors: { state: 'logged_out', names: [], missing: [] } },
  ],
});

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export function mountProfileParityFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const requests: RecordedRequest[] = [];
  const parityReads: string[] = [];
  const verifies: unknown[] = [];
  const state = { adoptChanged: false, holdConnectors: false };
  let releaseConnectors: (() => void) | null = null;
  const [major, minor] = (new URLSearchParams(location.search).get('protocol') ?? '')
    .split('.')
    .map(Number);
  const protocol = major && minor !== undefined ? { major, minor } : version.protocol;
  // Apply compares every account again: here personal's missing agent is now in sync.
  const applied = {
    accounts: parity.accounts.map((account) => ({
      account_id: account.account_id,
      agent_type: 'claude-code',
      error: null,
      items: Object.entries(account.config.categories).flatMap(([category, { items }]) =>
        items.map((entry) => ({
          category,
          changed: false,
          ...entry,
          ...(account.account_id === 2 && entry.name === 'agents/review.md'
            ? { state: 'in_sync', account_sha256: digest('a') }
            : {}),
        })),
      ),
    })),
  };
  // Use shared replies with the one item it changed.
  const reset = {
    accounts: [
      {
        account_id: 2,
        agent_type: 'claude-code',
        error: null,
        items: [
          {
            category: 'claude_md',
            name: 'CLAUDE.md',
            state: 'in_sync',
            changed: true,
            account_sha256: digest('a'),
            shared_sha256: digest('a'),
          },
        ],
      },
    ],
  };
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET') {
        if (path === '/api/version') return Response.json({ ...version, protocol });
        if (path === '/api/agents') return Response.json(agents);
        if (path.startsWith('/api/accounts')) return Response.json(accounts);
        if (path === `/api/profiles/${profile.id}/settings`) {
          return Response.json({ ...settings, sharedAgentConfig: true });
        }
        if (path === `/api/profiles/${profile.id}/parity?agent=claude-code`) {
          parityReads.push(path);
          return Response.json(parity);
        }
        throw new Error(`Profile parity fixture has no GET ${path}`);
      }
      if (method === 'POST' && path === '/api/accounts/verify') {
        verifies.push(body);
        return Response.json({ checking: 0 }, { status: 202 });
      }
      requests.push({ method, path, body });
      const base = `/api/profiles/${profile.id}`;
      if (method === 'POST' && path === `${base}/parity/connectors?agent=claude-code`) {
        if (state.holdConnectors) {
          await new Promise<void>((resolve) => (releaseConnectors = resolve));
        }
        return Response.json(connectors);
      }
      if (method === 'POST' && path === `${base}/shared-config/apply`)
        return Response.json(applied);
      if (method === 'POST' && path === `${base}/shared-config/reset`) return Response.json(reset);
      if (method === 'POST' && path === `${base}/shared-config/adopt`) {
        if (state.adoptChanged) {
          state.adoptChanged = false;
          return Response.json(
            {
              error: {
                code: 'shared_item_changed',
                message: 'agents/notes.md changed since it was compared',
              },
            },
            { status: 409 },
          );
        }
        return Response.json(applied);
      }
      throw new Error(`Profile parity fixture sends no ${method} ${path}`);
    },
    socket: () => {
      throw new Error('Profile parity fixture has no socket');
    },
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
    parityReads,
    verifies,
    state,
    profile: profile.id,
    releaseConnectors: () => releaseConnectors?.(),
  };
}
