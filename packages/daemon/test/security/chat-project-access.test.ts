import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { bearerAuth } from '../../src/security/middleware.js';
import { profileAccessMiddleware } from '../../src/security/profile-access.js';

/**
 * Chat project creation (fork protocol 65, chat-mode C30) writes a new folder
 * on the host. Profile access refuses it to a remote lease, as the connector
 * does, and the chat root setting cannot be changed remotely either. A remote
 * lease still lists its projects, now with `kind`.
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function fixture() {
  const db = openDatabase(':memory:');
  cleanup.push(() => db.close());
  const stores = {
    profiles: new ProfileStore(db),
    projects: new ProjectStore(db),
    sessions: new SessionStore(db),
    accounts: new AccountStore(db),
    repos: new RepoStore(db),
  };
  const profile = stores.profiles.create({ name: 'one', branch_prefix: '' });
  const repo = stores.repos.create({
    path: '/tmp/chat-access-one',
    default_base_branch: '',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  stores.projects.create({ name: 'chat', profile_id: profile.id, repo_id: repo.id }, 'chat');
  const authority = new LeaseRegistry();
  cleanup.push(() => authority.dispose());
  const app = new Hono();
  app.onError((error, c) =>
    c.json({ error: 'denied' }, error instanceof ApiError ? (error.status as 403) : 500),
  );
  app.use('/api/*', bearerAuth(authority));
  app.use(
    '/api/*',
    profileAccessMiddleware({ ...stores, service: { list: (f) => stores.sessions.list(f) } }),
  );
  const reached: string[] = [];
  app.post('/api/projects/chat', (c) => {
    reached.push('create');
    return c.json({}, 201);
  });
  app.patch('/api/profiles/:id/settings', (c) => {
    reached.push('settings');
    return c.json({});
  });
  const request = (method: string, path: string, token: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { profile, authority, request, reached };
}

it('refuses chat project creation and the chat root setting to a remote lease', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const body = { profile_id: f.profile.id, name: 'Trip' };
  expect((await f.request('POST', '/api/projects/chat', remote, body)).status).toBe(403);
  expect(
    (
      await f.request('PATCH', `/api/profiles/${f.profile.id}/settings`, remote, {
        chatProjectsRoot: '/tmp',
      })
    ).status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches both.
  const local = f.authority.create().token;
  expect((await f.request('POST', '/api/projects/chat', local, body)).status).toBe(201);
  expect(
    (
      await f.request('PATCH', `/api/profiles/${f.profile.id}/settings`, local, {
        chatProjectsRoot: '/tmp',
      })
    ).status,
  ).toBe(200);
  expect(f.reached).toEqual(['create', 'settings']);
});

it('lists a remote lease its projects with their kind', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const listed = (await (await f.request('GET', '/api/projects', remote)).json()) as unknown[];
  expect(listed).toEqual([expect.objectContaining({ name: 'chat', kind: 'chat' })]);
});
