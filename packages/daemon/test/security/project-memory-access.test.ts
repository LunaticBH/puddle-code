import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { projectMemoryRoutes } from '../../src/http/routes/projects-memory.js';
import type { ProjectMemory } from '../../src/project-memory/service.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { bearerAuth } from '../../src/security/middleware.js';
import { profileAccessMiddleware } from '../../src/security/profile-access.js';

/**
 * Project memory (application 28.87, memory and history M18a) is local and
 * SSH only. Profile access refuses its three routes to a remote lease, with
 * no change to `profile-access.ts`: these are guard tests, and the remote
 * cases passed before the routes existed. A local lease reaches each handler.
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

const PLACE = 'abcdefghijklmnopqrstuv';
const SHA = '0'.repeat(64);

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
    path: '/tmp/memory-access-one',
    default_base_branch: '',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = stores.projects.create({ name: 'p', profile_id: profile.id, repo_id: repo.id });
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
  const memory = {
    list: async () => {
      reached.push('list');
      return { project_id: project.id, shared_config: false, agents: [] };
    },
    read: async () => {
      reached.push('read');
      return {};
    },
    write: async () => {
      reached.push('write');
      return {};
    },
  } as unknown as ProjectMemory;
  app.route('/api/projects', projectMemoryRoutes(memory));
  const request = (method: string, path: string, token: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { profile, project, authority, request, reached };
}

it('refuses every project memory route to a remote lease of the project profile', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const base = `/api/projects/${f.project.id}/memory`;
  expect((await f.request('GET', base, remote)).status).toBe(403);
  expect((await f.request('GET', `${base}/${PLACE}/MEMORY.md`, remote)).status).toBe(403);
  const body = { text: 'x', expected_sha256: SHA };
  expect((await f.request('PUT', `${base}/${PLACE}/MEMORY.md`, remote, body)).status).toBe(403);
  expect(f.reached).toEqual([]);
});

it('lets a local lease reach each handler', async () => {
  const f = fixture();
  const local = f.authority.create().token;
  const base = `/api/projects/${f.project.id}/memory`;
  expect((await f.request('GET', base, local)).status).toBe(200);
  expect((await f.request('GET', `${base}/${PLACE}/MEMORY.md`, local)).status).toBe(200);
  const body = { text: 'x', expected_sha256: SHA };
  expect((await f.request('PUT', `${base}/${PLACE}/MEMORY.md`, local, body)).status).toBe(200);
  expect(f.reached).toEqual(['list', 'read', 'write']);
});
