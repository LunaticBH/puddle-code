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
import { ProfileAccess, profileAccessMiddleware } from '../../src/security/profile-access.js';

/**
 * The login watch's routes (fork protocol 83, K21) are local/SSH only, like the
 * login itself: a remote lease of the account's own profile cannot close a
 * login or start Settings' re-check, and receives no login ending.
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
  const account = stores.accounts.create({
    profile_id: profile.id,
    agent_type: 'fake',
    label: 'main',
    config_dir: '/tmp/login-access-config-one',
    skip_permissions_default: false,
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
  app.post('/api/accounts/verify', (c) => {
    reached.push('verify');
    return c.json({ checking: 0 }, 202);
  });
  app.post('/api/accounts/:id/login/close', (c) => {
    reached.push(`close ${c.req.param('id')}`);
    return c.json({ logged_in: false, login_state: null, running: false });
  });
  const request = (path: string, token: string, body?: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { stores, profile, account, authority, request, reached };
}

it('denies the close and verify routes to a remote lease of the same profile', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  expect((await f.request(`/api/accounts/${f.account.id}/login/close`, remote)).status).toBe(403);
  expect(
    (await f.request('/api/accounts/verify', remote, { profile_id: f.profile.id })).status,
  ).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches both.
  const local = f.authority.create().token;
  expect((await f.request(`/api/accounts/${f.account.id}/login/close`, local)).status).toBe(200);
  expect(
    (await f.request('/api/accounts/verify', local, { profile_id: f.profile.id })).status,
  ).toBe(202);
  expect(f.reached).toEqual([`close ${f.account.id}`, 'verify']);
});

it('sends a remote lease the flag change but never how a login ended', () => {
  const f = fixture();
  const access = new ProfileAccess(f.stores);
  const plain = {
    t: 'account' as const,
    account_id: f.account.id,
    profile_id: f.profile.id,
    logged_in: true,
  };
  expect(access.event(f.profile.id, plain)).toEqual(plain);
  for (const login_state of ['signed_in', 'refused'] as const)
    expect(access.event(f.profile.id, { ...plain, login_state })).toBeNull();
});
