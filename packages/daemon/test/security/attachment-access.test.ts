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
 * Attachments (fork protocol 62, roadmap chat-mode C26) stay local/SSH until the
 * reviewed remote package C33. The connector refuses a paste body naming a
 * destination, and the daemon's profile access refuses it again for a remote
 * lease, even for its own session, while the plain image paste still passes.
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
    path: '/tmp/attachments-one',
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = stores.projects.create({ name: 'one', profile_id: profile.id, repo_id: repo.id });
  const account = stores.accounts.create({
    profile_id: profile.id,
    agent_type: 'fake',
    label: 'main',
    config_dir: '/tmp/attachments-config-one',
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
  app.post('/api/worktrees/:sid/:operation', async (c) => {
    reached.push(`${c.req.param('operation')} ${JSON.stringify(await c.req.json())}`);
    return c.json({ path: '.puddle/pastes/x.png' }, 201);
  });
  const post = (path: string, token: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { profile, session, authority, post, reached };
}

it('refuses a remote paste that names a destination and keeps the plain paste', async () => {
  const f = fixture();
  const remote = f.authority.create(f.profile.id).token;
  const image = { mime: 'image/png', data: 'aGVsbG8=' };
  const paste = `/api/worktrees/${f.session.id}/paste`;
  expect((await f.post(paste, remote, image)).status).toBe(201);
  for (const destination of ['uploads', 'pastes'])
    expect((await f.post(paste, remote, { ...image, destination })).status, destination).toBe(403);
  for (const path of [
    `/api/worktrees/${f.session.id}/upload?destination=uploads`,
    `/api/worktrees/${f.session.id}/upload`,
  ])
    expect((await f.post(path, remote, image)).status, path).toBe(403);
  expect(f.reached).toEqual([`paste ${JSON.stringify(image)}`]);
  // A local lease keeps the destination.
  const local = f.authority.create().token;
  const body = { ...image, destination: 'uploads' };
  expect((await f.post(paste, local, body)).status).toBe(201);
  expect(f.reached.at(-1)).toBe(`paste ${JSON.stringify(body)}`);
});
