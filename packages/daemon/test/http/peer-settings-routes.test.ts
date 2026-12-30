import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountSchema,
  profileSettingsSchema,
  sessionSchema,
  type CreateSessionRequest,
} from '@puddle/shared';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError, apiErrorBody } from '../../src/http/errors.js';
import { accountRoutes } from '../../src/http/routes/accounts.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * The owner settings of peer agents through the daemon's own routes
 * (application 28.105, roadmap peer agents X7): the per-chat switch
 * `PUT /api/sessions/:id/peer-control`, an account's `peer_access` and
 * `peer_note`, and the profile's `peerControl` and `peerLimits`. They are
 * stored and validated only: nothing grants or revokes peer authority yet
 * (X10). Remote denial is pinned in `test/security/peer-owner-routes-access.test.ts`.
 */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function setup(adapter: AgentAdapter = fakeAdapter()) {
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
  });
  const catalogue = new ConversationCatalogue({
    ...f.stores,
    adapters: f.adapters,
    worktrees: f.worktrees,
  });
  cleanups.push(async () => {
    await catalogue.dispose();
    f.service.beginShutdown();
    f.onboarding.dispose();
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json(apiErrorBody(err), err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route(
    '/api/sessions',
    sessionRoutes({
      service: f.service,
      scanner: f.scanner,
      transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
    }),
  );
  app.route('/api/accounts', accountRoutes({ ...f.stores, ...f, catalogue }));
  app.route(
    '/api/profiles',
    profileRoutes({
      ...f.stores,
      ...f,
      sharedConfig: new ProfileSharedConfig({
        ...f.stores,
        adapters: f.adapters,
        paths: f.paths,
        mutex: new KeyedMutex(),
      }),
    }),
  );
  const request = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  return { f, launch, request, create };
}

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string } }).error;

describe('the per-chat switch across a native switch', () => {
  it('follows the live chat: an off switch stays off in the placement the runtime moves to', () => {
    const { f } = setup();
    const base = {
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent' as const,
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
    };
    const source = f.stores.sessions.create({ ...base, id: randomUUID() });
    const target = f.stores.sessions.create({ ...base, id: randomUUID() });
    // A /clear, resume or fork moves the runtime from source to target.
    for (const value of [false, true, null]) {
      f.stores.sessions.setPeerControl(source.id, value);
      f.stores.sessions.setPeerControl(target.id, value === false ? true : false);
      f.stores.sessions.adoptRuntimeState(source.id, target.id);
      const adopted = f.stores.sessions.get(target.id);
      if (value === null) expect(adopted, 'null').not.toHaveProperty('peer_control');
      else expect(adopted.peer_control, String(value)).toBe(value);
    }
  });
});

