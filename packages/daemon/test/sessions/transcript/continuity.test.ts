import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type RuntimeEventPage,
  type RuntimeRetainedEvent,
  type RuntimeState,
  type RuntimeTerminal,
  type TranscriptEvent,
} from '@puddle/shared';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import type { RuntimeControls } from '../../../src/runtime/controller/controls.js';
import { migrateSessionAccount } from '../../../src/sessions/migration/service.js';
import type { MarkerFileSync } from '../../../src/sessions/onboarding.js';
import { followTranscriptContinuity } from '../../../src/sessions/transcript/continuity.js';
import {
  TranscriptFollowers,
  type FollowerEvent,
} from '../../../src/sessions/transcript/follower.js';
import { TranscriptService } from '../../../src/sessions/transcript/service.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * Continuity across switches (chat-mode C12, roadmap 3.4 and 3.5): `/clear`,
 * migration and compaction keep one readable history, and the live chat
 * learns of each switch, migration and resume as it is recorded. The native
 * switches go through the runtime reconciler fixture, so the events are the
 * ones a real switch records. Transcripts are synthetic. Facts R3 (`/clear`
 * leaves the old file unchanged), R4 (compaction stays in the same file) and
 * R21 (the resumed session appends to the same file) are not confirmed on a
 * real session, so these fixtures follow the documented shapes.
 */

const KEY = '-synthetic-continuity';
const linkable = process.platform !== 'win32';

let f: ReturnType<typeof runtimeDatabase>;
let storeDir: string;
let accounts: AccountStore;
let otherAccount: number;
let service: TranscriptService;
let followers: TranscriptFollowers;
let changes: EventEmitter;
let stopContinuity: () => void;
/** Times start well before now, so events recorded now fall after them. */
let clock: number;

const at = (step = 1000) => new Date((clock += step)).toISOString();

const terminal = (): RuntimeTerminal => ({
  term: 'agent',
  generation: randomUUID(),
  pid: 42,
  exit_code: null,
  cols: 80,
  rows: 24,
});

function page(events: RuntimeRetainedEvent[]): RuntimeEventPage {
  const through = events.at(-1)?.cursor ?? 0;
  return {
    events,
    through,
    more: false,
    gap: false,
    journal: { cursor: through, acknowledged: 0, lost_through: 0, persistence_pending: false },
  };
}

/** A conversation of `turns` question and answer pairs. */
function conversation(ref: string, turns: number, label: string): ClaudeTranscriptBuilder {
  const builder = new ClaudeTranscriptBuilder(ref);
  for (let turn = 0; turn < turns; turn += 1) {
    builder.user(`${label} question ${turn}`, { at: at() });
    builder.assistant([textBlock(`${label} answer ${turn}`)], { at: at() });
  }
  return builder;
}

const transcriptPath = (ref: string) => join(storeDir, `${ref}.jsonl`);

/** The account folder of a fixture account, with its project folder linked into the store. */
async function accountFolder(dir: string): Promise<void> {
  await mkdir(join(dir, 'projects'), { recursive: true });
  await symlink(storeDir, join(dir, 'projects', KEY), 'dir');
}

/** Follows a session as one WS subscription does, recording what it hears. */
function follow(sessionId: string) {
  const heard: FollowerEvent[] = [];
  const release = followers.acquire(sessionId, (event) => heard.push(event));
  expect(release).not.toBeNull();
  return { heard, release: release! };
}

