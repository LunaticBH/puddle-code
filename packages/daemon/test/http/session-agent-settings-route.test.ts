import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agentSettingsSchema,
  effortUnsupportedDetailsSchema,
  type AgentLaunchOptions,
  type CreateSessionRequest,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ApiError, apiErrorBody } from '../../src/http/errors.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * `GET` and `PUT /api/sessions/:id/agent-settings` (fork protocol 64, roadmap
 * chat-mode C29). The route stores the session's model and effort and never
 * touches the agent: the choice reaches Claude only on its next launch, which
 * the chat's Apply runs through the existing runtime inspect and restart.
 * Remote denial is pinned in `test/security/launch-options-access.test.ts` and
 * `packages/connector/test/launch-options-policy.test.ts`.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

const catalogue = {
  models: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
  ],
  efforts: ['low', 'high', 'max'] as ('low' | 'high' | 'max')[],
};

function setup(
  options: { supported?: boolean; catalogue?: boolean; launchOptions?: AgentLaunchOptions } = {},
) {
  const { supported = true } = options;
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    ...(options.catalogue === false ? {} : { launchOptions: options.launchOptions ?? catalogue }),
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const launchOptionsSupported = vi.fn(() => supported);
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const app = new Hono();
  // The daemon's own envelope (`http/app.ts`), so `details` reach the reply as they do there.
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json(apiErrorBody(err), err.status as 400)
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
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  const request = (id: string, method: string, body?: unknown) =>
    app.request(`/api/sessions/${id}/agent-settings`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const post = (body: unknown) =>
    app.request('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { f, launch, launchOptionsSupported, create, request, post };
}

const errorOf = async (response: Response) =>
  (
    (await response.json()) as {
      error: { code: string; message: string; details?: unknown };
    }
  ).error;

describe('agent settings route', () => {
  it('reads the stored choice with the catalogue', async () => {
    const { create, request } = setup();
    const session = await create({ model: 'sonnet' });
    const response = await request(session.id, 'GET');
    expect(response.status).toBe(200);
    expect(agentSettingsSchema.parse(await response.json())).toEqual({
      model: 'sonnet',
      effort: null,
      choose: 'available',
      launch_options: catalogue,
    });
  });

  it('stores both, announces the change and never writes to the agent', async () => {
    const { f, launch, create, request } = setup();
    const session = await create();
    const written = vi.spyOn(f.ptys, 'write');
    const changed = vi.fn();
    f.service.on('sessions-changed', changed);
    const response = await request(session.id, 'PUT', { model: 'opus[1m]', effort: 'max' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      model: 'opus[1m]',
      effort: 'max',
      choose: 'available',
    });
    expect(f.service.get(session.id)).toMatchObject({
      agent_model: 'opus[1m]',
      agent_effort: 'max',
    });
    expect(changed).toHaveBeenCalledWith({ projectIds: [f.ids.project] });
    // Stored only: no input, no stop and no second launch.
    expect(written).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(1);
    // Clearing goes back to the agent's own default.
    expect((await request(session.id, 'PUT', { model: null, effort: null })).status).toBe(200);
    const row = f.service.get(session.id);
    expect(row).not.toHaveProperty('agent_model');
    expect(row).not.toHaveProperty('agent_effort');
    expect(written).not.toHaveBeenCalled();
  });

  it('refuses a choice when the selected release lacks launchOptions, and still clears one', async () => {
    const { f, create, request, launchOptionsSupported } = setup();
    const session = await create({ model: 'sonnet', effort: 'high' });
    launchOptionsSupported.mockReturnValue(false);
    expect(await (await request(session.id, 'GET')).json()).toMatchObject({
      choose: 'runtime_outdated',
      model: 'sonnet',
    });
    for (const body of [
      { model: 'opus', effort: null },
      { model: null, effort: 'low' },
      // Keeping a value it already has is still a choice the release would drop.
      { model: 'sonnet', effort: 'high' },
    ]) {
      const response = await request(session.id, 'PUT', body);
      expect(response.status, JSON.stringify(body)).toBe(409);
      expect((await errorOf(response)).code).toBe('launch_options_unsupported');
    }
    expect(f.service.get(session.id)).toMatchObject({
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    // A session refused at resume can always go back to the defaults (C28 review).
    const cleared = await request(session.id, 'PUT', { model: null, effort: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ choose: 'runtime_outdated', model: null });
    expect(f.service.get(session.id)).not.toHaveProperty('agent_model');
  });

  it('refuses a choice for an agent without a catalogue and for a terminal', async () => {
    const { f, create, request } = setup({ catalogue: false });
    const session = await create();
    expect(await (await request(session.id, 'GET')).json()).toEqual({
      model: null,
      effort: null,
      choose: 'agent_unsupported',
    });
    const refused = await request(session.id, 'PUT', { model: 'sonnet', effort: null });
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).code).toBe('launch_options_unsupported');
    expect((await request(session.id, 'PUT', { model: null, effort: null })).status).toBe(200);
    const terminal = await f.service.create({
      project_id: f.ids.project,
      kind: 'terminal',
      separate_branch: false,
      separate_worktree: false,
    });
    expect(await (await request(terminal.id, 'GET')).json()).toMatchObject({
      choose: 'agent_unsupported',
    });
    for (const body of [
      { model: 'sonnet', effort: null },
      { model: null, effort: null },
    ])
      expect((await request(terminal.id, 'PUT', body)).status, JSON.stringify(body)).toBe(400);
  });

  it('refuses a body the shared schema does not accept, before storing anything', async () => {
    const { f, create, request } = setup();
    const session = await create({ effort: 'low' });
    for (const body of [
      {},
      { model: 'sonnet' },
      { model: '-p', effort: null },
      { model: 'son net', effort: null },
      { model: null, effort: 'auto' },
      { model: null, effort: null, extra: true },
    ])
      expect((await request(session.id, 'PUT', body)).status, JSON.stringify(body)).toBe(400);
    expect(f.service.get(session.id)).toMatchObject({ agent_effort: 'low' });
  });

  it('answers an unsupported effort on agent-settings with details.efforts, storing nothing', async () => {
    const { f, create, request } = setup({ launchOptions: { models: [], efforts: ['low'] } });
    const session = await create({ effort: 'low' });
    const response = await request(session.id, 'PUT', { model: null, effort: 'high' });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('effort_unsupported');
    expect(effortUnsupportedDetailsSchema.parse(error.details)).toEqual({ efforts: ['low'] });
    expect(f.service.get(session.id)).toMatchObject({ agent_effort: 'low' });
  });

  it('answers an unsupported effort on create with details.efforts, creating nothing', async () => {
    const { f, launch, post } = setup({ launchOptions: { models: [], efforts: ['low'] } });
    const response = await post({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      effort: 'high',
    });
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe('effort_unsupported');
    expect(effortUnsupportedDetailsSchema.parse(error.details)).toEqual({ efforts: ['low'] });
    expect(f.stores.sessions.list()).toHaveLength(0);
    expect(launch).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown session', async () => {
    const { request } = setup();
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await request(unknown, 'GET')).status).toBe(404);
    expect((await request(unknown, 'PUT', { model: null, effort: null })).status).toBe(404);
  });
});
