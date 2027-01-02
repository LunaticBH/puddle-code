import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { afterEach, expect, it, vi } from 'vitest';
import type { Session, SessionPrompt } from '@puddle/shared';
import { secret } from '@puddle/shared/node';
import { openDatabase } from '../../src/db/db.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { bearerAuth } from '../../src/security/middleware.js';
import { ProfileAccess, profileAccessMiddleware } from '../../src/security/profile-access.js';
import { WsGateway, type WsGatewayDeps } from '../../src/ws/gateway.js';
import { ApiError } from '../../src/http/errors.js';

/**
 * Pending prompts (fork protocol 60, roadmap chat-mode C23) stay local/SSH until
 * the reviewed remote package C33: a remote profile lease receives neither the
 * session field nor the `agent-prompt` message, not even for its own sessions.
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

const prompt: SessionPrompt = {
  id: randomUUID(),
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission',
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  input_bytes: 30,
  preview: { tool: 'Bash', command: 'npm run deploy-secret-step' },
};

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
  const members = ['one', 'two'].map((name) => {
    const profile = stores.profiles.create({ name, branch_prefix: '' });
    const repo = stores.repos.create({
      path: `/tmp/prompt-${name}`,
      default_base_branch: 'main',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const project = stores.projects.create({ name, profile_id: profile.id, repo_id: repo.id });
    const account = stores.accounts.create({
      profile_id: profile.id,
      agent_type: 'fake',
      label: 'main',
      config_dir: `/tmp/prompt-config-${name}`,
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
      title: name,
      skip_permissions: false,
    });
    return { profile, project, session };
  });
  const [one, two] = members as [(typeof members)[0], (typeof members)[0]];
  const withPrompt = (row: Session): Session => ({ ...row, pending_prompt: prompt });
  const authority = new LeaseRegistry();
  cleanup.push(() => authority.dispose());
  const access = new ProfileAccess(stores);
  const app = new Hono();
  app.onError((error, c) =>
    c.json({ error: 'denied' }, error instanceof ApiError ? (error.status as 403) : 500),
  );
  app.use('/api/*', bearerAuth(authority));
  app.use(
    '/api/*',
    profileAccessMiddleware({
      ...stores,
      service: { list: (filter) => stores.sessions.list(filter).map(withPrompt) },
    }),
  );
  // Every downstream session reply carries an open prompt, as the service would.
  app.get('/api/sessions', (c) => c.json(stores.sessions.list().map(withPrompt)));
  app.get('/api/sessions/:id', (c) => c.json(withPrompt(stores.sessions.get(c.req.param('id')))));
  app.patch('/api/sessions/:id', (c) => c.json(withPrompt(stores.sessions.get(c.req.param('id')))));
  app.post('/api/sessions/:id/:operation', (c) =>
    c.json(withPrompt(stores.sessions.get(c.req.param('id')))),
  );
  app.get('/api/projects/:id', (c) =>
    c.json({
      project: stores.projects.get(c.req.param('id')),
      sessions: stores.sessions.list({ project_id: c.req.param('id') }).map(withPrompt),
    }),
  );
  const req = (path: string, token: string, method = 'GET') =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  return { ...stores, one, two, access, authority, req };
}

it('drops agent-prompt for remote leases, for their own and other profiles’ sessions', () => {
  const f = fixture();
  for (const session of [f.one.session.id, f.two.session.id])
    for (const pending_prompt of [prompt, null, undefined]) {
      const message = {
        t: 'agent-prompt' as const,
        session,
        ...(pending_prompt !== undefined ? { pending_prompt } : {}),
      };
      expect(f.access.event(f.one.profile.id, message)).toBeNull();
    }
  // Its neighbour with a session keeps its profile scope.
  const status = {
    t: 'status' as const,
    session: f.one.session.id,
    status: 'waiting_input' as const,
    last_activity_at: null,
  };
  expect(f.access.event(f.one.profile.id, status)).toEqual(status);
});

it('strips pending_prompt from every session row a remote lease reads', async () => {
  const f = fixture();
  const remote = f.authority.create(f.one.profile.id).token;
  const own = f.one.session.id;
  const rows = async (path: string, method = 'GET') => {
    const response = await f.req(path, remote, method);
    expect(response.status, path).toBe(200);
    const body = (await response.json()) as Session | Session[] | { sessions: Session[] };
    return Array.isArray(body) ? body : 'sessions' in body ? body.sessions : [body];
  };
  for (const [path, method] of [
    ['/api/sessions', 'GET'],
    [`/api/sessions?project=${f.one.project.id}`, 'GET'],
    [`/api/sessions/${own}`, 'GET'],
    [`/api/sessions/${own}`, 'PATCH'],
    [`/api/sessions/${own}/resume`, 'POST'],
    [`/api/sessions/${own}/kill`, 'POST'],
    [`/api/sessions/${own}/archive`, 'POST'],
    [`/api/sessions/${own}/unarchive`, 'POST'],
    [`/api/projects/${f.one.project.id}`, 'GET'],
  ] as const) {
    const listed = await rows(path, method);
    expect(listed.map((row) => row.id)).toEqual([own]);
    for (const row of listed) expect(row, `${method} ${path}`).not.toHaveProperty('pending_prompt');
  }
  // Another profile's session stays refused, and local leases keep the field.
  expect((await f.req(`/api/sessions/${f.two.session.id}`, remote)).status).toBe(403);
  const local = f.authority.create().token;
  const response = await f.req(`/api/sessions/${f.two.session.id}`, local);
  expect(((await response.json()) as Session).pending_prompt).toEqual(prompt);
  const list = (await (await f.req('/api/sessions', local)).json()) as Session[];
  expect(list.map((row) => row.pending_prompt)).toEqual([prompt, prompt]);
});

it('sends agent-prompt to local status subscribers only, never to a remote lease', () => {
  const f = fixture();
  const service = Object.assign(new EventEmitter(), {
    get: (id: string) => f.sessions.get(id),
    assertLegacyRuntime: vi.fn(),
  });
  const gateway = new WsGateway({
    authority: f.authority,
    profileAccess: f.access,
    ptys: Object.assign(new EventEmitter(), { write: vi.fn() }),
    service,
    theme: { set: vi.fn() },
    transcripts: { acquire: vi.fn(() => () => undefined), wake: vi.fn() },
  } as unknown as WsGatewayDeps);
  const subscriber = (token: string) => {
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token, resource: secret() });
    receive({ t: 'subscribe-status' });
    send.mockClear();
    cleanup.push(() => connection.onClose({}, ws));
    return send;
  };
  const remote = subscriber(f.authority.create(f.one.profile.id).token);
  const local = subscriber(f.authority.create().token);
  const session = f.one.session.id;
  service.emit('agent-prompt', { session, pending_prompt: prompt });
  service.emit('agent-prompt', { session, pending_prompt: null });
  service.emit('agent-prompt', { session });
  expect(remote).not.toHaveBeenCalled();
  expect(local.mock.calls.map(([data]) => JSON.parse(data as string))).toEqual([
    { t: 'agent-prompt', session, pending_prompt: prompt },
    { t: 'agent-prompt', session, pending_prompt: null },
    { t: 'agent-prompt', session },
  ]);
});
