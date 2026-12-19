import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { agentHistoryRoutes } from '../../src/http/routes/agent-history.js';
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
import { grantWorld } from '../helpers/history-grants.js';

/**
 * History imports (application 28.77, memory and history M5) are local/SSH
 * only: a remote lease, even of the profile's own, reaches no import route in
 * any method and receives neither history event. A remote scope review comes
 * later (memory and history roadmap section 8).
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

const METHODS = ['GET', 'POST', 'DELETE'] as const;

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
  app.all('/api/profiles/:id/history/*', (c) => {
    reached.push(`${c.req.method} ${c.req.path}`);
    return c.json({});
  });
  app.all('/api/profiles/:id/history-skill', (c) => {
    reached.push(`${c.req.method} ${c.req.path}`);
    return c.json({});
  });
  const request = (method: string, path: string, token: string) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}` } });
  return { stores, profile, authority, request, reached };
}

it('denies every import route in every method to a remote lease of the same profile', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const paths = [
    `/api/profiles/${f.profile.id}/history/imports`,
    `/api/profiles/${f.profile.id}/history/imports/0123456789abcdef`,
    `/api/profiles/${f.profile.id}/history`,
  ];
  for (const path of paths)
    for (const method of METHODS)
      expect((await f.request(method, path, remote)).status, `${method} ${path}`).toBe(403);
  expect(f.reached).toEqual([]);
  // A local lease reaches them.
  const local = f.authority.create().token;
  expect((await f.request('POST', paths[0]!, local)).status).toBe(200);
  expect((await f.request('DELETE', paths[1]!, local)).status).toBe(200);
  expect(f.reached).toHaveLength(2);
});

it('denies the history skill report in every method to a remote lease of the same profile', async () => {
  // The report (application 28.84, memory and history M14b) is local/SSH only.
  // It passes before the route exists: every path outside the GET list is refused.
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const path = `/api/profiles/${f.profile.id}/history-skill`;
  for (const method of METHODS)
    expect((await f.request(method, path, remote)).status, method).toBe(403);
  expect(f.reached).toEqual([]);
  const local = f.authority.create().token;
  expect((await f.request('GET', path, local)).status).toBe(200);
  expect(f.reached).toEqual([`GET ${path}`]);
});

it('denies every archive read route in every method to a remote lease of the same profile', async () => {
  // Archive reads (application 28.78, memory and history M6) stay local/SSH too.
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const chat = '00000000-0000-4000-8000-000000000001';
  const base = `/api/profiles/${f.profile.id}/history/archive`;
  const paths = [
    base,
    `${base}?q=plan&limit=5`,
    `${base}/${chat}`,
    `${base}/${chat}?from=40`,
    `${base}/${chat}/block?offset=0&length=10`,
    `${base}/${chat}/artifacts/1`,
    // The continue preflight (application 28.85, M16b) stays local/SSH too.
    `${base}/${chat}/continue/preflight?account_id=3`,
  ];
  for (const path of paths)
    for (const method of METHODS)
      expect((await f.request(method, path, remote)).status, `${method} ${path}`).toBe(403);
  expect(f.reached).toEqual([]);
  const local = f.authority.create().token;
  for (const path of paths) expect((await f.request('GET', path, local)).status).toBe(200);
  expect(f.reached).toHaveLength(paths.length);
});

it('sends a remote lease neither history event, even for its own profile', () => {
  const f = fixture();
  const access = new ProfileAccess(f.stores);
  const running = {
    t: 'history-import' as const,
    profile_id: f.profile.id,
    import: {
      id: '0123456789abcdef',
      profile_id: f.profile.id,
      account_id: null,
      state: 'running' as const,
      phase: 'reading' as const,
      done: 1,
      total: 3,
      bytes: 10,
      error: null,
    },
  };
  expect(access.event(f.profile.id, running)).toBeNull();
  expect(access.event(f.profile.id, { t: 'history-changed', profile_id: f.profile.id })).toBeNull();
});

it('denies the search route in every method and drops the coverage event for a remote lease (M9a)', async () => {
  // Past-chat search (application 28.79) stays local/SSH like the archive it reads.
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const base = `/api/profiles/${f.profile.id}/history/search`;
  const paths = [base, `${base}?q=plan`, `${base}?q=plan&scope=chats&limit=5&client=tab`];
  for (const path of paths)
    for (const method of METHODS)
      expect((await f.request(method, path, remote)).status, `${method} ${path}`).toBe(403);
  expect(f.reached).toEqual([]);
  const local = f.authority.create().token;
  expect((await f.request('GET', paths[1]!, local)).status).toBe(200);
  const access = new ProfileAccess(f.stores);
  const coverage = { known: 1, caught_up: 1, parked: 0, building: false, stopped: null };
  expect(
    access.event(f.profile.id, { t: 'history-index', profile_id: f.profile.id, coverage }),
  ).toBeNull();
});

it('denies the link resolve and conversation page routes in every method for a remote lease (M9b)', async () => {
  // Past-chat links (application 28.80) stay local/SSH like the search they open.
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const link = encodeURIComponent(
    `puddle://chat/${f.profile.id}/claude-code/a-ref?m=00000000-0000-4000-8000-000000000001`,
  );
  const page = `/api/profiles/${f.profile.id}/history/conversations/claude-code/a-ref/transcript`;
  const paths = [
    `/api/profiles/${f.profile.id}/history/resolve`,
    `/api/profiles/${f.profile.id}/history/resolve?link=${link}`,
    page,
    `${page}?limit=5`,
  ];
  for (const path of paths)
    for (const method of METHODS)
      expect((await f.request(method, path, remote)).status, `${method} ${path}`).toBe(403);
  expect(f.reached).toEqual([]);
  const local = f.authority.create().token;
  expect((await f.request('GET', paths[1]!, local)).status).toBe(200);
  expect((await f.request('GET', paths[2]!, local)).status).toBe(200);
});

it('refuses lease and connection tokens on the agent history routes, past every profile check (M12b)', async () => {
  // The agent history routes (application 28.83) read history grant tokens
  // only. A remote lease or a local connection token is the same fixed 401,
  // and no profile access check runs for these paths.
  const f = fixture();
  const world = grantWorld(41_235);
  cleanup.push(() => void world.dispose());
  const { token } = await world.runtime(f.profile.id);
  const checked: string[] = [];
  const access = profileAccessMiddleware({
    ...f.stores,
    service: { list: (filter) => f.stores.sessions.list(filter) },
  });
  const app = new Hono();
  app.use('/api/*', bearerAuth(f.authority));
  app.use('/api/*', (c, next) => {
    checked.push(c.req.path);
    return access(c, next);
  });
  const searched: string[] = [];
  app.route(
    '/agent-history',
    agentHistoryRoutes({
      grants: world.grants,
      historySearch: {
        agentAdmit: () => ({ release: () => undefined }),
        agentSearch: (profile) => {
          searched.push(profile);
          return Promise.resolve({
            v: 1,
            conversations: [],
            coverage: { known: 0, searched: 0, building: false },
            incomplete: false,
            trimmed: false,
          });
        },
        agentContext: () => Promise.reject(new Error('not used')),
      },
    }),
  );
  const ask = (credential: string) =>
    app.request('/agent-history/search?q=ab', {
      headers: { host: '127.0.0.1:41235', authorization: `Bearer ${credential}` },
    });
  const remote = await ask(f.authority.create(f.profile.id).token);
  const local = await ask(f.authority.create().token);
  const unknown = await ask(`ph_${'0'.repeat(64)}`);
  for (const reply of [remote, local, unknown]) expect(reply.status).toBe(401);
  const bodies = await Promise.all([remote.text(), local.text(), unknown.text()]);
  expect(new Set(bodies).size).toBe(1);
  expect(searched).toEqual([]);
  // The grant's own token is accepted, and still no profile access check ran.
  expect((await ask(token)).status).toBe(200);
  expect(searched).toEqual([f.profile.id]);
  expect(checked).toEqual([]);
});

it('denies the continue operation and the continued read in every method to a remote lease (M16d)', async () => {
  // The continue operation (application 28.86) is local/SSH only. It passes
  // before the routes exist: every path outside the GET list is refused.
  const f = fixture();
  const reachedRead: string[] = [];
  const repo = f.stores.repos.create({
    path: '/nowhere/chat',
    default_base_branch: '',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  // A chat project of the lease's own profile, so the denial is not a foreign project's.
  const chat = f.stores.projects.create(
    { profile_id: f.profile.id, repo_id: repo.id, name: 'chat' },
    'chat',
  );
  const app = new Hono();
  app.onError((error, c) =>
    c.json({ error: 'denied' }, error instanceof ApiError ? (error.status as 403) : 500),
  );
  app.use('/api/*', bearerAuth(f.authority));
  app.use(
    '/api/*',
    profileAccessMiddleware({ ...f.stores, service: { list: (q) => f.stores.sessions.list(q) } }),
  );
  app.all('/api/profiles/:id/history/*', (c) => {
    reachedRead.push(`${c.req.method} ${c.req.path}`);
    return c.json({});
  });
  app.get('/api/projects/:id/continued', (c) => {
    reachedRead.push(`${c.req.method} ${c.req.path}`);
    return c.json({ continued: null });
  });
  const request = (method: string, path: string, token: string) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}` } });
  const remote = f.authority.create(f.profile.id).token;
  const chatUuid = '00000000-0000-4000-8000-000000000001';
  const paths = [
    `/api/profiles/${f.profile.id}/history/archive/${chatUuid}/continue`,
    `/api/profiles/${f.profile.id}/history/continues`,
    `/api/profiles/${f.profile.id}/history/continues/0123456789abcdef`,
    `/api/projects/${chat.id}/continued`,
  ];
  for (const path of paths)
    for (const method of METHODS)
      expect((await request(method, path, remote)).status, `${method} ${path}`).toBe(403);
  expect(reachedRead).toEqual([]);
  const local = f.authority.create().token;
  expect((await request('POST', paths[0]!, local)).status).toBe(200);
  expect((await request('GET', paths[1]!, local)).status).toBe(200);
  expect((await request('DELETE', paths[2]!, local)).status).toBe(200);
  expect((await request('GET', paths[3]!, local)).status).toBe(200);
  expect(reachedRead).toHaveLength(4);
});

it('sends a remote lease no continue event, even for its own profile (M16d)', () => {
  const f = fixture();
  const access = new ProfileAccess(f.stores);
  expect(
    access.event(f.profile.id, {
      t: 'history-continue',
      profile_id: f.profile.id,
      id: '0123456789abcdef',
      state: 'running',
      step: 'building',
      progress: { bytes_read: 1, bytes_total: 2, parts: 0 },
    }),
  ).toBeNull();
});
