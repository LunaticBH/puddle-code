import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionRequest } from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * A session's model and effort (fork protocol 63, chat mode C28): stored at
 * creation, passed through the one spawn path on create, resume and migrate,
 * and refused before anything is created when the selected runtime release or
 * the agent cannot carry them.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(options: { supported?: boolean; catalogue?: boolean } = {}) {
  const { supported = true, catalogue = true } = options;
  const calls: Array<{ kind: 'launch' | 'resume'; opts: LaunchOpts }> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    ...(catalogue
      ? {
          // Every effort these tests choose: the adapter's own list is checked (peer agents X2).
          launchOptions: {
            models: [{ value: 'sonnet', label: 'Sonnet' }],
            efforts: ['low', 'high', 'max'],
          },
        }
      : {}),
    launchArgs: (opts) => {
      calls.push({ kind: 'launch', opts });
      return base.launchArgs(opts);
    },
    resumeArgs: (ref, opts) => {
      calls.push({ kind: 'resume', opts });
      return base.resumeArgs(ref, opts);
    },
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const launchOptionsSupported = vi.fn(() => supported);
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const provider = (call = 0) => launch.mock.calls[call]![2]!.provider!;
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  return { f, launch, calls, provider, create, launchOptionsSupported };
}

describe('model and effort through launch', () => {
  it('stores both at creation and passes them to the launch', async () => {
    const { f, provider, calls, create } = setup();
    const session = await create({ model: 'sonnet', effort: 'high' });
    expect(session.agent_model).toBe('sonnet');
    expect(session.agent_effort).toBe('high');
    expect(f.service.get(session.id)).toMatchObject({
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    expect(provider()).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(calls.at(-1)!.opts).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it('stores and passes nothing without a choice, and the row has neither field', async () => {
    const { provider, create, launchOptionsSupported } = setup({ supported: false });
    const session = await create();
    expect(session).not.toHaveProperty('agent_model');
    expect(session).not.toHaveProperty('agent_effort');
    expect(provider()).not.toHaveProperty('model');
    expect(provider()).not.toHaveProperty('effort');
    // No choice, so the release is never asked.
    expect(launchOptionsSupported).not.toHaveBeenCalled();
  });

  it('passes the stored choice when the session resumes', async () => {
    const { f, launch, provider, calls, create } = setup();
    const session = await create({ model: 'opus[1m]', effort: 'max' });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(provider(1)).toMatchObject({
      resume_ref: 'exact-ref',
      model: 'opus[1m]',
      effort: 'max',
    });
    expect(calls.at(-1)).toMatchObject({ kind: 'resume', opts: { model: 'opus[1m]' } });
  });

  it('carries the choice to the other account on a migration', async () => {
    const { f, launch, provider, create } = setup();
    const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    const target = f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'fake',
      label: 'other',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const session = await create({ effort: 'low' });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.migrate(session.id, target.id);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(provider(1)).toMatchObject({ config_dir: dir, effort: 'low' });
    expect(provider(1)).not.toHaveProperty('model');
  });

  it('resumes once more on the same account without the choice when the migrated launch exits early', async () => {
    const { f, launch, provider, create } = setup();
    const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    writeFileSync(join(dir, 'conv-exact-ref'), '');
    const target = f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'fake',
      label: 'other',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const session = await create({ model: 'sonnet', effort: 'high' });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    f.stores.sessions.setStatus(session.id, 'exited');
    const notices: unknown[] = [];
    f.service.on('notice', (event) => notices.push(event));
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.' });
    expect(provider(1)).toMatchObject({ config_dir: dir, model: 'sonnet', effort: 'high' });
    // The other account refuses the model: the agent exits before waiting for input.
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
    // In a switch the notice waits until the second launch is first ready (K2 review).
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(notices).toEqual([]);
    f.service.emit('status', {
      session: session.id,
      status: 'waiting_input',
      last_activity_at: null,
    });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(provider(2)).toMatchObject({ config_dir: dir, resume_ref: 'exact-ref' });
    expect(provider(2)).not.toHaveProperty('model');
    expect(provider(2)).not.toHaveProperty('effort');
    // Whether the first launch delivered the continue message is unknown: never twice.
    expect(provider(1)).toMatchObject({ prompt: 'Continue.' });
    expect(provider(2)).not.toHaveProperty('prompt');
    const row = f.service.get(session.id);
    expect(row.account_id).toBe(target.id);
    expect(row.status).toBe('running');
    expect(row).not.toHaveProperty('agent_model');
    const types = f.stores.events.list(session.id).map((event) => event.type);
    expect(types.filter((type) => type === 'launch_options_reset')).toHaveLength(1);
    // One switch: one migration, and no auto-continue switch counted.
    expect(types.filter((type) => type === 'migrated')).toHaveLength(1);
    const db = new Database(f.paths.dbFile, { readonly: true });
    try {
      expect(db.prepare('SELECT COUNT(*) AS n FROM auto_continue_attempts').get()).toEqual({
        n: 0,
      });
    } finally {
      db.close();
    }
    expect(notices[0]).toMatchObject({ level: 'warning', session: session.id });
  });

  it('refuses a choice before anything exists when the selected release lacks launchOptions', async () => {
    const { f, launch, create } = setup({ supported: false });
    const before = f.stores.sessions.list().length;
    await expect(create({ model: 'sonnet' })).rejects.toMatchObject({
      status: 409,
      code: 'launch_options_unsupported',
    });
    await expect(create({ effort: 'high' })).rejects.toMatchObject({ status: 409 });
    expect(f.stores.sessions.list()).toHaveLength(before);
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses to resume or migrate a stored choice once the selected release lacks launchOptions', async () => {
    const { f, launch, create, launchOptionsSupported } = setup();
    const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    const target = f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'fake',
      label: 'other',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const session = await create({ model: 'sonnet' });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    // The runtime selector was rolled back to a release that would drop the choice.
    launchOptionsSupported.mockReturnValue(false);
    const refused = { status: 409, code: 'launch_options_unsupported' };
    await expect(f.service.resume(session.id)).rejects.toMatchObject(refused);
    await expect(f.service.migrate(session.id, target.id)).rejects.toMatchObject(refused);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      status: 'exited',
      agent_model: 'sonnet',
    });
    // Without a stored choice the release does not matter.
    f.stores.sessions.setLaunchOptions(session.id, { model: null, effort: null });
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('refuses a choice for an agent without a catalogue, and for a terminal', async () => {
    const { f, launch, create } = setup({ catalogue: false });
    const before = f.stores.sessions.list().length;
    await expect(create({ model: 'sonnet' })).rejects.toMatchObject({
      status: 400,
      code: 'launch_options_unsupported',
    });
    const { create: again } = setup();
    await expect(
      again({ kind: 'terminal', account_id: undefined, effort: 'high' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.stores.sessions.list()).toHaveLength(before);
    expect(launch).not.toHaveBeenCalled();
  });
});
