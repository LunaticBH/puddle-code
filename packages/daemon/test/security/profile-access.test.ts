import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  const members = ['one', 'two'].map((name) => {
    const profile = stores.profiles.create({ name, branch_prefix: '' });
    const repo = stores.repos.create({
      path: `/tmp/profile-${name}`,
      default_base_branch: 'main',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const project = stores.projects.create({ name, profile_id: profile.id, repo_id: repo.id });
    const account = stores.accounts.create({
      profile_id: profile.id,
      agent_type: 'fake',
      label: 'main',
      config_dir: `/tmp/config-${name}`,
      skip_permissions_default: false,
    });
    const session = stores.sessions.create({
      id: randomUUID(),
      project_id: project.id,
      account_id: null,
      worktree_path: repo.path,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'terminal',
      agent_type: null,
      title: name,
      skip_permissions: false,
    });
    return { profile, project, repo, session, account };
  });
  const [one, two] = members;
  const authority = new LeaseRegistry();
  cleanup.push(() => authority.dispose());
  const access = new ProfileAccess(stores);
  const scoped = authority.create(one!.profile.id);
  const app = new Hono();
  app.onError((error, c) =>
    c.json({ error: 'denied' }, error instanceof ApiError ? (error.status as 403) : 500),
  );
  app.use('/api/*', bearerAuth(authority));
  app.use(
    '/api/*',
    profileAccessMiddleware({
      ...stores,
      service: { list: (filter) => stores.sessions.list(filter) },
    }),
  );
  const dispatch = vi.fn();
  app.all('*', (c) => {
    dispatch(c.req.path);
    return c.json({ ok: true });
  });
  const req = (path: string, method = 'GET', body?: object, token = scoped.token) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return { ...stores, one: one!, two: two!, access, authority, req, dispatch };
}

describe('profile-bound host authority', () => {
  it('admits only the catalogue read within the lease profile', async () => {
    const f = fixture();
    expect((await f.req('/api/projects/catalogue')).status).toBe(200);
    expect((await f.req(`/api/projects/catalogue?profile=${f.two.profile.id}`)).status).toBe(403);
    expect((await f.req('/api/projects/catalogue', 'POST')).status).toBe(403);
    expect((await f.req('/api/projects/catalogue/private')).status).toBe(403);
  });
  it('allows public release notes but no mutation or neighbouring path', async () => {
    const f = fixture();
    expect((await f.req('/api/release-notes')).status).toBe(200);
    expect((await f.req('/api/release-notes', 'POST')).status).toBe(403);
    expect((await f.req('/api/release-notes/private')).status).toBe(403);
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });
  it('keeps GET and POST host updates outside direct daemon profile HTTP authority', async () => {
    const f = fixture();
    // Maintenance claims belong only to a private control socket. Admission still
    // creates this identical profile lease; no maintenance bit can attach to its
    // HTTP token, even while that separate socket has a valid host grant.
    expect((await f.req('/api/host/updates')).status).toBe(403);
    expect((await f.req('/api/host/updates', 'POST', { action: 'status' })).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('excludes runtime inspection and restart until the remote surface is explicitly extended', async () => {
    const f = fixture();
    expect((await f.req(`/api/sessions/${f.one.session.id}/runtime`)).status).toBe(403);
    expect(
      (
        await f.req(`/api/sessions/${f.one.session.id}/runtime/restart`, 'POST', {
          fingerprint: 'a'.repeat(64),
        })
      ).status,
    ).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies the session transcript to remote profile leases, even for an owned session', async () => {
    const f = fixture();
    // Chat reads stay local/SSH until the reviewed remote package (roadmap chat-mode C33).
    // A subagent's own conversation (fork 59) is denied the same way.
    for (const query of [
      '',
      '?limit=5',
      '?before=eyJ2IjoxfQ',
      '?agent=ab12',
      '?agent=ab12&limit=5',
    ])
      expect((await f.req(`/api/sessions/${f.one.session.id}/transcript${query}`)).status).toBe(
        403,
      );
    expect((await f.req(`/api/sessions/${f.two.session.id}/transcript`)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies prompt answers to remote profile leases, even for an owned session', async () => {
    const f = fixture();
    // Answering types into the agent's terminal (fork 61, roadmap chat-mode C24).
    // It stays local/SSH until the reviewed remote package (C33).
    const body = { prompt_id: randomUUID(), choice: 'approve' };
    for (const session of [f.one.session.id, f.two.session.id]) {
      expect((await f.req(`/api/sessions/${session}/prompt/answer`, 'POST', body)).status).toBe(
        403,
      );
      expect((await f.req(`/api/sessions/${session}/prompt/answer`)).status).toBe(403);
    }
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies the continue capacity read (fork 81) to remote profile leases, even for an owned session', async () => {
    const f = fixture();
    for (const session of [f.one.session.id, f.two.session.id])
      expect(
        (await f.req(`/api/sessions/${session}/continue-capacity?limit_model=Fable`)).status,
      ).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it('denies host-wide storage diagnostics to remote profile leases', async () => {
    const f = fixture();
    expect((await f.req('/api/storage')).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('has no shut down route for remote profile leases to reach', async () => {
    const f = fixture();
    // Shut down (fork 67) runs over private host control only, never an /api route.
    for (const method of ['GET', 'POST'] as const)
      expect((await f.req('/api/host/shutdown', method)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies notebook kernel operations to remote profile leases', async () => {
    const f = fixture();
    for (const [path, method] of [
      ['kernels', 'GET'],
      ['environments', 'POST'],
      ['status', 'POST'],
      ['kernel', 'POST'],
      ['execute', 'POST'],
      ['execution', 'POST'],
      ['input', 'POST'],
      ['intelligence', 'POST'],
      ['widgets', 'POST'],
      ['widgets/comm', 'POST'],
    ])
      expect((await f.req(`/api/notebooks/${path}`, method)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies compilation defaults to remote profile leases', async () => {
    const f = fixture();
    for (const method of ['POST', 'PUT'])
      expect((await f.req('/api/compilation/defaults', method)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies puddlang execution and inspection to remote profile leases', async () => {
    const f = fixture();
    for (const [path, method] of [
      [`/api/puddlang/${f.one.profile.id}/context`, 'GET'],
      [`/api/puddlang/${f.one.profile.id}/runs`, 'POST'],
      [`/api/puddlang/${f.one.profile.id}/runs/${randomUUID()}`, 'GET'],
    ])
      expect((await f.req(path!, method)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies huddle authoring, execution and inspection to remote profile leases', async () => {
    const f = fixture();
    const prefix = `/api/huddle/${f.one.profile.id}`;
    for (const [path, method] of [
      [`${prefix}/availability`, 'GET'],
      [`${prefix}/definitions`, 'GET'],
      [`${prefix}/definitions/${'a'.repeat(32)}`, 'GET'],
      [`${prefix}/definitions`, 'POST'],
      [`${prefix}/open`, 'POST'],
      [`${prefix}/sessions/${f.one.session.id}/runtime`, 'GET'],
      ...['start', 'apply', 'rearm', 'run', 'interrupt', 'stop', 'history'].map((action) => [
        `${prefix}/sessions/${f.one.session.id}/${action}`,
        'POST',
      ]),
    ])
      expect((await f.req(path!, method)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('denies the lean worktree list (fork 73) to remote profile leases, even for an owned repo', async () => {
    const f = fixture();
    expect((await f.req(`/api/repos/${f.one.repo.id}/worktrees?view=list`)).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('scopes discovery even when the browser omits filters, and leaves local leases unrestricted', async () => {
    const f = fixture();
    for (const [path, id] of [
      ['profiles', f.one.profile.id],
      ['projects', f.one.project.id],
      ['accounts', f.one.account.id],
      ['repos', f.one.repo.id],
      ['sessions', f.one.session.id],
    ]) {
      const response = await f.req(`/api/${path}`);
      expect(response.status).toBe(200);
      expect((await response.json()).map((row: { id: unknown }) => row.id)).toEqual([id]);
    }
    expect((await f.req(`/api/sessions?profile=${f.two.profile.id}`)).status).toBe(403);
    expect((await f.req(`/api/sessions?project=${f.two.project.id}`)).status).toBe(403);
    expect((await f.req(`/api/profiles/${f.two.profile.id}/settings`)).status).toBe(403);
    const local = f.authority.create();
    expect(
      (await f.req(`/api/sessions/${f.two.session.id}`, 'GET', undefined, local.token)).status,
    ).toBe(200);
  });

  it('rejects cross-profile reads, writes and neighbouring operations before dispatch', async () => {
    const f = fixture();
    for (const method of ['GET', 'PATCH'])
      expect((await f.req(`/api/sessions/${f.two.session.id}`, method)).status).toBe(403);
    for (const operation of ['kill', 'resume', 'archive', 'unarchive'])
      expect((await f.req(`/api/sessions/${f.two.session.id}/${operation}`, 'POST')).status).toBe(
        403,
      );
    for (const operation of ['file', 'preview-asset', 'git-status', 'diff'])
      expect((await f.req(`/api/worktrees/${f.two.session.id}/${operation}`)).status).toBe(403);
    expect((await f.req(`/api/projects/${f.two.project.id}`)).status).toBe(403);
    expect((await f.req(`/api/repos/${f.two.repo.id}/branches`)).status).toBe(403);
    expect((await f.req('/api/config', 'PATCH', {})).status).toBe(403);
    expect(
      (await f.req('/api/sessions', 'POST', { project_id: f.two.project.id, kind: 'terminal' }))
        .status,
    ).toBe(403);
    expect(
      (
        await f.req('/api/sessions', 'POST', {
          project_id: f.one.project.id,
          account_id: f.two.account.id,
        })
      ).status,
    ).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
    expect((await f.req(`/api/sessions/${f.one.session.id}/resume`, 'POST')).status).toBe(200);
    expect(
      (await f.req('/api/sessions', 'POST', { project_id: f.one.project.id, kind: 'terminal' }))
        .status,
    ).toBe(200);
  });

  it('never delivers another profile’s transcript hints (fork 57)', () => {
    // Remote leases cannot subscribe until C33, but the hints carry `session`,
    // so the existing scope already holds them to the owning profile.
    const f = fixture();
    const own = f.one.session.id;
    const foreign = f.two.session.id;
    for (const session of [own, foreign]) {
      const changed = { t: 'transcript-changed' as const, session };
      const reset = { t: 'transcript-reset' as const, session, reason: 'replaced' as const };
      const subscribed = { t: 'transcript-subscribed' as const, session };
      const refused = { t: 'transcript-unavailable' as const, session, reason: 'refused' as const };
      for (const message of [changed, reset, subscribed, refused])
        expect(f.access.event(f.one.profile.id, message)).toEqual(session === own ? message : null);
    }
  });

  it('filters status, notices, account updates, catalogue events and placement switches', () => {
    const f = fixture();
    const own = f.one.session.id;
    const foreign = f.two.session.id;
    for (const session of [own, foreign]) {
      const event = {
        t: 'notice' as const,
        session,
        title: 'private name',
        level: 'error' as const,
      };
      expect(f.access.event(f.one.profile.id, event)).toEqual(session === own ? event : null);
    }
    expect(
      f.access.event(f.one.profile.id, {
        t: 'sessions-changed',
        project_ids: [f.one.project.id, f.two.project.id],
      }),
    ).toEqual({ t: 'sessions-changed', project_ids: [f.one.project.id] });
    expect(
      f.access.event(f.one.profile.id, {
        t: 'account',
        profile_id: f.two.profile.id,
        account_id: f.two.account.id,
        logged_in: true,
      }),
    ).toBeNull();
    expect(
      f.access.event(f.one.profile.id, {
        t: 'session-switched',
        source_session: own,
        target_session: foreign,
        target_project: f.two.project.id,
        cause: 'resume',
        outcome: 'rebound',
      }),
    ).toBeNull();
  });

  it('rejects foreign terminal input without requiring an attach, and filters real gateway events', async () => {
    const f = fixture();
    const ptys = Object.assign(new EventEmitter(), {
      write: vi.fn(),
      resize: vi.fn(),
      snapshot: vi.fn(async () => 'screen'),
      kill: vi.fn(),
    });
    const service = Object.assign(new EventEmitter(), {
      get: (id: string) => f.sessions.get(id),
      assertLegacyRuntime: vi.fn(),
      spawnShell: vi.fn(async () => 'shell-1'),
    });
    const transcripts = { acquire: vi.fn(() => () => undefined), wake: vi.fn() };
    // Minimal PTY/service doubles: this test exercises the real gateway and scope checks.
    const gateway = new WsGateway({
      authority: f.authority,
      profileAccess: f.access,
      ptys,
      service,
      theme: { set: vi.fn() },
      transcripts,
    } as unknown as WsGatewayDeps);
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: f.authority.create(f.one.profile.id).token, resource: secret() });
    receive({ t: 'subscribe-status' });
    for (const session of [f.two.session.id, 'home', `login-${f.two.account.id}`]) {
      receive({ t: 'stdin', session, term: 'agent', data: 'secret' });
      receive({ t: 'attach', session, term: 'agent', cols: 80, rows: 24 });
      receive({ t: 'spawn-shell', session });
    }
    expect(ptys.write).not.toHaveBeenCalled();
    expect(ptys.snapshot).not.toHaveBeenCalled();
    expect(service.spawnShell).not.toHaveBeenCalled();
    // Live transcripts (fork 57) stay local/SSH until C33: not even an owned session.
    for (const session of [f.one.session.id, f.two.session.id, 'home'])
      receive({ t: 'subscribe-transcript', session });
    expect(transcripts.acquire).not.toHaveBeenCalled();
    send.mockClear();
    service.emit('status', {
      session: f.two.session.id,
      status: 'running',
      last_activity_at: null,
    });
    expect(send).not.toHaveBeenCalled();
    receive({ t: 'stdin', session: f.one.session.id, term: 'agent', data: 'own' });
    expect(ptys.write).toHaveBeenCalledWith(f.one.session.id, 'agent', 'own');
    service.emit('status', {
      session: f.one.session.id,
      status: 'running',
      last_activity_at: null,
    });
    expect(send).toHaveBeenCalledOnce();
    send.mockClear();
    const localSend = vi.fn();
    const localWs = { readyState: 1, send: localSend, close: vi.fn() } as unknown as WSContext;
    const local = gateway.connection();
    local.onMessage(
      {
        data: JSON.stringify({ t: 'auth', token: f.authority.create().token, resource: secret() }),
      },
      localWs,
    );
    local.onMessage({ data: JSON.stringify({ t: 'subscribe-status' }) }, localWs);
    localSend.mockClear();
    gateway.hostUpdatesChanged();
    expect(localSend).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ t: 'host-updates-changed' }),
    );
    expect(send).not.toHaveBeenCalled();
    // Shut down's notices (fork 67) are host-wide too: local/SSH only, never a profile lease.
    localSend.mockClear();
    const attempt_id = randomUUID();
    gateway.hostStopping(attempt_id);
    gateway.hostStoppingCancelled(attempt_id);
    expect(localSend.mock.calls).toEqual([
      [JSON.stringify({ t: 'host-stopping', attempt_id })],
      [JSON.stringify({ t: 'host-stopping-cancelled', attempt_id })],
    ]);
    expect(send).not.toHaveBeenCalled();
    for (const t of ['host-stopping', 'host-stopping-cancelled'] as const)
      expect(f.access.event(f.one.profile.id, { t, attempt_id })).toBeNull();
    local.onClose({}, localWs);
    connection.onClose({}, ws);
  });
});

it('keeps connector-only notification operations outside daemon profile authority', async () => {
  const f = fixture();
  expect((await f.req('/api/notifications/push', 'POST', { subscription: null })).status).toBe(403);
  expect((await f.req('/api/notifications/test', 'POST')).status).toBe(403);
  expect(f.dispatch).not.toHaveBeenCalled();
});
