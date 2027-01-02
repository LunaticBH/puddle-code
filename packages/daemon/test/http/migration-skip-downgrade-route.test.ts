import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrationPreflightSchema } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * `GET /api/sessions/:id/migrate/preflight?account_id=<target>&permissions=1`
 * (fork 86, K25 review): the reply says whether the switch would be refused
 * because it turns the session's skip-permissions off for an agent that cannot
 * put the prompts back, the check migrate makes before it stops anything. Only
 * a request that asks gets the field, since the reply schema is strict and a
 * fork 80 browser names a target without asking. No agent is started: the
 * session rows are written directly and the adapter's hook is a fake.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

const REASON = 'This agent keeps running the conversation with the permissions it saved.';

function setup(options: { hook?: boolean } = {}) {
  const refusal = vi.fn<NonNullable<AgentAdapter['promptsRestoreRefusal']>>(async () => REASON);
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    ...(options.hook === false ? {} : { promptsRestoreRefusal: refusal }),
  };
  const f = fixture({ adapter });
  fixtures.push(f);
  f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
  const account = (profile: string, label: string, optedIn: boolean) => {
    const dir = f.paths.accountConfigDir(profile, 'fake', label);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return f.stores.accounts.create({
      profile_id: profile,
      agent_type: 'fake',
      label,
      config_dir: dir,
      skip_permissions_default: optedIn,
    });
  };
  const source = f.stores.accounts.get(f.ids.account);
  const asks = account(f.ids.profile, 'asks', false);
  const skips = account(f.ids.profile, 'skips', true);
  const elsewhere = account(
    f.stores.profiles.create({ name: 'other', branch_prefix: 'other/' }).id,
    'away',
    false,
  );
  const session = (skip = true) =>
    f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: source.id,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      branch_owned: false,
      kind: 'agent',
      agent_type: 'fake',
      agent_mode: 'interactive',
      title: null,
      skip_permissions: skip,
    }).id;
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
  return { f, refusal, source, asks, skips, elsewhere, session, preflight };
}

describe('the migration preflight’s refused downgrade', () => {
  it('says a switch to an account that does not skip prompts is refused, asking the target', async () => {
    const s = setup();
    const { status, body } = await s.preflight(
      s.session(),
      `?account_id=${s.asks.id}&permissions=1`,
    );
    expect(status).toBe(200);
    expect(migrationPreflightSchema.parse(body).skip_downgrade_refused).toBe(true);
    expect(s.refusal).toHaveBeenCalledOnce();
    expect(s.refusal).toHaveBeenCalledWith(expect.objectContaining({ id: s.asks.id }));
  });

  it('sends nothing to a request that does not ask, as a fork 80 browser does', async () => {
    const s = setup();
    const id = s.session();
    for (const query of [`?account_id=${s.asks.id}`, '?permissions=1', '']) {
      const { status, body } = await s.preflight(id, query);
      expect(status).toBe(200);
      expect(body).not.toHaveProperty('skip_downgrade_refused');
      // A fork 80 browser's strict schema still reads the reply.
      expect(() => migrationPreflightSchema.parse(body)).not.toThrow();
    }
    expect(s.refusal).not.toHaveBeenCalled();
  });

  it('says a closed profile gate is refused too, even for an account that opted in', async () => {
    const s = setup();
    s.f.stores.profiles.patchSettings(s.f.ids.profile, { allowSkipPermissions: false });
    const { body } = await s.preflight(s.session(), `?account_id=${s.skips.id}&permissions=1`);
    expect(body.skip_downgrade_refused).toBe(true);
  });

  it('is false, without asking the adapter, when nothing turns skip-permissions off', async () => {
    const s = setup();
    // The target keeps skipping.
    const kept = await s.preflight(s.session(), `?account_id=${s.skips.id}&permissions=1`);
    expect(kept.body.skip_downgrade_refused).toBe(false);
    // The session runs with prompts already.
    const prompts = await s.preflight(s.session(false), `?account_id=${s.asks.id}&permissions=1`);
    expect(prompts.body.skip_downgrade_refused).toBe(false);
    expect(s.refusal).not.toHaveBeenCalled();
  });

  it('is false when the agent can put the prompts back, or has no such check', async () => {
    const s = setup();
    s.refusal.mockResolvedValue(null);
    const restorable = await s.preflight(s.session(), `?account_id=${s.asks.id}&permissions=1`);
    expect(restorable.body.skip_downgrade_refused).toBe(false);
    const plain = setup({ hook: false });
    const { body } = await plain.preflight(
      plain.session(),
      `?account_id=${plain.asks.id}&permissions=1`,
    );
    expect(body.skip_downgrade_refused).toBe(false);
  });

  it('reads the gate again after the adapter answers', async () => {
    const s = setup();
    s.f.stores.profiles.patchSettings(s.f.ids.profile, { allowSkipPermissions: false });
    s.refusal.mockImplementation(async () => {
      // The owner opens the gate while the adapter reads its version.
      s.f.stores.profiles.patchSettings(s.f.ids.profile, { allowSkipPermissions: true });
      return REASON;
    });
    const { body } = await s.preflight(s.session(), `?account_id=${s.skips.id}&permissions=1`);
    expect(s.refusal).toHaveBeenCalledOnce();
    expect(body.skip_downgrade_refused).toBe(false);
  });

  it('sends nothing for the same account, another profile or an unknown account', async () => {
    const s = setup();
    const id = s.session();
    for (const account of [s.source.id, s.elsewhere.id, 999_999]) {
      const { status, body } = await s.preflight(id, `?account_id=${account}&permissions=1`);
      expect(status).toBe(200);
      expect(body).not.toHaveProperty('skip_downgrade_refused');
    }
    expect(s.refusal).not.toHaveBeenCalled();
  });

  it('refuses a permissions value other than 1', async () => {
    const s = setup();
    const { status, body } = await s.preflight(
      s.session(),
      `?account_id=${s.asks.id}&permissions=true`,
    );
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: { code: 'invalid_query' } });
  });
});
