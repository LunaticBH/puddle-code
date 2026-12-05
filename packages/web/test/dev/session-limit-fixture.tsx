import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { accountSchema, sessionSchema } from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { SessionRow } from '../../src/features/workspace/sessions/sidebar/SessionRow';
import { selectProfile } from '../../src/features/profile/profile-store';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { previewRequest } from '../../src/dev/preview/requests';
import { profile, project, repo } from '../../src/dev/preview/data';
import '../../src/styles/app.css';
import '../../src/features/workspace/sessions/session-sidebar.css';

/**
 * Synthetic data only: two accounts of one agent, one account of another agent, and agent
 * sessions on them. Two sessions are at their limit, and only the first can move elsewhere.
 */
const accounts = [
  ['work', 'claude-code'],
  ['personal', 'claude-code'],
  ['solo', 'codex'],
].map(([label, agent], index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: agent,
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: profile.created_at,
  }),
);
const agentSession = (index: number, title: string, limit: string | null, account = accounts[0]!) =>
  sessionSchema.parse({
    id: `00000000-0000-4000-8000-0000000001${index}0`,
    project_id: project.id,
    account_id: account.id,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'preview/limit',
    separate_branch: true,
    kind: 'agent',
    agent_type: account.agent_type,
    agent_session_ref: null,
    title,
    status: 'waiting_input',
    skip_permissions: false,
    created_at: profile.created_at,
    updated_at: profile.created_at,
    last_activity_at: profile.created_at,
    ...(limit ? { limit_reached_at: limit } : {}),
  });
const sessions = [
  agentSession(1, 'At its usage limit', '2026-12-05T10:00:00.000Z'),
  agentSession(2, 'Within its usage limit', null),
  agentSession(3, 'At its limit with no other account', '2026-12-05T10:00:00.000Z', accounts[2]),
];

export function mountSessionLimitFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET' && path.startsWith('/api/accounts')) return Response.json(accounts);
      if (method !== 'GET') throw new Error(`Session limit fixture sends no ${method}`);
      return previewRequest(method, path, body);
    },
    socket: () => {
      throw new Error('Session limit fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const labels = new Map(accounts.map((account) => [account.id, account.label]));
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider delayDuration={0}>
          <nav className="w-72 bg-surface p-2">
            <ul>
              {sessions.map((session) => (
                <li key={session.id}>
                  <SessionRow
                    session={session}
                    activeSessionId={null}
                    accountLabel={labels}
                    onArchived={() => undefined}
                    ellipsis
                  />
                </li>
              ))}
            </ul>
          </nav>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { sessions: sessions.map((session) => session.id) };
}
