import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * K2 (F3 of the continuity fixes) through the session service: a switch's
 * target that ends before it was first ready is a failed switch, its continue
 * message is kept once (migration 057) and the next explicit Resume sends it.
 * Every other launch of the session drops it, and it is consumed at the
 * launch's guard, before durable launch intent, so a lost reply never sends
 * it twice. The launcher is a stand-in that runs the guard as the real one does.
 */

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
  // Both accounts see the conversation, so a resume finds it.
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    hasConversation: async () => true,
  };
  // The real launcher runs the guard just before durable intent.
  const launch = vi.fn<Launch>(async (_id, _command, options) => {
    options?.beforeLaunch?.({} as never);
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
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  const notices: NoticeEvent[] = [];
  f.service.on('notice', (event: NoticeEvent) => notices.push(event));
  launch.mockClear();
  /** The target's agent ends, as the reconciler publishes it. */
  const exits = () => {
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
  };
  const kept = () => f.stores.sessions.pendingContinue(session.id);
  const sent = (call: number) => launch.mock.calls[call]![2]?.provider?.prompt;
  /** A switch to the target whose agent ends before it was ever ready. */
  const failSwitch = async (prompt: string | undefined = 'Continue.') => {
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, {
      ...(prompt === undefined ? {} : { prompt }),
      failed,
    });
    exits();
    return failed;
  };
  return { f, session, target, launch, notices, exits, kept, sent, failSwitch };
}

describe('a switch whose target does not start', () => {
  it('is reported once, keeps the message and tells the caller', async () => {
    const { f, session, target, launch, notices, kept, sent, failSwitch } = await setup();
    const failed = await failSwitch();
    expect(launch).toHaveBeenCalledOnce();
    expect(sent(0)).toBe('Continue.');
    expect(failed).toHaveBeenCalledOnce();
    expect(kept()).toBe('Continue.');
    expect(f.service.get(session.id)).toMatchObject({ status: 'exited', account_id: target.id });
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'The switch to account home did not start',
        session: session.id,
      }),
    ]);
    expect(notices[0]!.detail).toContain('“Fix the build”');
    expect(notices[0]!.detail).toMatch(/Continue on account \S+\.$/);
    // Nothing was launched again by itself.
    expect(launch).toHaveBeenCalledOnce();
    // The kept message is not on the session's wire shape.
    expect(JSON.stringify(f.service.get(session.id))).not.toContain('Continue.');
  });

  it('is quiet when the target was ready first', async () => {
    const { f, session, target, notices, kept } = await setup();
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    f.service.emit('status', {
      session: session.id,
      status: 'waiting_input',
      last_activity_at: null,
    });
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    expect(failed).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
    expect(kept()).toBeNull();
  });

  it('sends the kept message on the next explicit Resume only, once', async () => {
    const { f, session, launch, kept, sent, exits, failSwitch } = await setup();
    await failSwitch();
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(1)).toBe('Continue.');
    expect(kept()).toBeNull();
    exits();
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(2)).toBeUndefined();
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it('consumes the message before launch intent, so a lost reply never sends it again', async () => {
    const { f, session, launch, kept, sent, failSwitch } = await setup();
    await failSwitch();
    launch.mockImplementationOnce(async (_id, _command, options) => {
      options?.beforeLaunch?.({} as never);
      throw new Error('the reply was lost');
    });
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toThrow();
    expect(sent(1)).toBe('Continue.');
    expect(kept()).toBeNull();
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(2)).toBeUndefined();
  });

  it('keeps the message when the launch is refused before its guard', async () => {
    const { f, session, launch, kept, sent, failSwitch } = await setup();
    await failSwitch();
    launch.mockImplementationOnce(async () => {
      throw new Error('admission refused');
    });
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toThrow();
    expect(kept()).toBe('Continue.');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(2)).toBe('Continue.');
    expect(kept()).toBeNull();
  });

  it('is dropped by any other launch, by archiving and by a later switch', async () => {
    // A resume that is not the explicit one (boot auto-resume, say).
    const a = await setup();
    await a.failSwitch();
    await a.f.service.resume(a.session.id);
    expect(a.sent(1)).toBeUndefined();
    expect(a.kept()).toBeNull();
    // Archiving.
    const b = await setup();
    await b.failSwitch();
    await b.f.service.archive(b.session.id);
    expect(b.kept()).toBeNull();
    // A later switch back to the first account, with its own message or none.
    for (const prompt of ['Keep going.', undefined]) {
      const c = await setup();
      await c.failSwitch();
      await c.f.service.migrate(c.session.id, c.f.ids.account, () => true, {
        ...(prompt === undefined ? {} : { prompt }),
      });
      expect(c.sent(1)).toBe(prompt);
      expect(c.kept()).toBeNull();
    }
  });

  it('a later failed switch replaces the kept message, and one with none keeps nothing', async () => {
    const { f, session, target, kept, failSwitch } = await setup();
    await failSwitch();
    f.stores.sessions.setStatus(session.id, 'waiting_input');
    // Back to the first account, which also ends at once, with its own message.
    await f.service.migrate(session.id, f.ids.account, () => true, { prompt: 'Go on.' });
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    expect(kept()).toBe('Go on.');
    f.stores.sessions.setStatus(session.id, 'waiting_input');
    await f.service.migrate(session.id, target.id, () => true, {});
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    expect(kept()).toBeNull();
  });

  it('reports a new conversation at the start as a failed switch, keeping no message (F18)', async () => {
    const { f, session, target, notices, kept } = await setup();
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    // The reconciler's native switch: `--resume` started another conversation.
    f.service.emit('session-switched', {
      sourceSession: session.id,
      targetSession: '00000000-0000-4000-8000-0000000000ff',
      targetProject: f.ids.project,
      cause: 'resume',
      outcome: 'rebound',
    });
    expect(failed).toHaveBeenCalledOnce();
    expect(kept()).toBeNull();
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'The switch to account home started a new conversation',
        session: session.id,
      }),
    ]);
    expect(f.stores.events.list(session.id).map(({ type }) => type)).toContain('switch_failed');
  });
});
