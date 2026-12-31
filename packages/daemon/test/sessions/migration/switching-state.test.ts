import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import type { AccountSwitchEvent } from '../../../src/sessions/service.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * K3 (continuity fix F6 a, and F22) through the session service: an account
 * switch in progress is a transient state on the session, held in daemon
 * memory from the switch's decision until the new owner is bound, and cleared
 * on every way a switch can end. It is announced on the `account-switch`
 * event, which the gateway sends as a status message, and a switch ends with
 * `sessions-changed` so the account label is right at once. The launcher is a
 * stand-in that runs its guard and its pre-intent step, as the real one does.
 */

/** The selected runtime release the stand-in launcher hands its guard. */
const RELEASE = { protocol: { major: 1, minor: 3 } } as never;

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

type Launch = RuntimeLauncher['launch'];

async function setup() {
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    hasConversation: async () => true,
  };
  /** What the service reported for the session while each launch ran. */
  const during: Array<string | undefined> = [];
  const launch = vi.fn<Launch>(async (id, _command, launchOptions) => {
    during.push(f.service.get(id).account_switching);
    launchOptions?.beforeLaunch?.(RELEASE);
    launchOptions?.beforeIntent?.();
  });
  const f = fixture({ adapter, runtimeLauncher: { launch } as unknown as RuntimeLauncher });
  fixtures.push(f);
  const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'home');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'creds.json'), '{}');
  const target = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label: 'home',
    config_dir: dir,
    skip_permissions_default: false,
  });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    title: 'Fix the build',
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
  f.stores.sessions.setStatus(session.id, 'waiting_input');
  vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    during.push(f.service.get(id).account_switching);
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  launch.mockClear();
  during.length = 0;
  const order: string[] = [];
  const switches: AccountSwitchEvent[] = [];
  f.service.on('account-switch', (event: AccountSwitchEvent) => {
    switches.push(event);
    order.push(event.account_switching === undefined ? 'cleared' : 'set');
  });
  f.service.on('sessions-changed', (event: { projectIds: string[] }) => {
    if (event.projectIds.includes(f.ids.project)) order.push('sessions-changed');
  });
  const switching = () => f.service.get(session.id).account_switching;
  return { f, session, target, launch, during, switches, order, switching };
}

