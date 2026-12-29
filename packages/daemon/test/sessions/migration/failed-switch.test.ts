import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex, type LastTurnState } from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import type { AccountSwitchEvent, NoticeEvent } from '../../../src/sessions/service.js';
import { SWITCH_WATCH_WINDOW_MS } from '../../../src/sessions/migration/switch-watch.js';
import type { ConversationActivity } from '../../../src/sessions/migration/activity.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
} from '../../helpers/daemon-fixtures.js';

/**
 * K2 (F3 of the continuity fixes) through the session service: a switch's
 * target that ends before it was first ready is a failed switch, its continue
 * message is kept once (migration 057) and the next explicit Resume sends it.
 * Every other launch of the session drops it, and it is consumed after every
 * check that can refuse the launch, just before durable launch intent, so a
 * lost reply never sends it twice. The launcher is a stand-in that runs its
 * guard and then its pre-intent step, as the real one does. The transcript's
 * answer is injected: a message is kept only over an unchanged conversation.
 */

/** The selected runtime release the stand-in launcher hands its guard. */
const RELEASE = { protocol: { major: 1, minor: 3 } } as never;

const fixtures: ReturnType<typeof fixture>[] = [];
/** Every fixture's temporary home and repository, checked gone after the file. */
const made: string[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});
afterAll(() => {
  expect(made.filter((path) => existsSync(path))).toEqual([]);
});

type Launch = RuntimeLauncher['launch'];

