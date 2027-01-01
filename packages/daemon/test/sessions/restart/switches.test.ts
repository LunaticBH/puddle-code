import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  transcriptActivity,
  type ConversationActivity,
} from '../../../src/sessions/migration/activity.js';
import { writeSwitchRecord } from '../../../src/sessions/migration/switch-record.js';
import { runBootPass } from '../../../src/sessions/restart/boot-pass.js';
import { settleSwitches, type SwitchSettleDeps } from '../../../src/sessions/restart/switches.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * Step 2 of the boot pass (account switching K26.6, K26.7, R4): a switch a
 * restart cut off continues once with its message, on the stored account, or
 * is cleared. Against a real database: the record is fork migration F16's
 * column, the claims are automatic continue's table.
 */

const REF = '11111111-2222-4333-8444-555555555555';
const MESSAGE = 'Continue where you left off.';
const BOOT = 'boot-now';

type Fixture = ReturnType<typeof setup>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    await f.reconciler.close();
    f.db.close();
  }
});

function setup() {
  const f = runtimeDatabase('interactive');
  const accounts = new AccountStore(f.db);
  const directory = join(f.home, 'target');
  mkdirSync(directory);
  const target = accounts.create({
    profile_id: f.profile.id,
    agent_type: 'runtime-test',
    label: 'target',
    config_dir: directory,
    skip_permissions_default: false,
  });
  const source = f.account!;
  const claims = new AutoContinueStore(f.db);
  f.sessions.setAgentSessionRef(f.session.id, REF);
  f.sessions.setStatus(f.session.id, 'exited');
  const runtime = f.binding.runtime_id;
  const state = (value: string) =>
    f.db.prepare('UPDATE runtime_bindings SET state = ? WHERE runtime_id = ?').run(value, runtime);
  state('exited');
  const resume = vi.fn(async (_id: string, _options?: unknown) => f.sessions.get(f.session.id));
  const notice = vi.fn((_id: string, _detail: string) => {});
  const fixture = {
    ...f,
    accounts,
    source,
    target,
    claims,
    runtime,
    state,
    resume,
    notice,
    /** The switch passed its point of no return: record and message, one transaction. */
    record(to = target.id, extra: { peer?: true; message?: string | undefined } = {}) {
      return writeSwitchRecord(
        f.sessions,
        f.session.id,
        {
          runtime,
          ref: REF,
          from: source.id,
          to,
          ...(extra.peer ? { peer: true as const } : {}),
        },
        'message' in extra ? extra.message : MESSAGE,
        new Date(Date.now() - 60_000),
      );
    },
    claim(ran = 1) {
      f.db
        .prepare(
          `INSERT INTO auto_continue_attempts
          (runtime_id, limit_id, session_id, target_account_id, outcome, decided_at, ran)
          VALUES (?, 'limit-1', ?, ?, 'switching', ?, ?)`,
        )
        .run(runtime, f.session.id, target.id, new Date().toISOString(), ran);
    },
    claimRow() {
      return f.db
        .prepare(`SELECT outcome, ran FROM auto_continue_attempts WHERE runtime_id = ?`)
        .get(runtime) as { outcome: string; ran: number | null } | undefined;
    },
    deps(overrides: Partial<SwitchSettleDeps> = {}): SwitchSettleDeps {
      return {
        sessions: f.sessions,
        runtimes: f.runtimes,
        events: f.events,
        claims,
        service: { resume } as unknown as SwitchSettleDeps['service'],
        autoResume: true,
        hostBootId: BOOT,
        launchBootId: () => BOOT,
        conversationActivity: async (): Promise<ConversationActivity> => 'none',
        notice,
        warn: () => {},
        stopWaitMs: 60,
        ...overrides,
      };
    },
    migratedMarkers() {
      return f.db
        .prepare(`SELECT payload FROM events WHERE session_id = ? AND type = 'migrated'`)
        .all(f.session.id) as Array<{ payload: string }>;
    },
  };
  open.push(fixture);
  return fixture;
}