describe('an account switch in progress', () => {
  it('shows the status it was decided at until the new owner is bound, then nothing', async () => {
    const { f, session, target, launch, during, switches, order, switching } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.' });
    expect(launch).toHaveBeenCalledOnce();
    // Through the stop and the launch the session shows the status it had.
    expect(during).toEqual(['waiting_input', 'waiting_input']);
    expect(switching()).toBeUndefined();
    expect(switches[0]).toEqual({
      session: session.id,
      status: 'waiting_input',
      last_activity_at: expect.toSatisfy(
        (value: unknown) => value === null || typeof value === 'string',
      ),
      account_switching: 'waiting_input',
    });
    expect(switches.at(-1)).not.toHaveProperty('account_switching');
    expect(switches.at(-1)!.status).toBe(f.service.get(session.id).status);
    // F22: the switch ends with sessions-changed, after the state cleared. The
    // target launch's prompt sets the prompt time first (upstream 054), which
    // lists the project as changed once more while the switch is under way.
    expect(order).toEqual(['set', 'sessions-changed', 'cleared', 'sessions-changed']);
    // Never stored: only the service's computed row carries it.
    expect(f.stores.sessions.get(session.id)).not.toHaveProperty('account_switching');
  });

  it('is cleared when the switch is refused before anything stops', async () => {
    const { f, session, target, launch, switches, order, switching } = await setup();
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: '-p' }),
    ).rejects.toMatchObject({ code: 'invalid_continue_prompt' });
    expect(launch).not.toHaveBeenCalled();
    expect(switching()).toBeUndefined();
    expect(switches.at(-1)).not.toHaveProperty('account_switching');
    expect(order).toEqual(['set', 'cleared', 'sessions-changed']);
  });

  it('is cleared when the session resumes on its account after a refused launch', async () => {
    const { f, session, target, launch, during, switching } = await setup();
    // The target's launch is refused before its guard: the switch resumes on the source.
    launch.mockImplementationOnce(async (id) => {
      during.push(f.service.get(id).account_switching);
      throw new Error('admission refused');
    });
    await expect(f.service.migrate(session.id, target.id, () => true, {})).rejects.toThrow(
      /continues on the original account/,
    );
    expect(launch).toHaveBeenCalledTimes(2);
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
    // The resume on the source is still part of the switch.
    expect(during).toEqual(['waiting_input', 'waiting_input', 'waiting_input']);
    expect(switching()).toBeUndefined();
  });

  it('is cleared when the launch failed after its guard and pre-intent step', async () => {
    const { f, session, target, launch, switches, switching } = await setup();
    launch.mockImplementationOnce(async (_id, _command, options) => {
      options?.beforeLaunch?.(RELEASE);
      options?.beforeIntent?.();
      throw new Error('the reply was lost');
    });
    await expect(f.service.migrate(session.id, target.id, () => true, {})).rejects.toThrow();
    expect(switching()).toBeUndefined();
    expect(switches.at(-1)).not.toHaveProperty('account_switching');
    expect(switches.filter((event) => event.account_switching !== undefined)).toHaveLength(1);
  });

  it('is cleared when the target ends at once, a failed switch (K2)', async () => {
    const { f, session, target, switching } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.' });
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.stores.events.list(session.id).map(({ type }) => type)).toContain('switch_failed');
    expect(switching()).toBeUndefined();
  });

  it('is never set on a session the switch was not decided for', async () => {
    const { f, session, target } = await setup();
    const other = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      title: 'Other',
      separate_branch: false,
      separate_worktree: false,
    });
    let seen: string | undefined = 'unread';
    f.service.on('account-switch', () => {
      seen = f.service.get(other.id).account_switching;
    });
    await f.service.migrate(session.id, target.id, () => true, {});
    expect(seen).toBeUndefined();
  });
});

describe('the account switch marker of a switch (K3 c)', () => {
  const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

  it('is recorded before the launch, with the digest of the continue message and never its text', async () => {
    const { f, session, target, launch } = await setup();
    const seen: string[][] = [];
    launch.mockImplementationOnce(async (id, _command, options) => {
      seen.push(f.stores.events.list(id).map(({ type }) => type));
      options?.beforeLaunch?.(RELEASE);
      options?.beforeIntent?.();
    });
    await f.service.migrate(session.id, target.id, () => true, {
      prompt: '  Continue where you left off. ',
    });
    expect(seen[0]).toContain('migrated');
    const rows = f.stores.events.list(session.id).filter(({ type }) => type === 'migrated');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({
      from_account: f.ids.account,
      to_account: target.id,
      prompt_sha256: digest('Continue where you left off.'),
    });
    expect(JSON.stringify(rows[0]!.payload)).not.toContain('Continue where');
  });

  it('carries no digest for a switch without a continue message', async () => {
    const { f, session, target } = await setup();
    await f.service.migrate(session.id, target.id, () => true, {});
    const row = f.stores.events.list(session.id).find(({ type }) => type === 'migrated');
    expect(row!.payload).toEqual({ from_account: f.ids.account, to_account: target.id });
  });

  it('is withdrawn when the session went back to its account', async () => {
    const { f, session, target, launch } = await setup();
    launch.mockImplementationOnce(async () => {
      throw new Error('admission refused');
    });
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.' }),
    ).rejects.toThrow(/continues on the original account/);
    const rows = f.stores.events.list(session.id);
    const marker = rows.find(({ type }) => type === 'migrated');
    expect(marker).toBeDefined();
    expect(rows.find(({ type }) => type === 'migration_withdrawn')?.payload).toEqual({
      migrated: marker!.id,
    });
  });

  it('is not recorded when the switch is refused before its launch', async () => {
    const { f, session, target } = await setup();
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: '-p' }),
    ).rejects.toMatchObject({ code: 'invalid_continue_prompt' });
    const types = f.stores.events.list(session.id).map(({ type }) => type);
    expect(types).not.toContain('migrated');
    expect(types).not.toContain('migration_withdrawn');
  });
});
