import { expect, it } from 'vitest';
import { notificationContentSchema, type Account, type Session } from '@puddle/shared';
import {
  LIMIT_NOTIFICATION_BODY,
  LIMIT_ONLY_NOTIFICATION_BODY,
  notificationContent,
} from '../../src/sessions/notification-content.js';
import type { SessionServiceDeps } from '../../src/sessions/service.js';

const session: Session = {
  id: '11111111-1111-4111-8111-111111111111',
  project_id: 'a1b2c3d4e5',
  account_id: 1,
  worktree_path: '/tmp/wt',
  base_branch: 'main',
  branch: 'main',
  separate_branch: false,
  kind: 'agent',
  agent_type: 'claude-code',
  agent_session_ref: null,
  title: 'Refactor the parser',
  status: 'waiting_input',
  skip_permissions: false,
  created_at: '2026-12-05T10:00:00.000Z',
  updated_at: '2026-12-05T10:00:00.000Z',
  last_activity_at: null,
};

const account = (id: number, agent_type: string, profile_id = 'p1'): Account => ({
  id,
  profile_id,
  agent_type,
  label: `account-${id}`,
  config_dir: `/tmp/accounts/${id}`,
  skip_permissions_default: false,
  logged_in: true,
  created_at: '2026-12-05T10:00:00.000Z',
});

const depsWith = (accounts: Account[]) =>
  ({
    ptys: { notificationOutput: () => Promise.resolve('Here is the plan for the parser.\n') },
    adapters: { get: () => undefined },
    accounts: {
      get: (id: number) => {
        const found = accounts.find((a) => a.id === id);
        if (!found) throw new Error('account not found');
        return found;
      },
      list: (profileId?: string) => accounts.filter((a) => a.profile_id === profileId),
    },
  }) as unknown as Pick<SessionServiceDeps, 'ptys' | 'adapters' | 'accounts'>;

const twoAccounts = depsWith([account(1, 'claude-code'), account(2, 'claude-code')]);
const limited = { ...session, limit_reached_at: '2026-12-05T10:05:00.000Z' };

it('offers Continue on… when the session has reached its usage limit', async () => {
  const content = await notificationContent(limited, 'waiting_input', twoAccounts);
  expect(content.body).toBe(LIMIT_NOTIFICATION_BODY);
  expect(content.body).toContain('Usage limit reached');
  expect(content.body).toContain('Continue on…');
  expect(content.title).toBe('Refactor the parser');
  expect(notificationContentSchema.parse(content)).toEqual(content);
});

it('names no action when the profile has no other account of the agent', async () => {
  const cases = [
    // The only account of the profile.
    depsWith([account(1, 'claude-code')]),
    // Another account, but of another agent: that is a hand-off, not Continue on….
    depsWith([account(1, 'claude-code'), account(2, 'codex')]),
    // Another Claude account, but in another profile.
    depsWith([account(1, 'claude-code'), account(2, 'claude-code', 'p2')]),
    // The session's account is gone.
    depsWith([]),
  ];
  for (const deps of cases) {
    const content = await notificationContent(limited, 'waiting_input', deps);
    expect(content.body).toBe(LIMIT_ONLY_NOTIFICATION_BODY);
    expect(content.body).not.toContain('Continue on');
  }
});

it('names no action when the session menu would not offer it', async () => {
  for (const override of [{ worktree_missing: true }, { status: 'archived' as const }]) {
    const content = await notificationContent(
      { ...limited, ...override },
      'waiting_input',
      twoAccounts,
    );
    expect(content.body).toBe(LIMIT_ONLY_NOTIFICATION_BODY);
  }
});

it('keeps the conversation preview when no limit is known', async () => {
  for (const limit of [undefined, null]) {
    const content = await notificationContent(
      { ...session, ...(limit === undefined ? {} : { limit_reached_at: limit }) },
      'waiting_input',
      twoAccounts,
    );
    expect(content.body).toBe('Here is the plan for the parser.');
  }
});
