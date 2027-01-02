import { randomUUID } from 'node:crypto';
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
 * The owner routes of peer agents are local and SSH only (roadmap 3.21). A
 * remote lease, even of the chat's own profile, never reaches them: profile
 * access refuses with its default deny. X7 adds the per-chat switch
 * `PUT /api/sessions/:id/peer-control` (fork 105), and the peer fields of the
 * account and profile settings writes, which were already local and SSH only.
 * X12 adds `GET /api/sessions/:id/peers`, X14 `POST /api/sessions/:id/peers/stop`,
 * X17 `POST /api/sessions/:id/peer/hand-back`, X16 `POST /api/sessions/:id/peer/move/cancel`,
 * X22 `GET /api/sessions/:id/peer/move/:move_id/note`.
 * Later packages add their own routes here (X31).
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
  const second = stores.profiles.create({ name: 'two', branch_prefix: '' });
  const repo = stores.repos.create({
    path: '/tmp/peer-owner-routes-one',
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = stores.projects.create({ name: 'one', profile_id: profile.id, repo_id: repo.id });
  const account = stores.accounts.create({
    profile_id: profile.id,
    agent_type: 'fake',
    label: 'main',
    config_dir: '/tmp/peer-owner-routes-config-one',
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
  const reached: string[] = [];
  app.put('/api/sessions/:id/peer-control', (c) => {
    reached.push('peer-control');
    return c.json({});
  });
  app.get('/api/sessions/:id/peers', (c) => {
    reached.push('peers');
    return c.json({ chats: [], more: false });
  });
  app.post('/api/sessions/:id/peers/stop', (c) => {
    reached.push('peers-stop');
    return c.json({ chats: [] });
  });
  app.post('/api/sessions/:id/peer/hand-back', (c) => {
    reached.push('hand-back');
    return c.json({});
  });
  app.post('/api/sessions/:id/peer/move/cancel', (c) => {
    reached.push('move-cancel');
    return c.json({});
  });
  app.get('/api/sessions/:id/peer/move/:move/note', (c) => {
    reached.push('move-note');
    return c.json({});
  });
  app.patch('/api/accounts/:id', (c) => {
    reached.push('account');
    return c.json({});
  });
  app.patch('/api/profiles/:id/settings', (c) => {
    reached.push('settings');
    return c.json({});
  });
  const request = (method: string, path: string, token: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { profile, second, account, session, authority, request, reached };
}

it('denies the per-chat peer switch to a remote lease of the chat’s own profile', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const path = `/api/sessions/${f.session.id}/peer-control`;
  for (const peer_control of [true, false, null])
    expect(
      (await f.request('PUT', path, remote, { peer_control })).status,
      String(peer_control),
    ).toBe(403);
  // Another profile's lease, and an unknown chat, are refused the same way.
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('PUT', path, other, { peer_control: true })).status).toBe(403);
  expect(
    (
      await f.request('PUT', `/api/sessions/${randomUUID()}/peer-control`, remote, {
        peer_control: true,
      })
    ).status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('PUT', path, local, { peer_control: false })).status).toBe(200);
  expect(f.reached).toEqual(['peer-control']);
});

it('denies the account peer fields and the profile peer settings to a remote lease', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const account = `/api/accounts/${f.account.id}`;
  const settings = `/api/profiles/${f.profile.id}/settings`;
  for (const body of [{ peer_access: 'off' }, { peer_note: 'Reviews.' }, { peer_note: null }])
    expect((await f.request('PATCH', account, remote, body)).status, JSON.stringify(body)).toBe(
      403,
    );
  for (const body of [{ peerControl: true }, { peerLimits: { maxDepth: null } }])
    expect((await f.request('PATCH', settings, remote, body)).status, JSON.stringify(body)).toBe(
      403,
    );
  expect(f.reached).toEqual([]);
  const local = f.authority.create().token;
  expect((await f.request('PATCH', account, local, { peer_access: 'off' })).status).toBe(200);
  expect((await f.request('PATCH', settings, local, { peerControl: true })).status).toBe(200);
  expect(f.reached).toEqual(['account', 'settings']);
});

it('denies the list of the chats a chat started to a remote lease (X12)', async () => {
  const f = fixture();
  const path = `/api/sessions/${f.session.id}/peers`;
  // A remote lease of the chat's own profile, another profile's, and an unknown chat.
  const remote = f.authority.create(f.profile.id).token;
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('GET', path, remote)).status).toBe(403);
  expect((await f.request('GET', path, other)).status).toBe(403);
  expect((await f.request('GET', `/api/sessions/${randomUUID()}/peers`, remote)).status).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('GET', path, local)).status).toBe(200);
  expect(f.reached).toEqual(['peers']);
});

it('denies the owner’s stop of the chats a chat started to a remote lease (X14)', async () => {
  const f = fixture();
  const path = `/api/sessions/${f.session.id}/peers/stop`;
  // A remote lease of the chat's own profile, another profile's, and an unknown chat.
  const remote = f.authority.create(f.profile.id).token;
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('POST', path, remote)).status).toBe(403);
  expect((await f.request('POST', path, other)).status).toBe(403);
  expect((await f.request('POST', `/api/sessions/${randomUUID()}/peers/stop`, remote)).status).toBe(
    403,
  );
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('POST', path, local)).status).toBe(200);
  expect(f.reached).toEqual(['peers-stop']);
});

it('denies the owner’s hand back of a chat to a remote lease (X17)', async () => {
  const f = fixture();
  const path = `/api/sessions/${f.session.id}/peer/hand-back`;
  // A remote lease of the chat's own profile, another profile's, and an unknown chat.
  const remote = f.authority.create(f.profile.id).token;
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('POST', path, remote)).status).toBe(403);
  expect((await f.request('POST', path, other)).status).toBe(403);
  expect(
    (await f.request('POST', `/api/sessions/${randomUUID()}/peer/hand-back`, remote)).status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('POST', path, local)).status).toBe(200);
  expect(f.reached).toEqual(['hand-back']);
});

it('denies the owner’s cancel of a chat’s move to a remote lease (X16)', async () => {
  const f = fixture();
  const path = `/api/sessions/${f.session.id}/peer/move/cancel`;
  const body = { move_id: randomUUID() };
  // A remote lease of the chat's own profile, another profile's, and an unknown chat.
  const remote = f.authority.create(f.profile.id).token;
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('POST', path, remote, body)).status).toBe(403);
  expect((await f.request('POST', path, other, body)).status).toBe(403);
  expect(
    (await f.request('POST', `/api/sessions/${randomUUID()}/peer/move/cancel`, remote, body))
      .status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('POST', path, local, body)).status).toBe(200);
  expect(f.reached).toEqual(['move-cancel']);
});

it('denies the owner’s read of a move’s note to a remote lease (X22)', async () => {
  const f = fixture();
  const path = `/api/sessions/${f.session.id}/peer/move/${randomUUID()}/note`;
  // A remote lease of the chat's own profile, another profile's, and an unknown chat.
  const remote = f.authority.create(f.profile.id).token;
  const other = f.authority.create(f.second.id).token;
  expect((await f.request('GET', path, remote)).status).toBe(403);
  expect((await f.request('GET', path, other)).status).toBe(403);
  expect(
    (await f.request('GET', `/api/sessions/${randomUUID()}/peer/move/${randomUUID()}/note`, remote))
      .status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches it.
  const local = f.authority.create().token;
  expect((await f.request('GET', path, local)).status).toBe(200);
  expect(f.reached).toEqual(['move-note']);
});