const until = async (check: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

const settle = async (sessionId: string) => {
  await until(() => followers.get(sessionId)?.end !== null);
  await followers.get(sessionId)!.idle();
};

const markers = (events: readonly TranscriptEvent[]) =>
  events.map(({ id: _id, at: _at, ...event }) => event);

beforeEach(async () => {
  clock = Date.now() - 3_600_000;
  f = runtimeDatabase('interactive', 'claude-code');
  storeDir = join(f.paths.profilesDir, String(f.profile.id), 'sessions', 'claude-code', KEY);
  await mkdir(storeDir, { recursive: true });
  accounts = new AccountStore(f.db);
  otherAccount = accounts.create({
    profile_id: f.profile.id,
    agent_type: 'claude-code',
    label: 'second',
    config_dir: join(f.paths.profilesDir, String(f.profile.id), 'accounts', 'claude-code', 'b'),
    skip_permissions_default: false,
  }).id;
  if (linkable) {
    // Adoption's layout: both accounts' project folders link into one store.
    await accountFolder(f.account!.config_dir);
    await accountFolder(accounts.get(otherAccount).config_dir);
  }
  service = new TranscriptService({
    sessions: f.sessions,
    accounts,
    adapters: new AdapterRegistry([claudeCode]),
    events: f.events,
    profilesDir: f.paths.profilesDir,
    live: (id) => followers.get(id),
  });
  followers = new TranscriptFollowers({
    resolve: (id) => service.locate(id).catch(() => null),
    status: (id) => f.sessions.get(id).status,
  });
  changes = new EventEmitter();
  stopContinuity = followTranscriptContinuity({
    events: f.events,
    followers,
    changes: [changes],
    projectOf: (id) => {
      try {
        return f.sessions.get(id).project_id;
      } catch {
        return null;
      }
    },
  });
});

afterEach(async () => {
  stopContinuity();
  followers.dispose();
  await f.reconciler.close();
  f.db.close();
});

/** Binds the fixture session to `ref` through the reconciler, as an owner's first start does. */
function start(ref: string, main = terminal()) {
  const initial = { id: f.binding.runtime_id, start_cursor: 0, agent_session_ref: ref };
  const events: RuntimeRetainedEvent[] = [
    { t: 'terminal-created', cursor: 1, terminal: main },
    {
      t: 'native-lifecycle',
      cursor: 2,
      segment: initial,
      previous_segment_id: null,
      lifecycle: { event: 'session_start', agent_session_ref: ref, cwd: f.home, source: 'startup' },
    },
  ];
  f.reconciler.applyPage(f.binding.runtime_id, page(events));
  expect(f.sessions.get(f.session.id).agent_session_ref).toBe(ref);
  return { initial, events };
}

describe.skipIf(!linkable)('continuity across switches', () => {
  it('leaves switched_to on the old placement and switched_from on the new one after /clear', async () => {
    const first = randomUUID();
    const second = randomUUID();
    const old = conversation(first, 3, 'old');
    await old.write(transcriptPath(first));
    const { initial, events } = start(first);
    const followed = follow(f.session.id);
    await settle(f.session.id);
    const before = await service.page(f.session.id, {});
    expect(before.events).toEqual([]);
    const oldBytes = await readFile(transcriptPath(first));

    // `/clear`: the owner reports a new segment with a new ref (fact R3).
    const next = { id: randomUUID(), start_cursor: 3, agent_session_ref: second };
    f.reconciler.applyPage(
      f.binding.runtime_id,
      page([
        ...events,
        {
          t: 'native-lifecycle',
          cursor: 3,
          segment: next,
          previous_segment_id: initial.id,
          lifecycle: {
            event: 'session_start',
            agent_session_ref: second,
            cwd: f.home,
            source: 'clear',
          },
        },
      ]),
    );
    const target = f.runtimes.get(f.binding.runtime_id)!.active_session_id;
    expect(target).not.toBe(f.session.id);
    await conversation(second, 2, 'new').write(transcriptPath(second));

    // The old chat hears of the switch although its file did not grow, and
    // pulling from where it was shows the marker.
    await until(() => followed.heard.length > 0);
    expect(followed.heard.every((event) => event.type !== 'reset')).toBe(true);
    const pulled = await service.page(f.session.id, { after: before.newer! });
    expect(pulled.entries).toEqual([]);
    expect(markers(pulled.events)).toEqual([{ marker: 'switched_to', cause: 'clear' }]);

    // The old placement's last page ends with the marker, after every entry.
    const oldPage = await service.page(f.session.id, {});
    expect(oldPage.entries.map((entry) => entry.id)).toEqual(
      before.entries.map((entry) => entry.id),
    );
    expect(markers(oldPage.events)).toEqual([{ marker: 'switched_to', cause: 'clear' }]);
    expect(oldPage.events[0]!.at >= oldPage.entries.at(-1)!.at!).toBe(true);
    expect((await readFile(transcriptPath(first))).equals(oldBytes)).toBe(true);

    // The new placement's first page starts with where it came from, and holds only its own file.
    const newPage = await service.page(target, {});
    expect(newPage.agent_session_ref).toBe(second);
    expect(markers(newPage.events)).toEqual([{ marker: 'switched_from', cause: 'clear' }]);
    expect(newPage.entries.some((entry) => entry.kind === 'message')).toBe(true);
    expect(JSON.stringify(newPage.entries)).not.toContain('old question');
    followed.release();
  });

  it('shows one history with account_switch across a migration and keeps following after the socket closes', async () => {
    const ref = randomUUID();
    const builder = conversation(ref, 3, 'before');
    await builder.write(transcriptPath(ref));
    start(ref);
    const first = follow(f.session.id);
    await settle(f.session.id);
    const before = await service.page(f.session.id, {});

    // The migration's effects: the same placement moves to the other account,
    // which reads the same file through its own link, and `migrated` is recorded.
    f.sessions.setAccountId(f.session.id, otherAccount);
    f.events.record(f.session.id, 'migrated', {
      from_account: f.account!.id,
      to_account: otherAccount,
    });
    await until(() => first.heard.length > 0);
    await followers.get(f.session.id)!.idle();
    expect(first.heard.every((event) => event.type !== 'reset')).toBe(true);

    // Resume on the other account closes the socket (1012). The browser
    // subscribes again, and the resumed session appends to the same file (R21).
    first.release();
    expect(followers.get(f.session.id)).toBeUndefined();
    const second = follow(f.session.id);
    await settle(f.session.id);
    const lines = new ClaudeTranscriptBuilder(ref);
    clock = Math.max(clock, Date.now());
    lines.user('after question', { at: at() });
    lines.assistant([textBlock('after answer')], { at: at() });
    await appendFile(transcriptPath(ref), lines.jsonl());
    await until(() => second.heard.some((event) => event.type === 'changed'), 3000);
    expect(second.heard.every((event) => event.type !== 'reset')).toBe(true);

    // Pulling from the cursor made before the migration still works, and
    // carries the account switch though it happened before the new lines.
    const pulled = await service.page(f.session.id, { after: before.newer! });
    expect(pulled.entries.map((entry) => entry.kind)).toEqual(['message', 'message']);
    expect(markers(pulled.events)).toEqual([
      { marker: 'account_switch', from: 'fixture', to: 'second' },
    ]);

    // The newest page is one history: entries from both accounts and the marker between them.
    const whole = await service.page(f.session.id, {});
    const texts = JSON.stringify(whole.entries);
    expect(texts).toContain('before question 0');
    expect(texts).toContain('after answer');
    expect(markers(whole.events)).toEqual([
      { marker: 'account_switch', from: 'fixture', to: 'second' },
    ]);
    second.release();
  });

  it('marks a followed chat only after the real migration moved the account', async () => {
    const ref = randomUUID();
    await conversation(ref, 3, 'before').write(transcriptPath(ref));
    start(ref);
    f.sessions.setStatus(f.session.id, 'running');
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    const followed = follow(f.session.id);
    await settle(f.session.id);
    const before = await service.page(f.session.id, {});

    // The account each marking record sees as it is recorded.
    const seen: { type: string; account: number | null }[] = [];
    const stopSeeing = f.events.onRecord((sessionId, type) => {
      if (sessionId === f.session.id)
        seen.push({ type, account: f.sessions.get(sessionId).account_id });
    });
    const state = {
      identity: f.launch.identity,
      history: { current: { id: f.binding.active_segment_id, agent_session_ref: ref } },
      agent: { agent_session_ref: ref },
    } as RuntimeState;
    const heardAtResume: FollowerEvent[] = [];
    // A shim binary that is never run, and a target that shares the store.
    const adapter = { ...claudeCode, binary: '/bin/sh', hasConversation: async () => true };
    await migrateSessionAccount(
      {
        ...f,
        accounts,
        projects: new ProjectStore(f.db),
        adapters: new AdapterRegistry([adapter]),
        runtimeControls: {
          stop: async (
            _id: string,
            _authority: () => boolean,
            review?: (state: RuntimeState) => void | Promise<void>,
          ) => {
            await review?.(state);
            f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
              f.sessions.setStatus(f.session.id, 'exited'),
            );
          },
        } as unknown as RuntimeControls,
        onboarding: { watch: () => undefined } as unknown as MarkerFileSync,
      },
      f.session.id,
      otherAccount,
      () => true,
      {
        checkLoggedIn: async () => undefined,
        kill: async () => f.sessions.get(f.session.id),
        resume: async () => {
          // The resume runs on the target account, after `migrated` is recorded
          // (K3: the marker comes before the first record the target writes).
          expect(f.sessions.get(f.session.id).account_id).toBe(otherAccount);
          await new Promise((resolve) => setTimeout(resolve, 20));
          heardAtResume.push(...followed.heard);
        },
      },
    );
    stopSeeing();
    expect(heardAtResume).toEqual([{ type: 'marked' }]);
    expect(seen.filter(({ type }) => type === 'migrated')).toEqual([
      { type: 'migrated', account: otherAccount },
    ]);

    // The chat hears the marker, follows the file through the new account's
    // link without a reset, and its next pull carries the account switch.
    await until(() => followed.heard.some((event) => event.type === 'marked'));
    await followers.get(f.session.id)!.idle();
    expect(followed.heard.every((event) => event.type !== 'reset')).toBe(true);
    const pulled = await service.page(f.session.id, { after: before.newer! });
    expect(pulled.entries).toEqual([]);
    expect(markers(pulled.events)).toEqual([
      { marker: 'account_switch', from: 'fixture', to: 'second' },
    ]);
    followed.release();
  });

  it('keeps earlier history across a compaction in a resumed session', async () => {
    const ref = randomUUID();
    const builder = conversation(ref, 4, 'early');
    await builder.write(transcriptPath(ref));
    start(ref);
    f.events.record(f.session.id, 'resumed', { was_interrupted: false });
    clock = Math.max(clock, Date.now()) + 1000;
    const boundary = builder.lastUuid!;
    builder.system(
      'compact_boundary',
      { compactMetadata: { trigger: 'manual' }, logicalParentUuid: boundary },
      { parent: null, at: at() },
    );
    builder.user('synthetic summary', { extra: { isCompactSummary: true }, at: at() });
    for (let turn = 0; turn < 3; turn += 1) {
      builder.user(`late question ${turn}`, { at: at() });
      builder.assistant([textBlock(`late answer ${turn}`)], { at: at() });
    }
    await builder.write(transcriptPath(ref));

    const seen: string[] = [];
    const events = new Map<number, TranscriptEvent>();
    let current = await service.page(f.session.id, { limit: 3 });
    for (;;) {
      for (const entry of current.entries) expect(entry.branch).toBe(false);
      seen.unshift(...current.entries.map((entry) => entry.id));
      for (const event of current.events) events.set(event.id, event);
      if (current.older === null) break;
      current = await service.page(f.session.id, { before: current.older, limit: 3 });
    }
    expect(new Set(seen).size).toBe(seen.length);
    const whole = await service.page(f.session.id, { limit: 200 });
    expect(seen).toEqual(whole.entries.map((entry) => entry.id));
    expect(JSON.stringify(whole.entries)).toContain('early question 0');
    expect(whole.entries.some((entry) => entry.kind === 'marker')).toBe(true);
    expect(markers([...events.values()])).toEqual([{ marker: 'resumed' }]);
  });

  it('finds a transcript that appears later within a second when the project reports a change', async () => {
    const ref = randomUUID();
    start(ref);
    // Idle, so the first retry after a missing file comes 6 s later.
    f.sessions.setStatus(f.session.id, 'waiting_input');
    const followed = follow(f.session.id);
    // No file yet: the follower backs off, up to 30 s.
    await until(() => followers.get(f.session.id) !== undefined);
    await followers.get(f.session.id)!.idle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await conversation(ref, 1, 'late').write(transcriptPath(ref));
    changes.emit('sessions-changed', { projectIds: ['another-project'] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(followed.heard).toEqual([]);
    changes.emit('sessions-changed', { projectIds: [f.project.id] });
    await until(() => followed.heard.some((event) => event.type === 'changed'), 1500);
    followed.release();
  });

  it('tells a followed chat to pull when a switch failed, so its marker loses the digest (K4)', async () => {
    const ref = randomUUID();
    await conversation(ref, 1, 'quiet').write(transcriptPath(ref));
    start(ref);
    const followed = follow(f.session.id);
    await settle(f.session.id);
    f.events.record(f.session.id, 'switch_failed', { reason: 'exited_before_ready' });
    await until(() => followed.heard.some((event) => event.type === 'marked'));
    followed.release();
  });

  it('stops listening when it is stopped and ignores events of other kinds', async () => {
    const ref = randomUUID();
    await conversation(ref, 1, 'quiet').write(transcriptPath(ref));
    start(ref);
    const followed = follow(f.session.id);
    await settle(f.session.id);
    f.events.record(f.session.id, 'killed', {});
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(followed.heard).toEqual([]);
    stopContinuity();
    f.events.record(f.session.id, 'resumed', {});
    changes.emit('sessions-changed', { projectIds: [f.project.id] });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(followed.heard).toEqual([]);
    followed.release();
  });
});
