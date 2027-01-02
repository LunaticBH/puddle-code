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
 * Account usage (fork 66 adds the ages of its values and the windows' state)
 * stays local/SSH: a remote lease of the account's own profile cannot read it,
 * so none of its fields reach a remote browser. A local lease reads it.
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

it('denies the usage route to a remote lease of the same profile', async () => {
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
    config_dir: '/tmp/usage-access-config-one',
    skip_permissions_default: false,
  });
  const authority = new LeaseRegistry();
  cleanup.push(() => authority.dispose());
  const reached: string[] = [];
  const app = new Hono();
  app.onError((error, c) =>
    c.json({ error: 'denied' }, error instanceof ApiError ? (error.status as 403) : 500),
  );
  app.use('/api/*', bearerAuth(authority));
  app.use(
    '/api/*',
    profileAccessMiddleware({ ...stores, service: { list: (f) => stores.sessions.list(f) } }),
  );
  app.get('/api/accounts/:id/usage', (c) => {
    reached.push(c.req.path);
    return c.json({ subscription_state: 'current', agent_usage_at: null });
  });
  const read = (token: string, query = '') =>
    app.request(`/api/accounts/${account.id}/usage${query}`, {
      headers: { authorization: `Bearer ${token}` },
    });

  const remote = authority.create(profile.id).token;
  expect((await read(remote)).status).toBe(403);
  expect((await read(remote, `?profile=${profile.id}`)).status).toBe(403);
  expect(reached).toEqual([]);

  const local = authority.create().token;
  expect((await read(local)).status).toBe(200);
  expect(reached).toEqual([`/api/accounts/${account.id}/usage`]);
});
