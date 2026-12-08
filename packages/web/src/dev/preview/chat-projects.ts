import { accountSchema, projectSchema, repoWithOrphansSchema, sessionSchema } from '@puddle/shared';
import { profile } from './data';

/**
 * A chat project for fixture pages (chat-mode C32). Deliberately synthetic:
 * made-up titles and times, no real conversation. It is not part of the
 * preview's own project list, so the preview's workspace checks are unchanged.
 */
export const chatProject = projectSchema.parse({
  id: '00000000c2',
  profile_id: profile.id,
  repo_id: 2,
  name: 'Reading list',
  kind: 'chat',
  abbrev: 'READ',
  created_at: '2026-12-01T09:00:00.000Z',
  updated_at: '2026-12-01T09:00:00.000Z',
});

export const chatProjectRepo = repoWithOrphansSchema.parse({
  id: 2,
  path: '/preview/puddle-chats/reading-list',
  default_base_branch: '',
  onboarding_notes: null,
  fetch_enabled: false,
  last_fetched_at: null,
  orphan_worktrees: [],
});

export const chatProjectAccounts = ['work', 'personal'].map((label, index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: 'claude-code',
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: profile.created_at,
  }),
);

/** Five chats and a shell, in no particular order, so the home must sort them. */
export function chatProjectSessions() {
  const rows: Array<{
    n: number;
    title: string | null;
    agent: string | null;
    active: string | null;
    updated?: string;
    status?: string;
    kind?: 'agent' | 'terminal';
    account?: number;
  }> = [
    { n: 1, title: 'Summer novels', agent: null, active: '2026-12-03T10:00:00.000Z' },
    { n: 2, title: null, agent: 'Poetry for the train', active: '2026-12-07T18:30:00.000Z' },
    {
      n: 3,
      title: 'Garden books',
      agent: 'Books about soil and seeds',
      active: null,
      updated: '2026-12-05T08:00:00.000Z',
      account: 2,
    },
    {
      n: 4,
      title: 'Old notes',
      agent: null,
      active: '2026-12-08T07:00:00.000Z',
      status: 'archived',
    },
    {
      n: 5,
      title: 'History of maps',
      agent: null,
      active: '2026-12-06T12:00:00.000Z',
      status: 'waiting_input',
    },
    {
      n: 6,
      title: 'Shell',
      agent: null,
      active: '2026-12-01T12:00:00.000Z',
      kind: 'terminal',
    },
  ];
  return rows.map((row) =>
    sessionSchema.parse({
      id: `00000000-0000-4000-8000-0000000002${row.n}0`,
      project_id: chatProject.id,
      account_id: row.kind === 'terminal' ? null : (row.account ?? 1),
      worktree_path: chatProjectRepo.path,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: row.kind ?? 'agent',
      agent_type: row.kind === 'terminal' ? null : 'claude-code',
      agent_session_ref: null,
      title: row.title,
      agent_title: row.agent,
      status: row.status ?? 'exited',
      skip_permissions: false,
      created_at: '2026-12-01T09:00:00.000Z',
      updated_at: row.updated ?? row.active ?? '2026-12-01T09:00:00.000Z',
      last_activity_at: row.active,
    }),
  );
}