describe('boot settlement of a cut-off switch (K26.6)', () => {
  it('continues a switch on the target once, with its marker, and settles its claim switched', async () => {
    const f = setup();
    f.claim();
    f.record();
    f.sessions.setAccountId(f.session.id, f.target.id);
    const touched = await settleSwitches(f.deps());
    expect(touched).toEqual(new Set([f.session.id]));
    expect(f.resume).toHaveBeenCalledTimes(1);
    expect(f.resume).toHaveBeenCalledWith(f.session.id, { continuePending: true, atBoot: true });
    expect(f.migratedMarkers()).toHaveLength(1);
    expect(JSON.parse(f.migratedMarkers()[0]!.payload)).toMatchObject({
      from_account: f.source.id,
      to_account: f.target.id,
    });
    expect(f.claimRow()).toEqual({ outcome: 'switched', ran: 1 });
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    // A second boot finds nothing to do.
    await settleSwitches(f.deps());
    expect(f.resume).toHaveBeenCalledTimes(1);
  });

  it('continues on the source when the account change never committed, and frees the guard', async () => {
    const f = setup();
    f.claim();
    f.record();
    await settleSwitches(f.deps());
    expect(f.resume).toHaveBeenCalledTimes(1);
    expect(f.migratedMarkers()).toHaveLength(0);
    expect(f.claimRow()).toEqual({ outcome: 'failed', ran: 0 });
  });

  it('only clears a switch whose target already recorded its launch intent', async () => {
    const f = setup();
    f.claim();
    f.record();
    f.runtimes.useLegacyTerminals(f.session.id);
    await settleSwitches(f.deps());
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
    expect(f.claimRow()).toEqual({ outcome: 'switched', ran: 1 });
  });

  it('gives up a switch whose owner is still live after the bound, never stopping it again', async () => {
    const f = setup();
    f.claim();
    f.record();
    f.state('running');
    await settleSwitches(f.deps());
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
    expect(f.claimRow()).toEqual({ outcome: 'failed', ran: 1 });
    expect(f.notice).toHaveBeenCalledTimes(1);
    // Second check, switches finding 8: the stop request stays and hides the
    // limit, so the notice says that no automatic continue follows and how to
    // clear it.
    expect(f.notice.mock.calls[0]![1]).toMatch(/limit will not be continued automatically/);
    expect(f.notice.mock.calls[0]![1]).toMatch(/Stop the session and resume it/);
  });

  it('continues a lost owner only under a changed kernel boot (K26.2)', async () => {
    const same = setup();
    same.record();
    same.state('interrupted');
    await settleSwitches(same.deps());
    expect(same.resume).not.toHaveBeenCalled();
    expect(same.sessions.pendingContinue(same.session.id)).toBeNull();

    const rebooted = setup();
    rebooted.record();
    rebooted.state('interrupted');
    await settleSwitches(rebooted.deps({ launchBootId: () => 'boot-before' }));
    expect(rebooted.resume).toHaveBeenCalledTimes(1);
  });

  it('sends nothing after the owner used the session', async () => {
    const event = setup();
    event.record();
    event.events.record(event.session.id, 'resumed', { was_interrupted: false });
    await settleSwitches(event.deps());
    expect(event.resume).not.toHaveBeenCalled();
    expect(event.sessions.pendingContinue(event.session.id)).toBeNull();

    const prompted = setup();
    prompted.record();
    prompted.db
      .prepare('UPDATE sessions SET last_prompt_at = ? WHERE id = ?')
      .run(new Date().toISOString(), prompted.session.id);
    await settleSwitches(prompted.deps());
    expect(prompted.resume).not.toHaveBeenCalled();

    const own = setup();
    own.record();
    // The switch's own events are not the owner's.
    own.events.record(own.session.id, 'killed');
    own.events.record(own.session.id, 'exited');
    await settleSwitches(own.deps());
    expect(own.resume).toHaveBeenCalledTimes(1);
  });

  it('refuses when the conversation moved on', async () => {
    const f = setup();
    f.record();
    await settleSwitches(f.deps({ conversationActivity: async () => 'new' }));
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
    expect(f.notice).not.toHaveBeenCalled();
  });

  // Second check, switches finding 3 (P3): a conversation Puddle cannot read,
  // as for every agent without a transcript, keeps the message for the
  // owner's Resume with one notice, and nothing is sent by itself (K26.23).
  it("keeps the message for the owner's Resume when the conversation cannot be read", async () => {
    const unread = transcriptActivity(
      {
        page: async () => {
          throw ApiError.conflict('transcript_unsupported', 'No transcript for this agent.');
        },
      },
      { turns: true },
    );
    for (const conversationActivity of [
      async (): Promise<ConversationActivity> => 'unknown',
      unread,
    ]) {
      const f = setup();
      f.claim();
      f.record();
      f.sessions.setAccountId(f.session.id, f.target.id);
      await settleSwitches(f.deps({ conversationActivity }));
      expect(f.resume).not.toHaveBeenCalled();
      expect(f.sessions.pendingContinue(f.session.id)).toBe(MESSAGE);
      expect(f.sessions.switchRecord(f.session.id)).toBeNull();
      expect(f.notice).toHaveBeenCalledTimes(1);
      expect(f.notice.mock.calls[0]![1]).toMatch(/Resume/);
      expect(f.claimRow()).toEqual({ outcome: 'switched', ran: 1 });
    }
  });

  it('refuses another conversation or account', async () => {
    const ref = setup();
    ref.record();
    ref.sessions.setAgentSessionRef(ref.session.id, '99999999-2222-4333-8444-555555555555');
    await settleSwitches(ref.deps());
    expect(ref.resume).not.toHaveBeenCalled();
  });

  // Second check, switches finding 2: a peer move cut off by a restart keeps
  // its note for the owner's Resume, with one notice, and is never continued.
  it("keeps a peer move's message for the owner's Resume, with one notice (K26.22)", async () => {
    for (const autoResume of [true, false]) {
      const f = setup();
      f.record(f.target.id, { peer: true });
      f.sessions.setAccountId(f.session.id, f.target.id);
      await settleSwitches(f.deps({ autoResume }));
      expect(f.resume).not.toHaveBeenCalled();
      expect(f.sessions.pendingContinue(f.session.id)).toBe(MESSAGE);
      expect(f.sessions.switchRecord(f.session.id)).toBeNull();
      expect(f.notice).toHaveBeenCalledTimes(1);
      expect(f.notice.mock.calls[0]![1]).toMatch(/Resume/);
      // A second boot says nothing more.
      await settleSwitches(f.deps({ autoResume }));
      expect(f.notice).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps the message for the owner's Resume with automatic resume off (K2)", async () => {
    const f = setup();
    f.claim();
    f.record();
    f.sessions.setAccountId(f.session.id, f.target.id);
    await settleSwitches(f.deps({ autoResume: false }));
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.sessions.pendingContinue(f.session.id)).toBe(MESSAGE);
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    expect(f.claimRow()).toEqual({ outcome: 'switched', ran: 1 });
  });

  it('gives each record one boot attempt: a refused launch keeps only the message', async () => {
    const f = setup();
    f.record();
    f.resume.mockRejectedValueOnce(new Error('refused'));
    await settleSwitches(f.deps());
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    expect(f.sessions.pendingContinue(f.session.id)).toBe(MESSAGE);
    await settleSwitches(f.deps());
    expect(f.resume).toHaveBeenCalledTimes(1);
  });
});

