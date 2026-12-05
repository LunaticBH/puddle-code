import { expect, it } from 'vitest';
import { notificationContentSchema, type Session } from '@puddle/shared';
import {
  LIMIT_NOTIFICATION_BODY,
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

const deps = {
  ptys: { notificationOutput: () => Promise.resolve('Here is the plan for the parser.\n') },
  adapters: { get: () => undefined },
  accounts: { get: () => undefined },
} as unknown as Pick<SessionServiceDeps, 'ptys' | 'adapters' | 'accounts'>;

it('offers Continue on… when the session has reached its usage limit', async () => {
  const content = await notificationContent(
    { ...session, limit_reached_at: '2026-12-05T10:05:00.000Z' },
    'waiting_input',
    deps,
  );
  expect(content.body).toBe(LIMIT_NOTIFICATION_BODY);
  expect(content.body).toContain('Usage limit reached');
  expect(content.body).toContain('Continue on…');
  expect(content.title).toBe('Refactor the parser');
  expect(notificationContentSchema.parse(content)).toEqual(content);
});

it('keeps the conversation preview when no limit is known', async () => {
  for (const limit of [undefined, null]) {
    const content = await notificationContent(
      { ...session, ...(limit === undefined ? {} : { limit_reached_at: limit }) },
      'waiting_input',
      deps,
    );
    expect(content.body).toBe('Here is the plan for the parser.');
  }
});
