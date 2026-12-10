import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LastTurnState, Session } from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import { boundedLastTurn, LAST_TURN_WAIT_MS } from '../../../src/sessions/migration/last-turn.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * F2 of the continuity fixes: a switch by hand (the route's `continueInterrupted`)
 * sends the profile's continue message when the session's owner recorded a
 * usage limit or the conversation's last turn is unanswered, and nothing after
 * a turn that finished cleanly. The daemon decides, before anything stops.
 */

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

async function setup(
  options: {
    lastTurn?: (id: string) => Promise<LastTurnState>;
    limit?: boolean;
    template?: string;
  } = {},
) {
  const base = fakeAdapter();
  const adapter: AgentAdapter = { ...base, migrateSession: async () => {} };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const lastTurn = vi.fn(options.lastTurn ?? (async () => 'settled' as const));
  const f = fixture({
    adapter,
    runtimeLauncher: { launch } as unknown as RuntimeLauncher,
    lastTurn,
  });
  fixtures.push(f);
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
  if (options.template !== undefined)
    f.stores.profiles.patchSettings(f.ids.profile, { autoContinueTemplate: options.template });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    title: 'work',
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
  f.stores.sessions.setStatus(session.id, 'waiting_input');
  // The owner's open limit, as the session store projects it from runtime_limits.
  if (options.limit) {
    const get = f.stores.sessions.get.bind(f.stores.sessions);
    vi.spyOn(f.stores.sessions, 'get').mockImplementation((id: string): Session =>
      id === session.id ? { ...get(id), limit_reached_at: '2026-12-10T08:00:00.000Z' } : get(id),
    );
  }
  const kill = vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  launch.mockClear();
  lastTurn.mockClear();
  return { f, session, target, launch, kill, lastTurn };
}

const manual = { continueInterrupted: true } as const;
const sent = (launch: ReturnType<typeof vi.fn<RuntimeLauncher['launch']>>, call = 0) =>
  launch.mock.calls[call]![2]?.provider?.prompt;

describe('the continue message on a switch by hand', () => {
  it('sends the default message once when the owner recorded a usage limit', async () => {
    const { f, session, target, launch, kill, lastTurn } = await setup({ limit: true });
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(kill).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(sent(launch)).toBe('Continue.');
    // The limit decides it: the transcript is not read.
    expect(lastTurn).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('sends it over an unanswered last turn', async () => {
    const { f, session, target, launch, lastTurn } = await setup({
      lastTurn: async () => 'unanswered',
    });
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(lastTurn).toHaveBeenCalledExactlyOnceWith(session.id);
    expect(launch).toHaveBeenCalledOnce();
    expect(sent(launch)).toBe('Continue.');
  });

  it('sends nothing after a turn that finished cleanly', async () => {
    const { f, session, target, launch } = await setup({ lastTurn: async () => 'settled' });
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(launch).toHaveBeenCalledOnce();
    expect(sent(launch)).toBeUndefined();
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('sends nothing when the transcript cannot be read', async () => {
    for (const lastTurn of [
      async (): Promise<LastTurnState> => 'unknown',
      async (): Promise<LastTurnState> => {
        throw new Error('unreadable');
      },
    ]) {
      const { f, session, target, launch } = await setup({ lastTurn });
      await f.service.migrate(session.id, target.id, () => true, manual);
      expect(launch).toHaveBeenCalledOnce();
      expect(sent(launch)).toBeUndefined();
    }
  });

  it("sends the owner's own message, and none when it is blank", async () => {
    const own = await setup({ limit: true, template: 'Keep going.' });
    await own.f.service.migrate(own.session.id, own.target.id, () => true, manual);
    expect(sent(own.launch)).toBe('Keep going.');

    const blank = await setup({ limit: true, template: '  ' });
    await blank.f.service.migrate(blank.session.id, blank.target.id, () => true, manual);
    expect(sent(blank.launch)).toBeUndefined();
  });

  it('reads a stored retired default as the default', async () => {
    const { f, session, target, launch } = await setup({
      limit: true,
      template:
        'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.',
    });
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(sent(launch)).toBe('Continue.');
  });

  it('refuses a message that starts with a dash before stopping anything', async () => {
    const { f, session, target, launch, kill } = await setup({ limit: true, template: '-p go' });
    await expect(
      f.service.migrate(session.id, target.id, () => true, manual),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_continue_prompt' });
    expect(kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      status: 'waiting_input',
    });
  });

  it('never sends it when the switch fails and the session resumes on its source', async () => {
    const { f, session, target, launch } = await setup({ limit: true });
    launch.mockImplementationOnce(async () => {
      throw new Error('refused before intent');
    });
    await expect(f.service.migrate(session.id, target.id, () => true, manual)).rejects.toThrow(
      /continues on the original account/,
    );
    expect(launch).toHaveBeenCalledTimes(2);
    expect(sent(launch, 0)).toBe('Continue.');
    // The resume on the source carries no prompt.
    expect(launch.mock.calls[1]![2]?.provider?.prompt).toBeUndefined();
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });

  it('reads nothing and sends nothing without continueInterrupted', async () => {
    const { f, session, target, launch, lastTurn } = await setup({
      lastTurn: async () => 'unanswered',
    });
    await f.service.migrate(session.id, target.id);
    expect(lastTurn).not.toHaveBeenCalled();
    expect(sent(launch)).toBeUndefined();
  });
});

describe('the bounded read of the last turn', () => {
  it('answers the read when it comes first and clears its timer', async () => {
    const cleared: unknown[] = [];
    const timers = {
      setTimeout: () => 'timer',
      clearTimeout: (handle: unknown) => cleared.push(handle),
    };
    await expect(boundedLastTurn(async () => 'unanswered', timers)).resolves.toBe('unanswered');
    expect(cleared).toEqual(['timer']);
  });

  it('is unknown when the read does not answer within the bound', async () => {
    let waited: number | null = null;
    const timers = {
      setTimeout: (fire: () => void, ms: number) => {
        waited = ms;
        fire();
        return 'timer';
      },
      clearTimeout: () => {},
    };
    await expect(boundedLastTurn(() => new Promise(() => {}), timers)).resolves.toBe('unknown');
    expect(waited).toBe(LAST_TURN_WAIT_MS);
    expect(LAST_TURN_WAIT_MS).toBe(2000);
  });

  it('is unknown when the read fails', async () => {
    await expect(
      boundedLastTurn(async () => {
        throw new Error('gone');
      }),
    ).resolves.toBe('unknown');
  });
});
