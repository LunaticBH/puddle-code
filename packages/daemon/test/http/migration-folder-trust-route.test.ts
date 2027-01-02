import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrationPreflightSchema } from '@puddle/shared';
import type { AgentAdapter, FolderTrustHooks } from '../../src/agents/adapter.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * `GET /api/sessions/:id/migrate/preflight?account_id=<target>` (fork 80, SPEC
 * §5, "Folder trust"): the reply says whether the agent on that account will
 * ask whether to trust the session's folder. Only a named target of the same
 * profile and agent gets the field, so a client that names none, every older
 * one, parses the reply as before. No agent is started: the session row is
 * written directly and the adapter's hooks are fakes.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(options: { hooks?: boolean } = {}) {
  const read = vi.fn<FolderTrustHooks['read']>(() => 'not_accepted');
  const carry = vi.fn<FolderTrustHooks['carry']>(() => 'carried');
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    ...(options.hooks === false ? {} : { folderTrust: { read, carry } }),
  };
  const f = fixture({ adapter });
  fixtures.push(f);
  const account = (profile: string, label: string) => {
    const dir = f.paths.accountConfigDir(profile, 'fake', label);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return f.stores.accounts.create({
      profile_id: profile,
      agent_type: 'fake',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
  };
  const source = f.stores.accounts.get(f.ids.account);
  const target = account(f.ids.profile, 'work');
  const elsewhere = account(
    f.stores.profiles.create({ name: 'other', branch_prefix: 'other/' }).id,
    'away',
  );
  const session = (accountId: number, status: 'exited' | 'running' = 'exited') => {
    const row = f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: accountId,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      branch_owned: false,
      kind: 'agent',
      agent_type: 'fake',
      agent_mode: 'interactive',
      title: null,
      skip_permissions: false,
    });
    f.stores.sessions.setStatus(row.id, status);
    return row;
  };
  read.mockImplementation((acct) =>
    acct.config_dir === source.config_dir ? 'accepted' : 'not_accepted',
  );
  const app = new Hono();
  // What the authority middleware sets for a valid local lease.
  app.use('*', async (c, next) => {
    c.set('authorityValid' as never, (() => true) as never);
    await next();
  });
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.route(
    '/api/sessions',
    sessionRoutes({
      service: f.service,
      scanner: f.scanner,
      transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
    }),
  );
  const preflight = async (id: string, query = '') => {
    const response = await app.request(`/api/sessions/${id}/migrate/preflight${query}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { f, read, carry, source, target, elsewhere, session, preflight };
}

describe('the migration preflight folder trust outlook', () => {
  it('sends no field to a request that names no target', async () => {
    const s = setup();
    const { status, body } = await s.preflight(s.session(s.source.id).id);
    expect(status).toBe(200);
    expect(body).not.toHaveProperty('folder_trust');
    expect(s.read).not.toHaveBeenCalled();
  });

  it('says the answer is carried for an idle target, and writes nothing', async () => {
    const s = setup();
    const { status, body } = await s.preflight(
      s.session(s.source.id).id,
      `?account_id=${s.target.id}`,
    );
    expect(status).toBe(200);
    expect(migrationPreflightSchema.parse(body).folder_trust).toBe('carried');
    expect(s.read).toHaveBeenCalledWith(expect.objectContaining({ id: s.target.id }), s.f.repoPath);
    expect(s.carry).not.toHaveBeenCalled();
  });

  it('says trusted when the target already accepted the folder', async () => {
    const s = setup();
    s.read.mockReturnValue('accepted');
    const { body } = await s.preflight(s.session(s.source.id).id, `?account_id=${s.target.id}`);
    expect(body.folder_trust).toBe('trusted');
  });

  it('says the agent asks when the source never accepted it', async () => {
    const s = setup();
    s.read.mockReturnValue('not_accepted');
    const { body } = await s.preflight(s.session(s.source.id).id, `?account_id=${s.target.id}`);
    expect(body.folder_trust).toBe('asks');
  });

  it('says the agent asks while another session runs on the target', async () => {
    const s = setup();
    s.session(s.target.id, 'running');
    const { body } = await s.preflight(s.session(s.source.id).id, `?account_id=${s.target.id}`);
    expect(body.folder_trust).toBe('asks');
  });

  it('sends no field for the same account, another profile, an unknown account or an agent without the question', async () => {
    const s = setup();
    const id = s.session(s.source.id).id;
    for (const account of [s.source.id, s.elsewhere.id, 999_999]) {
      const { status, body } = await s.preflight(id, `?account_id=${account}`);
      expect(status).toBe(200);
      expect(body).not.toHaveProperty('folder_trust');
    }
    const plain = setup({ hooks: false });
    const { body } = await plain.preflight(
      plain.session(plain.source.id).id,
      `?account_id=${plain.target.id}`,
    );
    expect(body).not.toHaveProperty('folder_trust');
  });

  it('refuses a target that is not a positive whole number', async () => {
    const s = setup();
    const id = s.session(s.source.id).id;
    for (const query of ['?account_id=x', '?account_id=0', '?account_id=-1']) {
      const { status, body } = await s.preflight(id, query);
      expect(status).toBe(400);
      expect(body).toMatchObject({ error: { code: 'invalid_query' } });
    }
  });
});
