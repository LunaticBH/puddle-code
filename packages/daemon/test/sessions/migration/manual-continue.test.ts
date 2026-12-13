import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LastTurnState, RuntimeLimitSource, Session } from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import {
  boundedLastTurn,
  LAST_TURN_WAIT_MS,
  manualContinuePrompt,
} from '../../../src/sessions/migration/last-turn.js';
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
    /** The source of the owner's open limit, none when absent. */
    limit?: RuntimeLimitSource;
    template?: string;
  } = {},
) {
  const base = fakeAdapter();
  const adapter: AgentAdapter = { ...base, migrateSession: async () => {} };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  // With a limit and no transcript answer given, the transcript cannot say.
  const lastTurn = vi.fn(
    options.lastTurn ??
      (async (): Promise<LastTurnState> => (options.limit ? 'unknown' : 'settled')),
  );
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
    const source = options.limit;
    const get = f.stores.sessions.get.bind(f.stores.sessions);
    vi.spyOn(f.stores.sessions, 'get').mockImplementation((id: string): Session =>
      id === session.id ? { ...get(id), limit_reached_at: '2026-12-10T08:00:00.000Z' } : get(id),
    );
    vi.spyOn(f.stores.sessions, 'limitSource').mockImplementation((id: string) =>
      id === session.id ? source : null,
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
  it('sends the default message once at a hook or status-row limit the transcript cannot settle', async () => {
    for (const limit of ['hook', 'status_row'] as const) {
      const { f, session, target, launch, kill, lastTurn } = await setup({ limit });
      await f.service.migrate(session.id, target.id, () => true, manual);
      expect(kill).toHaveBeenCalledOnce();
      expect(launch).toHaveBeenCalledOnce();
      expect(sent(launch)).toBe('Continue.');
      // The transcript is read first and could not say, so the limit decides.
      expect(lastTurn).toHaveBeenCalledExactlyOnceWith(session.id);
      expect(f.service.get(session.id).account_id).toBe(target.id);
    }
  });

  it('sends nothing at a recorded limit when the last turn finished (K1 review)', async () => {
    for (const limit of ['hook', 'status_row', 'screen'] as const) {
      const { f, session, target, launch } = await setup({
        limit,
        lastTurn: async () => 'settled',
      });
      await f.service.migrate(session.id, target.id, () => true, manual);
      expect(launch).toHaveBeenCalledOnce();
      expect(sent(launch)).toBeUndefined();
    }
  });

  it('never lets a plain screen match decide (K1 review)', async () => {
    // A reply that quotes the limit banner leaves a screen row open over a
    // settled chat. An unreadable transcript then sends nothing either.
    const unknown = await setup({ limit: 'screen', lastTurn: async () => 'unknown' });
    await unknown.f.service.migrate(unknown.session.id, unknown.target.id, () => true, manual);
    expect(unknown.launch).toHaveBeenCalledOnce();
    expect(sent(unknown.launch)).toBeUndefined();
    // A real interruption is in the transcript, which decides.
    const open = await setup({ limit: 'screen', lastTurn: async () => 'unanswered' });
    await open.f.service.migrate(open.session.id, open.target.id, () => true, manual);
    expect(sent(open.launch)).toBe('Continue.');
  });

  // K15 (a decision for the owner, docs/acceptance/integration.md): a switch
  // by hand while a turn runs stops it and continues it on the other account,
  // as an interrupted turn is. Before K15 a running turn sent nothing.
  it('continues a running turn on the other account (K15)', async () => {
    for (const turn of ['unanswered', 'in_flight', 'unknown'] as const) {
      const { f, session, target, launch, kill, lastTurn } = await setup({
        lastTurn: async () => turn,
      });
      f.stores.sessions.setStatus(session.id, 'running');
      await f.service.migrate(session.id, target.id, () => true, manual);
      expect(lastTurn).toHaveBeenCalledExactlyOnceWith(session.id);
      expect(kill).toHaveBeenCalledOnce();
      expect(launch).toHaveBeenCalledOnce();
      expect(sent(launch)).toBe('Continue.');
      expect(f.service.get(session.id).account_id).toBe(target.id);
    }
  });

  it('sends nothing for a running status over a finished reply (K15)', async () => {
    // The transcript decides when it can: a status that stayed running after
    // the turn ended (an owner from before K15 after a Resume) never sends.
    const { f, session, target, launch } = await setup({ lastTurn: async () => 'settled' });
    f.stores.sessions.setStatus(session.id, 'running');
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(launch).toHaveBeenCalledOnce();
    expect(sent(launch)).toBeUndefined();
  });

  it('continues a tool call with no result whatever the status says (K15)', async () => {
    // On 2026-12-11 the status stayed waiting_input from the permission prompt
    // while the approved command ran. The transcript decides, not the status.
    for (const status of ['waiting_input', 'running', 'exited'] as const) {
      const { f, session, target, launch } = await setup({ lastTurn: async () => 'in_flight' });
      f.stores.sessions.setStatus(session.id, status);
      await f.service.migrate(session.id, target.id, () => true, manual);
      expect(sent(launch)).toBe('Continue.');
    }
  });

  it('sends nothing for a running turn when the message is blank, and refuses a bad one (K15)', async () => {
    const blank = await setup({ lastTurn: async () => 'in_flight', template: '  ' });
    blank.f.stores.sessions.setStatus(blank.session.id, 'running');
    await blank.f.service.migrate(blank.session.id, blank.target.id, () => true, manual);
    expect(blank.launch).toHaveBeenCalledOnce();
    expect(sent(blank.launch)).toBeUndefined();

    const bad = await setup({ lastTurn: async () => 'in_flight', template: '-p go' });
    bad.f.stores.sessions.setStatus(bad.session.id, 'running');
    await expect(
      bad.f.service.migrate(bad.session.id, bad.target.id, () => true, manual),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_continue_prompt' });
    expect(bad.kill).not.toHaveBeenCalled();
    expect(bad.launch).not.toHaveBeenCalled();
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
    const own = await setup({ limit: 'hook', template: 'Keep going.' });
    await own.f.service.migrate(own.session.id, own.target.id, () => true, manual);
    expect(sent(own.launch)).toBe('Keep going.');

    const blank = await setup({ limit: 'hook', template: '  ' });
    await blank.f.service.migrate(blank.session.id, blank.target.id, () => true, manual);
    expect(sent(blank.launch)).toBeUndefined();
  });

  it('reads a stored retired default as the default', async () => {
    const { f, session, target, launch } = await setup({
      limit: 'hook',
      template:
        'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.',
    });
    await f.service.migrate(session.id, target.id, () => true, manual);
    expect(sent(launch)).toBe('Continue.');
  });

  it('refuses a message that starts with a dash before stopping anything', async () => {
    const { f, session, target, launch, kill } = await setup({ limit: 'hook', template: '-p go' });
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
    const { f, session, target, launch } = await setup({ limit: 'hook' });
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

  it('records the digest of the message it sends on its marker, as an automatic switch does (K20)', async () => {
    // The chat folds the first user record after the marker whose text has
    // this digest into the marker. A switch by hand that sends nothing carries
    // none, so nothing folds after it.
    const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const marker = (f: ReturnType<typeof fixture>, id: string) =>
      f.stores.events.list(id).find(({ type }) => type === 'migrated')!.payload;
    const running = await setup({ lastTurn: async () => 'in_flight' });
    running.f.stores.sessions.setStatus(running.session.id, 'running');
    await running.f.service.migrate(running.session.id, running.target.id, () => true, manual);
    expect(sent(running.launch)).toBe('Continue.');
    expect(marker(running.f, running.session.id)).toEqual({
      from_account: running.f.ids.account,
      to_account: running.target.id,
      prompt_sha256: digest('Continue.'),
    });
    const settled = await setup({ lastTurn: async () => 'settled' });
    await settled.f.service.migrate(settled.session.id, settled.target.id, () => true, manual);
    expect(sent(settled.launch)).toBeUndefined();
    expect(marker(settled.f, settled.session.id)).toEqual({
      from_account: settled.f.ids.account,
      to_account: settled.target.id,
    });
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

describe('a last turn that does not answer within two seconds (K4)', () => {
  /** The prompt `manualContinuePrompt` chooses over a read that never answers. */
  async function overSlowRead(
    limit: RuntimeLimitSource | null,
    kept: string | null = null,
    status: Session['status'] = 'exited',
    turnIdle?: boolean,
  ) {
    const session = { id: 's', kind: 'agent', status, project_id: 'p' } as Session;
    const deps = {
      sessions: { get: () => session, limitSource: () => limit, pendingContinue: () => kept },
      projects: { get: () => ({ profile_id: 'profile' }) },
      profiles: { getSettings: () => ({}) },
      lastTurn: () => new Promise<LastTurnState>(() => {}),
      ...(turnIdle === undefined ? {} : { runtimeTurnIdle: () => turnIdle }),
    } as unknown as Parameters<typeof manualContinuePrompt>[0];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const prompt = manualContinuePrompt(deps, 's');
      await vi.advanceTimersByTimeAsync(LAST_TURN_WAIT_MS);
      return await prompt;
    } finally {
      vi.useRealTimers();
    }
  }

  it('sends the message at a hook or status-row limit', async () => {
    expect(await overSlowRead('hook')).toBe('Continue.');
    expect(await overSlowRead('status_row')).toBe('Continue.');
  });

  it('sends nothing at a plain screen match or with no open limit', async () => {
    expect(await overSlowRead('screen')).toBeUndefined();
    expect(await overSlowRead(null)).toBeUndefined();
  });

  it('sends the message over a continue message a failed switch kept', async () => {
    expect(await overSlowRead(null, 'Continue.')).toBe('Continue.');
  });

  it('sends the message while a turn runs (K15)', async () => {
    expect(await overSlowRead(null, null, 'running')).toBe('Continue.');
    expect(await overSlowRead(null, null, 'waiting_input')).toBeUndefined();
  });

  // K15 review: an owner started before 263ac2d2 can keep a stale `running`
  // over an agent idle at its prompt. When the page cannot say, the owner's own
  // word that its turn control is idle outweighs that status.
  it('sends nothing over a stale running status the owner reports idle (K15 review)', async () => {
    expect(await overSlowRead(null, null, 'running', true)).toBeUndefined();
    // No such word (no owner, no native turn events, a turn open) keeps the rule.
    expect(await overSlowRead(null, null, 'running', false)).toBe('Continue.');
    // Other evidence still sends.
    expect(await overSlowRead('hook', null, 'running', true)).toBe('Continue.');
    expect(await overSlowRead(null, 'Continue.', 'running', true)).toBe('Continue.');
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