describe('boot settlement of claims without a record (K26.7)', () => {
  it('drops a claim that stopped nothing, so its limit is decided again', async () => {
    const f = setup();
    f.state('running');
    f.claim(0);
    await settleSwitches(f.deps());
    expect(f.claimRow()).toBeUndefined();
  });

  it('fails a claim whose stop was requested, keeping its guard mark', async () => {
    const f = setup();
    f.state('running');
    f.runtimes.requestStop(f.runtime, f.session.id, f.binding.active_segment_id!);
    f.state('exited');
    f.claim(1);
    await settleSwitches(f.deps());
    expect(f.claimRow()).toEqual({ outcome: 'failed', ran: 1 });
    expect(f.resume).not.toHaveBeenCalled();
  });

  it('settles switched once the target selected its owner', async () => {
    const f = setup();
    f.claim(1);
    f.runtimes.useLegacyTerminals(f.session.id);
    await settleSwitches(f.deps());
    expect(f.claimRow()).toEqual({ outcome: 'switched', ran: 1 });
  });
});

describe('the boot pass and settled switches', () => {
  it('leaves a settled session to step 0: no second launch from auto-resume', async () => {
    const f = setup();
    f.record();
    const resumed = await runBootPass({
      runtimes: f.runtimes,
      service: { resume: f.resume } as never,
      hostBootId: BOOT,
      autoResume: true,
      interrupted: [f.session.id],
      autoResumeIds: () => [f.session.id],
      settleSwitches: () => settleSwitches(f.deps()),
      warn: () => {},
    });
    expect(f.resume).toHaveBeenCalledTimes(1);
    expect(resumed).toEqual([]);
  });
});