/** Lets the switch watch's transcript answer arrive. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

async function setup(
  options: {
    activity?: ConversationActivity;
    adapter?: Partial<AgentAdapter>;
    lastTurn?: () => Promise<LastTurnState>;
  } = {},
) {
  const base = fakeAdapter();
  // Both accounts see the conversation, so a resume finds it.
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    hasConversation: async () => true,
    ...options.adapter,
  };
  // The real launcher runs the guard, its own checks, then the step just before intent.
  const launch = vi.fn<Launch>(async (_id, _command, launchOptions) => {
    launchOptions?.beforeLaunch?.(RELEASE);
    launchOptions?.beforeIntent?.();
  });
  const activity = options.activity ?? 'none';
  const f = fixture({
    adapter,
    runtimeLauncher: { launch } as unknown as RuntimeLauncher,
    conversationActivity: async () => activity,
    ...(options.lastTurn ? { lastTurn: options.lastTurn } : {}),
  });
  fixtures.push(f);
  made.push(f.paths.home, f.repoPath);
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
    await settled();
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

  // A reader of the database outside the daemon's turn (another connection,
  // as the owner tests and offline inspection read it) never sees the failure
  // half recorded: the `switch_failed` event, the kept message and the
  // caller's own record (automatic continue's attempt) commit together, and
  // the notice follows them. Observed at the event's record and at the notice.
  // The next case is the one exception: a caller record that cannot be written.
  it('records the failure, its kept message and the caller record in one commit', async () => {
    const { f, session, target } = await setup();
    const db = fixtureDatabase(f);
    // Automatic continue's claim, already settled as switched: its migration
    // returned before the target's agent ended.
    const row = { runtimeId: 'runtime-source', limitId: 'limit-1' };
    db.prepare(
      `INSERT INTO auto_continue_attempts
        (runtime_id, limit_id, session_id, target_account_id, outcome, decided_at)
       VALUES (?, ?, ?, ?, 'switched', ?)`,
    ).run(row.runtimeId, row.limitId, session.id, target.id, new Date().toISOString());
    const attempts = new AutoContinueStore(db);
    const reader = new Database(f.paths.dbFile, { readonly: true, fileMustExist: true });
    try {
      const seen: Array<{ at: string; event: boolean; outcome: string; kept: string | null }> = [];
      const look = (at: string) => {
        const event = reader
          .prepare(`SELECT 1 FROM events WHERE session_id = ? AND type = 'switch_failed'`)
          .get(session.id);
        const attempt = reader
          .prepare(`SELECT outcome FROM auto_continue_attempts WHERE runtime_id = ?`)
          .get(row.runtimeId) as { outcome: string };
        const kept = reader
          .prepare(`SELECT continue_pending FROM sessions WHERE id = ?`)
          .get(session.id) as { continue_pending: string | null };
        seen.push({ at, event: !!event, outcome: attempt.outcome, kept: kept.continue_pending });
      };
      f.stores.events.onRecord((id, type) => {
        if (id === session.id && type === 'switch_failed') look('record');
      });
      f.service.on('notice', () => look('notice'));
      await f.service.migrate(session.id, target.id, () => true, {
        prompt: 'Continue.',
        failed: () => attempts.fail(row),
      });
      f.stores.sessions.setStatus(session.id, 'exited');
      f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
      await settled();
      expect(seen.map(({ at }) => at)).toEqual(['record', 'notice']);
      // Each look saw the whole failure or none of it.
      for (const view of seen)
        expect(view, view.at).toEqual(
          view.event
            ? { at: view.at, event: true, outcome: 'failed', kept: 'Continue.' }
            : { at: view.at, event: false, outcome: 'switched', kept: null },
        );
      // The notice comes after the commit.
      expect(seen.at(-1)).toMatchObject({ at: 'notice', event: true });
    } finally {
      reader.close();
    }
  });

  // The one exception to the commit above, as SPEC says: when the caller's own
  // record cannot be written, that error is logged and the rest still commits,
  // so the event then sits beside an attempt still recorded as switched.
  it('logs a caller record that cannot be written and still records the failure', async () => {
    const { f, session, target, notices, kept } = await setup();
    const db = fixtureDatabase(f);
    const row = { runtimeId: 'runtime-source', limitId: 'limit-1' };
    db.prepare(
      `INSERT INTO auto_continue_attempts
        (runtime_id, limit_id, session_id, target_account_id, outcome, decided_at)
       VALUES (?, ?, ?, ?, 'switched', ?)`,
    ).run(row.runtimeId, row.limitId, session.id, target.id, new Date().toISOString());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reader = new Database(f.paths.dbFile, { readonly: true, fileMustExist: true });
    try {
      await f.service.migrate(session.id, target.id, () => true, {
        prompt: 'Continue.',
        failed: () => {
          throw new Error('the attempt could not be written');
        },
      });
      f.stores.sessions.setStatus(session.id, 'exited');
      f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
      await settled();
      const event = reader
        .prepare(`SELECT 1 FROM events WHERE session_id = ? AND type = 'switch_failed'`)
        .get(session.id);
      const attempt = reader
        .prepare(`SELECT outcome FROM auto_continue_attempts WHERE runtime_id = ?`)
        .get(row.runtimeId) as { outcome: string };
      expect(event).toBeTruthy();
      expect(attempt.outcome).toBe('switched');
      expect(kept()).toBe('Continue.');
      expect(notices).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`recording the failed switch of ${session.id} failed`),
      );
    } finally {
      reader.close();
      warn.mockRestore();
    }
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

  // K5: Claude writes the kept message after this Resume's own `resumed`
  // marker, so the marker names it by digest (never its text) for the chat to
  // fold. An ordinary Resume names nothing, so the owner's own message after
  // it still shows.
  it("records the kept message's digest on the Resume that sends it, and none on the next", async () => {
    const { f, session, exits, failSwitch } = await setup();
    await failSwitch('  Continue. ');
    await f.service.resume(session.id, { continuePending: true });
    exits();
    await f.service.resume(session.id, { continuePending: true });
    const resumed = f.stores.events.list(session.id).filter(({ type }) => type === 'resumed');
    expect(resumed).toHaveLength(2);
    expect(resumed[0]!.payload).toMatchObject({ prompt_sha256: sha256Hex('Continue.') });
    expect(resumed[1]!.payload).not.toHaveProperty('prompt_sha256');
    expect(JSON.stringify(resumed)).not.toContain('Continue.');
  });

  it('consumes the message before launch intent, so a lost reply never sends it again', async () => {
    const { f, session, launch, kept, sent, failSwitch } = await setup();
    await failSwitch();
    launch.mockImplementationOnce(async (_id, _command, options) => {
      options?.beforeLaunch?.(RELEASE);
      options?.beforeIntent?.();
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

  // K4: the switch by hand that the notice offers in place of Resume.
  it('sends the kept message once on a later switch by hand when the transcript cannot say', async () => {
    for (const lastTurn of [
      async (): Promise<LastTurnState> => 'unknown',
      async (): Promise<LastTurnState> => {
        throw new Error('unreadable');
      },
    ]) {
      const { f, session, launch, kept, sent, failSwitch } = await setup({ lastTurn });
      await failSwitch();
      expect(kept()).toBe('Continue.');
      // Continue on the first account, as the notice offers.
      await f.service.migrate(session.id, f.ids.account, () => true, {
        continueInterrupted: true,
      });
      expect(launch).toHaveBeenCalledTimes(2);
      expect(sent(1)).toBe('Continue.');
      expect(kept()).toBeNull();
      // Sent once: a Resume after it sends nothing.
      f.stores.sessions.setStatus(session.id, 'exited');
      await f.service.resume(session.id, { continuePending: true });
      expect(sent(2)).toBeUndefined();
    }
  });

  it('sends nothing on a later switch by hand after a turn that finished cleanly', async () => {
    const { f, session, kept, sent, failSwitch } = await setup({
      lastTurn: async () => 'settled',
    });
    await failSwitch();
    expect(kept()).toBe('Continue.');
    await f.service.migrate(session.id, f.ids.account, () => true, { continueInterrupted: true });
    expect(sent(1)).toBeUndefined();
    expect(kept()).toBeNull();
  });

  it('a later failed switch replaces the kept message, and one with none keeps nothing', async () => {
    const { f, session, target, kept, failSwitch } = await setup();
    await failSwitch();
    f.stores.sessions.setStatus(session.id, 'waiting_input');
    // Back to the first account, which also ends at once, with its own message.
    await f.service.migrate(session.id, f.ids.account, () => true, { prompt: 'Go on.' });
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await settled();
    expect(kept()).toBe('Go on.');
    f.stores.sessions.setStatus(session.id, 'waiting_input');
    await f.service.migrate(session.id, target.id, () => true, {});
    f.stores.sessions.setStatus(session.id, 'exited');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await settled();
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

  it('keeps no message when the conversation gained a record since the launch', async () => {
    const { f, session, kept, notices, failSwitch } = await setup({ activity: 'new' });
    const failed = await failSwitch();
    expect(failed).toHaveBeenCalledOnce();
    expect(kept()).toBeNull();
    expect(notices).toHaveLength(1);
    // The target wrote to the conversation, so it started: the title says it ended there.
    expect(notices[0]!.title).toBe('The chat ended on account home right after it started there');
    expect(notices[0]!.detail).toContain('The continue message is not kept');
    // The failure names the switch's chat marker, whose digest the page then drops (K4).
    const rows = f.stores.events.list(session.id);
    const marker = rows.find(({ type }) => type === 'migrated')!;
    expect(rows.find(({ type }) => type === 'switch_failed')!.payload).toMatchObject({
      migrated: marker.id,
    });
  });

  it('keeps the message when the launch is refused after its guard but before intent', async () => {
    const { f, session, launch, kept, sent, failSwitch } = await setup();
    await failSwitch();
    // The launcher's own checks (the conversation ref, the record size) refuse.
    launch.mockImplementationOnce(async (_id, _command, options) => {
      options?.beforeLaunch?.(RELEASE);
      throw new Error('Runtime launch conversation does not match its placement');
    });
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toThrow();
    expect(kept()).toBe('Continue.');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(2)).toBe('Continue.');
    expect(kept()).toBeNull();
  });

  it('keeps the message when the selected runtime cannot attach the conversation', async () => {
    let required: { major: number; minor: number } | null = null;
    const { f, session, kept, sent, failSwitch } = await setup({
      adapter: { resumeRuntimeProtocol: async () => required },
    });
    await failSwitch();
    required = { major: 1, minor: 9 };
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toMatchObject({
      code: 'runtime_provider_unsupported',
    });
    expect(kept()).toBe('Continue.');
    required = null;
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(1)).toBe('Continue.');
    expect(kept()).toBeNull();
  });

  it('refuses a Resume whose prompt was chosen before a message was kept, and the next sends it', async () => {
    const { f, session, launch, kept, sent, exits } = await setup();
    exits();
    // The switch watch keeps a message while this Resume is on its way.
    launch.mockImplementationOnce(async (_id, _command, options) => {
      f.stores.sessions.keepContinue(session.id, 'Continue.');
      options?.beforeLaunch?.(RELEASE);
      options?.beforeIntent?.();
    });
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toMatchObject({
      code: 'session_changed',
    });
    expect(sent(0)).toBeUndefined();
    expect(kept()).toBe('Continue.');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(1)).toBe('Continue.');
    expect(kept()).toBeNull();
  });

  it("follows the model fallback's second launch: one notice when it ends at once too", async () => {
    const { f, session, target, launch, notices, exits, kept, sent } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: null });
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    // The target refuses the model: the fallback clears it and launches once more.
    exits();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(sent(1)).toBeUndefined();
    expect(f.service.get(session.id).agent_model ?? null).toBeNull();
    expect(f.service.get(session.id).account_id).toBe(target.id);
    await settled();
    expect(failed).not.toHaveBeenCalled();
    // That launch ends at once too: the switch failed, said once.
    exits();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    await settled();
    expect(kept()).toBe('Continue.');
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'The switch to account home did not start',
        session: session.id,
      }),
    ]);
    expect(notices[0]!.detail).toContain('tried again without its stored model and effort');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("keeps no message when the model fallback's second launch is unconfirmed (K4)", async () => {
    const { f, session, target, launch, notices, exits, kept, sent } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: null });
    const failed = vi.fn();
    // The second launch records its intent, which selects its owner, and its
    // readiness is never confirmed: the owner may still come up.
    let recorded = false;
    const selectedOwner = f.stores.runtimes.selectedOwner.bind(f.stores.runtimes);
    vi.spyOn(f.stores.runtimes, 'selectedOwner').mockImplementation((id) =>
      recorded && id === session.id
        ? ({ runtime_id: 'r-second', state: 'prepared' } as ReturnType<typeof selectedOwner>)
        : selectedOwner(id),
    );
    launch.mockImplementation(async (_id, _command, options) => {
      options?.beforeLaunch?.(RELEASE);
      options?.beforeIntent?.();
      if (launch.mock.calls.length === 2) {
        recorded = true;
        throw new Error('runtime_launch_unconfirmed');
      }
    });
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    exits();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    await settled();
    expect(kept()).toBeNull();
    expect(notices).toEqual([
      expect.objectContaining({ title: 'The switch to account home may not have started' }),
    ]);
    expect(notices[0]!.detail).not.toContain('not running');
    // A later Resume sends nothing the owner did not ask for.
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id, { continuePending: true });
    expect(sent(2)).toBeUndefined();
  });

  // K4 review: the owner's own Resume is not the fallback's uncertain launch.
  it("says nothing over the owner's Resume that started before the fallback's launch", async () => {
    const { f, session, target, launch, notices, exits, kept } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: null });
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    exits();
    // The owner's Resume runs the session before the fallback's launch is
    // admitted, so that launch is refused before the launcher's guard.
    f.stores.sessions.setStatus(session.id, 'running');
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    await settled();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(kept()).toBeNull();
    expect(notices).toEqual([]);
  });

  describe("the switch's shown state across the model fallback (K4)", () => {
    /** Each status as a later listener (the gateway) sees it, with the switch shown. */
    async function watched(options: { exitDuringLaunch?: boolean } = {}) {
      const s = await setup();
      const { f, session, target, launch } = s;
      f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: null });
      const seen: Array<[string, string | undefined]> = [];
      f.service.on('status', (event: { session: string; status: string }) =>
        seen.push([event.status, f.service.accountSwitching(event.session)]),
      );
      const switches: AccountSwitchEvent[] = [];
      f.service.on('account-switch', (event: AccountSwitchEvent) => switches.push(event));
      if (options.exitDuringLaunch) {
        // An independent owner's launch publishes no `running` of its own.
        vi.spyOn(f.stores.runtimes, 'usesExternalTerminals').mockReturnValue(true);
        // The second launch's owner starts.
        launch.mockImplementation(async (_id, _command, launchOptions) => {
          launchOptions?.beforeLaunch?.(RELEASE);
          launchOptions?.beforeIntent?.();
          f.stores.sessions.setStatus(session.id, 'starting');
        });
        launch.mockImplementationOnce(async (_id, _command, launchOptions) => {
          launchOptions?.beforeLaunch?.(RELEASE);
          launchOptions?.beforeIntent?.();
          s.exits();
        });
      }
      const failed = vi.fn();
      await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
      return { ...s, seen, switches, failed };
    }
    const shown = (s: Awaited<ReturnType<typeof watched>>) =>
      s.f.service.get(s.session.id).account_switching;
    const ready = (s: Awaited<ReturnType<typeof watched>>) =>
      s.f.service.emit('status', {
        session: s.session.id,
        status: 'waiting_input',
        last_activity_at: null,
      });

    it('is kept from the first exit until the second launch is ready', async () => {
      const s = await watched();
      expect(shown(s)).toBeUndefined();
      s.exits();
      // The gateway sends the exit with the switch still shown.
      expect(s.seen.at(-1)).toEqual(['exited', 'waiting_input']);
      await vi.waitFor(() => expect(s.launch).toHaveBeenCalledTimes(2));
      expect(shown(s)).toBe('waiting_input');
      await settled();
      expect(shown(s)).toBe('waiting_input');
      ready(s);
      await vi.waitFor(() => expect(shown(s)).toBeUndefined());
      expect(s.switches.at(-1)).not.toHaveProperty('account_switching');
      // No status went out without the switch between the first exit and readiness.
      const between = s.seen.slice(
        s.seen.findIndex(([status]) => status === 'exited'),
        s.seen.findIndex(([status]) => status === 'waiting_input'),
      );
      expect(between.length).toBeGreaterThan(0);
      expect(between.every(([, switching]) => switching === 'waiting_input')).toBe(true);
    });

    it('is kept when the target ended during the switch itself', async () => {
      const s = await watched({ exitDuringLaunch: true });
      await vi.waitFor(() => expect(s.launch).toHaveBeenCalledTimes(2));
      expect(shown(s)).toBe('waiting_input');
      // The switch's own end was announced with the switch still shown.
      expect(s.switches.at(-1)).toMatchObject({ account_switching: 'waiting_input' });
      ready(s);
      await vi.waitFor(() => expect(shown(s)).toBeUndefined());
    });

    it('ends when the second launch also ends at once', async () => {
      const s = await watched();
      s.exits();
      await vi.waitFor(() => expect(s.launch).toHaveBeenCalledTimes(2));
      s.exits();
      await vi.waitFor(() => expect(s.failed).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(shown(s)).toBeUndefined());
      expect(s.switches.at(-1)).toMatchObject({ status: 'exited' });
      expect(s.switches.at(-1)).not.toHaveProperty('account_switching');
    });

    it('ends when the second launch is refused or unconfirmed', async () => {
      for (const afterIntent of [false, true]) {
        const s = await watched();
        s.launch.mockImplementationOnce(async (_id, _command, options) => {
          options?.beforeLaunch?.(RELEASE);
          if (afterIntent) options?.beforeIntent?.();
          throw new Error(afterIntent ? 'runtime_launch_unconfirmed' : 'admission refused');
        });
        s.exits();
        await vi.waitFor(() => expect(s.failed).toHaveBeenCalledOnce());
        await vi.waitFor(() => expect(shown(s), String(afterIntent)).toBeUndefined());
        expect(s.switches.at(-1)).not.toHaveProperty('account_switching');
      }
    });

    // K4 review: a second launch that runs and never waits for input sends no
    // further event, so its window's timer ends the switch and announces it.
    it('ends and is announced at the window when the second launch runs and stays quiet', async () => {
      const s = await watched();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        s.exits();
        await vi.waitFor(() => expect(s.launch).toHaveBeenCalledTimes(2));
        await settled();
        s.f.stores.sessions.setStatus(s.session.id, 'running');
        s.f.service.emit('status', {
          session: s.session.id,
          status: 'running',
          last_activity_at: null,
        });
        expect(shown(s)).toBe('waiting_input');
        const announced = s.switches.length;
        vi.advanceTimersByTime(SWITCH_WATCH_WINDOW_MS + 1000);
        await settled();
        await settled();
        expect(s.switches.length).toBeGreaterThan(announced);
        expect(s.switches.at(-1)).toMatchObject({ status: 'running' });
        expect(s.switches.at(-1)).not.toHaveProperty('account_switching');
        expect(shown(s)).toBeUndefined();
        expect(s.f.service.switchWatched(s.session.id)).toBe(false);
        expect(s.failed).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends at once when the fallback does not launch again', async () => {
      // The stored choice changed meanwhile: the fallback leaves the exit alone,
      // and the switch watch reports the plain failed switch.
      const s = await watched();
      s.f.stores.sessions.setLaunchOptions(s.session.id, { model: 'opus', effort: null });
      s.exits();
      expect(s.seen.at(-1)).toEqual(['exited', undefined]);
      expect(shown(s)).toBeUndefined();
    });

    it('is not taken once the fallback window has passed', async () => {
      const s = await watched();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(Date.now() + SWITCH_WATCH_WINDOW_MS + 1000);
        s.exits();
        expect(s.seen.at(-1)).toEqual(['exited', undefined]);
        expect(shown(s)).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends when the session is archived, and at shutdown', async () => {
      const a = await watched();
      a.exits();
      await vi.waitFor(() => expect(a.launch).toHaveBeenCalledTimes(2));
      expect(shown(a)).toBe('waiting_input');
      await a.f.service.archive(a.session.id);
      await vi.waitFor(() => expect(a.f.service.accountSwitching(a.session.id)).toBeUndefined());

      const b = await watched();
      b.exits();
      await vi.waitFor(() => expect(b.launch).toHaveBeenCalledTimes(2));
      expect(shown(b)).toBe('waiting_input');
      b.f.service.beginShutdown();
      expect(b.f.service.accountSwitching(b.session.id)).toBeUndefined();
    });
  });

  it("says the model fallback's own notice once its second launch is ready", async () => {
    const { f, session, target, launch, notices, exits, kept } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: null });
    const failed = vi.fn();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Continue.', failed });
    exits();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    await settled();
    // Nothing is said before the second launch's verdict.
    expect(notices).toEqual([]);
    f.service.emit('status', {
      session: session.id,
      status: 'waiting_input',
      last_activity_at: null,
    });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]).toMatchObject({ title: 'Continued on the account default' });
    expect(failed).not.toHaveBeenCalled();
    expect(kept()).toBeNull();
  });
});
