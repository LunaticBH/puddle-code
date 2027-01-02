import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { bearerAuth } from '../../src/security/middleware.js';
import { profileAccessMiddleware } from '../../src/security/profile-access.js';
import { ApiError } from '../../src/http/errors.js';

/**
 * A session's model and effort (fork protocol 63, chat-mode C28). A remote lease
 * cannot set them when it creates a session until the reviewed remote package
 * C33: the connector refuses the body, and profile access refuses it again. The
 * stored fields name settings, not conversation content, so remote reads of the
 * lease's own sessions keep them.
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
    path: '/tmp/launch-options-one',
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = stores.projects.create({ name: 'one', profile_id: profile.id, repo_id: repo.id });
  const account = stores.accounts.create({
    profile_id: profile.id,
    agent_type: 'fake',
    label: 'main',
    config_dir: '/tmp/launch-options-config-one',
    skip_permissions_default: false,
  });
  const session = stores.sessions.create({
    id: randomUUID(),
    project_id: project.id,
    account_id: account.id,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'fake',
    title: 'one',
    skip_permissions: false,
    agent_model: 'sonnet',
    agent_effort: 'high',
  });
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
  const reached: unknown[] = [];
  app.post('/api/sessions', async (c) => {
    reached.push(await c.req.json());
    return c.json({}, 201);
  });
  app.get('/api/sessions/:id', (c) => c.json(stores.sessions.get(c.req.param('id'))));
  app.on(['GET', 'PUT'], '/api/sessions/:id/agent-settings', async (c) => {
    reached.push({ settings: c.req.method });
    return c.json({});
  });
  const request = (method: string, path: string, token: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { profile, project, account, session, authority, request, reached };
}

it('refuses a remote creation that carries a model or an effort, and keeps the plain one', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const body = { project_id: f.project.id, account_id: f.account.id };
  expect((await f.request('POST', '/api/sessions', remote, body)).status).toBe(201);
  for (const extra of [{ model: 'sonnet' }, { effort: 'high' }, { model: 'opus', effort: 'max' }])
    expect(
      (await f.request('POST', '/api/sessions', remote, { ...body, ...extra })).status,
      JSON.stringify(extra),
    ).toBe(403);
  expect(f.reached).toEqual([body]);
  // A local lease keeps both.
  const local = f.authority.create().token;
  const chosen = { ...body, model: 'sonnet', effort: 'high' };
  expect((await f.request('POST', '/api/sessions', local, chosen)).status).toBe(201);
  expect(f.reached.at(-1)).toEqual(chosen);
});

it('shows the stored model and effort on the remote session reads', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const list = (await (await f.request('GET', '/api/sessions', remote)).json()) as unknown[];
  expect(list).toEqual([
    expect.objectContaining({ id: f.session.id, agent_model: 'sonnet', agent_effort: 'high' }),
  ]);
  const one = await f.request('GET', `/api/sessions/${f.session.id}`, remote);
  expect(await one.json()).toMatchObject({ agent_model: 'sonnet', agent_effort: 'high' });
});

it('denies the agent settings route (fork 64) to a remote lease of the same profile', async () => {
  // Reading and changing a stored choice stay local/SSH until the remote review (C33).
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const path = `/api/sessions/${f.session.id}/agent-settings`;
  expect((await f.request('GET', path, remote)).status).toBe(403);
  for (const body of [
    { model: null, effort: null },
    { model: 'opus', effort: 'max' },
  ])
    expect((await f.request('PUT', path, remote, body)).status, JSON.stringify(body)).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches both.
  const local = f.authority.create().token;
  expect((await f.request('GET', path, local)).status).toBe(200);
  expect((await f.request('PUT', path, local, { model: null, effort: null })).status).toBe(200);
  expect(f.reached).toEqual([{ settings: 'GET' }, { settings: 'PUT' }]);
});