describe('PUT /api/sessions/:id/peer-control', () => {
  it('stores true, false and null, announces each change and never touches the agent', async () => {
    const { f, launch, request, create } = setup();
    const session = await create();
    expect(f.service.get(session.id)).not.toHaveProperty('peer_control');
    const written = vi.spyOn(f.ptys, 'write');
    const changed = vi.fn();
    f.service.on('sessions-changed', changed);
    const path = `/api/sessions/${session.id}/peer-control`;
    for (const value of [false, true, null]) {
      const response = await request('PUT', path, { peer_control: value });
      expect(response.status, String(value)).toBe(200);
      const body = sessionSchema.parse(await response.json());
      const stored = f.service.get(session.id);
      if (value === null) {
        expect(body).not.toHaveProperty('peer_control');
        expect(stored).not.toHaveProperty('peer_control');
      } else {
        expect(body.peer_control).toBe(value);
        expect(stored.peer_control).toBe(value);
      }
    }
    expect(changed).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledWith({ projectIds: [f.ids.project] });
    expect(written).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('refuses a body that is not exactly {peer_control}, and stores nothing', async () => {
    const { f, request, create } = setup();
    const session = await create();
    const path = `/api/sessions/${session.id}/peer-control`;
    for (const body of [{}, { peer_control: 'on' }, { peer_control: true, extra: 1 }, []]) {
      const response = await request('PUT', path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(f.service.get(session.id)).not.toHaveProperty('peer_control');
  });

  it('answers 404 for an unknown chat and refuses a terminal placement', async () => {
    const { f, request } = setup();
    const unknown = await request('PUT', `/api/sessions/${randomUUID()}/peer-control`, {
      peer_control: true,
    });
    expect(unknown.status).toBe(404);
    const terminal = f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: null,
      worktree_path: f.paths.home,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'terminal',
      agent_type: null,
      title: null,
      skip_permissions: false,
    });
    const response = await request('PUT', `/api/sessions/${terminal.id}/peer-control`, {
      peer_control: true,
    });
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('peer_control_agent_only');
    expect(f.stores.sessions.get(terminal.id)).not.toHaveProperty('peer_control');
  });
});

describe('PATCH /api/accounts/:id peer fields', () => {
  it('stores and clears the access and the note, and keeps the other fields', async () => {
    const { f, request } = setup();
    const path = `/api/accounts/${f.ids.account}`;
    const before = f.stores.accounts.get(f.ids.account);
    expect(before.peer_access).toBe('full');
    expect(before.peer_note).toBeNull();

    let response = await request('PATCH', path, {
      peer_access: 'call_only',
      peer_note: 'Reviews and second opinions.',
    });
    expect(response.status).toBe(200);
    expect(accountSchema.parse(await response.json())).toEqual({
      ...before,
      peer_access: 'call_only',
      peer_note: 'Reviews and second opinions.',
    });

    // Absent keeps, null clears, and an empty note clears too.
    response = await request('PATCH', path, { peer_access: 'start_only' });
    expect(accountSchema.parse(await response.json()).peer_note).toBe(
      'Reviews and second opinions.',
    );
    response = await request('PATCH', path, { peer_note: null });
    expect(accountSchema.parse(await response.json())).toMatchObject({
      peer_access: 'start_only',
      peer_note: null,
    });
    await request('PATCH', path, { peer_note: 'x' });
    response = await request('PATCH', path, { peer_note: '' });
    expect(accountSchema.parse(await response.json()).peer_note).toBeNull();
    response = await request('PATCH', path, { peer_access: 'off' });
    expect(accountSchema.parse(await response.json()).peer_access).toBe('off');
  });

  it('refuses a note over 280 characters or an unknown access before writing anything', async () => {
    const { f, request } = setup();
    const path = `/api/accounts/${f.ids.account}`;
    const before = f.stores.accounts.get(f.ids.account);
    for (const body of [
      { peer_note: 'a'.repeat(281) },
      { peer_note: 'two\nlines' },
      { peer_access: 'sometimes' },
      // The label is valid, so a refusal of the note must keep it unchanged too.
      { label: 'renamed', peer_note: 'a'.repeat(281) },
    ]) {
      const response = await request('PATCH', path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(f.stores.accounts.get(f.ids.account)).toEqual(before);
    expect((await request('PATCH', path, { peer_note: '\u{1F600}'.repeat(280) })).status).toBe(200);
  });

  it('creates a new account full, or off for an adapter that declares it', async () => {
    const full = setup();
    let response = await full.request('POST', '/api/accounts', {
      profile_id: full.f.ids.profile,
      agent_type: 'fake',
      label: 'second',
    });
    expect(response.status).toBe(201);
    expect(accountSchema.parse(await response.json()).peer_access).toBe('full');

    const off = setup({ ...fakeAdapter(), peerAccessDefault: 'off' });
    response = await off.request('POST', '/api/accounts', {
      profile_id: off.f.ids.profile,
      agent_type: 'fake',
      label: 'second',
    });
    expect(response.status).toBe(201);
    expect(accountSchema.parse(await response.json())).toMatchObject({
      peer_access: 'off',
      peer_note: null,
    });
  });
});

describe('PATCH /api/profiles/:id/settings peer settings', () => {
  it('reads peer control off and no limit by default', async () => {
    const { f, request } = setup();
    const response = await request('GET', `/api/profiles/${f.ids.profile}/settings`);
    const settings = profileSettingsSchema.parse(await response.json());
    expect(settings.peerControl).toBe(false);
    expect(settings.peerLimits).toEqual({ neverSkip: false });
  });

  it('sets a limit, clears it with null and keeps one the patch leaves out', async () => {
    const { f, request } = setup();
    const path = `/api/profiles/${f.ids.profile}/settings`;
    let response = await request('PATCH', path, {
      peerControl: true,
      peerLimits: { maxDepth: 2, maxOpenAsks: 4, neverSkip: true },
    });
    expect(response.status).toBe(200);
    expect(profileSettingsSchema.parse(await response.json()).peerLimits).toEqual({
      maxDepth: 2,
      maxOpenAsks: 4,
      neverSkip: true,
    });
    response = await request('PATCH', path, { peerLimits: { maxDepth: null } });
    expect(response.status).toBe(200);
    const settings = f.stores.profiles.getSettings(f.ids.profile);
    expect(settings.peerLimits).toEqual({ maxOpenAsks: 4, neverSkip: true });
    expect(settings.peerControl).toBe(true);
    // A patch of another key keeps every limit.
    await request('PATCH', path, { captureSessionEnv: false });
    expect(f.stores.profiles.getSettings(f.ids.profile).peerLimits).toEqual({
      maxOpenAsks: 4,
      neverSkip: true,
    });
  });

  it('refuses 0, a fraction, an unknown limit and a bad switch with 400, storing nothing', async () => {
    const { f, request } = setup();
    const path = `/api/profiles/${f.ids.profile}/settings`;
    await request('PATCH', path, { peerLimits: { maxChildren: 3 } });
    const before = f.stores.profiles.getSettings(f.ids.profile);
    for (const body of [
      { peerLimits: { maxChildren: 0 } },
      { peerLimits: { maxLive: -1 } },
      { peerLimits: { maxAskDeadline: 1.5 } },
      { peerLimits: { maxDepht: 2 } },
      { peerLimits: null },
      { peerControl: 'on' },
    ]) {
      const response = await request('PATCH', path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      const error = await errorOf(response);
      expect(error.code).toBe('invalid_request');
      expect(error.message).toMatch(/^peer(Limits|Control)/);
    }
    expect(f.stores.profiles.getSettings(f.ids.profile)).toEqual(before);
  });

  it('reads a stored limit this build cannot take as unset, so the profile stays readable', async () => {
    const { f, request } = setup();
    const path = `/api/profiles/${f.ids.profile}/settings`;
    // What a later build might store, read after a rollback to this one.
    const raw = new Database(f.paths.dbFile);
    try {
      raw
        .prepare(`UPDATE profiles SET settings = ? WHERE id = ?`)
        .run(
          JSON.stringify({ peerControl: true, peerLimits: { maxAskDeadline: 1.5, maxLive: 3 } }),
          f.ids.profile,
        );
    } finally {
      raw.close();
    }
    expect(f.stores.profiles.getSettings(f.ids.profile).peerLimits).toEqual({
      maxLive: 3,
      neverSkip: false,
    });
    const response = await request('GET', path);
    expect(response.status).toBe(200);
    expect(profileSettingsSchema.parse(await response.json()).peerLimits).toEqual({
      maxLive: 3,
      neverSkip: false,
    });
    // Saving another key drops the unreadable limit rather than refusing.
    expect((await request('PATCH', path, { autoContinue: true })).status).toBe(200);
    const raw2 = new Database(f.paths.dbFile, { readonly: true });
    try {
      const row = raw2.prepare(`SELECT settings FROM profiles WHERE id = ?`).get(f.ids.profile) as {
        settings: string;
      };
      expect(JSON.parse(row.settings).peerLimits).toEqual({ maxLive: 3, neverSkip: false });
    } finally {
      raw2.close();
    }
  });
});
