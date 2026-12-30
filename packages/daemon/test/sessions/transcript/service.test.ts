import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  TRANSCRIPT_PAGE_LIMITS,
  transcriptEntrySchema,
  transcriptPageSchema,
  type Account,
} from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeChatTranscript } from '../../../src/agents/claude-code/transcript/hooks.js';
import { codex } from '../../../src/agents/codex/index.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { EventStore } from '../../../src/db/stores/events.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  buildTranscriptPage,
  type TranscriptPage,
} from '../../../src/sessions/transcript/pages.js';
import {
  TRANSCRIPT_EVENT_TYPES,
  TranscriptService,
  TranscriptServiceError,
  type TranscriptSession,
  type TranscriptServiceDeps,
} from '../../../src/sessions/transcript/service.js';
import {
  TranscriptFollower,
  type FollowerTimers,
} from '../../../src/sessions/transcript/follower.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolResultBlock,
  toolUseBlock,
} from '../../helpers/claude-transcript.js';

/** Timers the test advances by hand, for the follower. */
class HandTimers implements FollowerTimers {
  current = 0;
  private next = 1;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();
  now(): number {
    return this.current;
  }
  set(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.tasks.set(id, { at: this.current + ms, fn });
    return id;
  }
  clear(handle: unknown): void {
    this.tasks.delete(handle as number);
  }
  advance(ms: number): void {
    this.current += ms;
    for (const [id, task] of [...this.tasks].sort((a, b) => a[1].at - b[1].at)) {
      if (task.at > this.current) continue;
      this.tasks.delete(id);
      task.fn();
    }
  }
}

const REF = '00000000-0000-4000-8000-0000000000c5';
const KEY = '-synthetic-project';
const SESSION = '11111111-1111-4111-8111-111111111111';
const CODEX_SESSION = '22222222-2222-4222-8222-222222222222';
const TERMINAL_SESSION = '33333333-3333-4333-8333-333333333333';
// A folder link needs no privilege on Windows as a junction. A file link does.
const DIR_LINK = process.platform === 'win32' ? 'junction' : 'dir';
const fileLinkable = process.platform !== 'win32';

let root: string;
let home: string;
let profilesDir: string;
let configDir: string;
let storeDir: string;
let db: ReturnType<typeof openDatabase>;
let events: EventStore;
let sessions: Map<string, TranscriptSession>;
let accounts: Map<number, Pick<Account, 'config_dir' | 'label'>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-transcript-service-'));
  home = join(root, 'home');
  profilesDir = join(home, 'profiles');
  configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  storeDir = join(profilesDir, 'p1', 'sessions', 'claude-code', KEY);
  await mkdir(join(configDir, 'projects'), { recursive: true });
  await mkdir(storeDir, { recursive: true });
  // Adoption's layout: the account's project folder links into the profile store.
  await symlink(storeDir, join(configDir, 'projects', KEY), DIR_LINK);
  db = openDatabase(join(root, 'puddle.db'));
  db.pragma('foreign_keys = OFF');
  events = new EventStore(db);
  sessions = new Map([
    [SESSION, session(SESSION, { account_id: 1 })],
    [CODEX_SESSION, session(CODEX_SESSION, { agent_type: 'codex', account_id: 1 })],
    [
      TERMINAL_SESSION,
      session(TERMINAL_SESSION, { kind: 'terminal', agent_type: null, account_id: null }),
    ],
  ]);
  accounts = new Map([
    [1, { config_dir: configDir, label: 'work' }],
    [2, { config_dir: join(profilesDir, 'p1', 'accounts', 'claude-code', 'home'), label: 'home' }],
  ]);
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

function session(id: string, fields: Partial<TranscriptSession> = {}): TranscriptSession {
  return {
    id,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_mode: 'interactive',
    account_id: 1,
    agent_session_ref: REF,
    ...fields,
  };
}

function deps(extra: Partial<TranscriptServiceDeps> = {}): TranscriptServiceDeps {
  return {
    sessions: {
      get: (id) => {
        const found = sessions.get(id);
        if (!found) throw ApiError.notFound('session', id);
        return found;
      },
    },
    accounts: {
      get: (id) => {
        const found = accounts.get(id);
        if (!found) throw ApiError.notFound('account', id);
        return found;
      },
    },
    adapters: new AdapterRegistry([claudeCode, codex]),
    events,
    profilesDir,
    ...extra,
  };
}

/** A conversation of `turns` user and assistant pairs, written into the profile store. */
async function writeTranscript(turns = 3, path = join(storeDir, `${REF}.jsonl`)) {
  const builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < turns; turn += 1) {
    builder.user(`question ${turn}`);
    builder.assistant([textBlock(`answer ${turn}`)]);
  }
  await builder.write(path);
  return builder;
}

/** An audit row with a chosen time, as the session service would have written it. */
function recordAt(sessionId: string, type: string, payload: unknown, at: string): void {
  db.prepare(`INSERT INTO events (session_id, type, payload, created_at) VALUES (?, ?, ?, ?)`).run(
    sessionId,
    type,
    JSON.stringify(payload),
    at,
  );
}

async function errorOf(promise: Promise<unknown>): Promise<TranscriptServiceError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(TranscriptServiceError);
  return error as TranscriptServiceError;
}

const deferred = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 5000 && !check(); tries += 1)
    await new Promise((resolve) => setTimeout(resolve, 2));
  expect(check()).toBe(true);
};

describe('TranscriptService', () => {
  it('returns the newest page of an agent session through the account link', async () => {
    await writeTranscript(3);
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.agent_session_ref).toBe(REF);
    expect(page.entries.map((entry) => entry.kind)).toEqual(Array(6).fill('message'));
    for (const entry of page.entries) transcriptEntrySchema.parse(entry);
    expect(page.events).toEqual([]);
    expect(page.conflict_copies).toEqual([]);
    expect(page.older).toBeNull();
  });

  it('pages older history with a before cursor', async () => {
    await writeTranscript(10);
    const service = new TranscriptService(deps());
    const newest = await service.page(SESSION, { limit: 4 });
    const older = await service.page(SESSION, { before: newest.older!, limit: 4 });
    expect(older.entries).toHaveLength(4);
    expect(older.entries.map((entry) => entry.id)).not.toContain(newest.entries[0]!.id);
  });

  it('refuses a session whose adapter cannot read transcripts', async () => {
    const service = new TranscriptService(deps());
    expect((await errorOf(service.page(CODEX_SESSION, {}))).code).toBe('transcript_unsupported');
    expect((await errorOf(service.page(TERMINAL_SESSION, {}))).code).toBe('transcript_unsupported');
    sessions.set(SESSION, session(SESSION, { agent_type: 'not-installed' }));
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_unsupported');
  });

  it('answers unavailable for a session with no conversation, account or file', async () => {
    const service = new TranscriptService(deps());
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_unavailable');
    await writeTranscript(1);
    sessions.set(SESSION, session(SESSION, { agent_session_ref: null }));
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_unavailable');
    sessions.set(SESSION, session(SESSION, { account_id: 99 }));
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_unavailable');
    sessions.set(SESSION, session(SESSION, { account_id: null }));
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_unavailable');
  });

  it('lets an unknown session id through as the store refuses it', async () => {
    const service = new TranscriptService(deps());
    await expect(service.page('44444444-4444-4444-8444-444444444444', {})).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('refuses a store link that points outside the profiles folder', async () => {
    const outside = join(root, 'outside', KEY);
    await mkdir(outside, { recursive: true });
    await writeTranscript(2, join(outside, `${REF}.jsonl`));
    await rm(join(configDir, 'projects', KEY));
    await symlink(outside, join(configDir, 'projects', KEY), DIR_LINK);
    const error = await errorOf(new TranscriptService(deps()).page(SESSION, {}));
    expect(error.code).toBe('transcript_unavailable');
    expect(error.message).not.toContain(root);
    // The follower's lookup applies the same guard.
    const located = await errorOf(new TranscriptService(deps()).locate(SESSION));
    expect(located.code).toBe('transcript_unavailable');
  });

  it('locates the checked transcript for the follower', async () => {
    await writeTranscript(1);
    const service = new TranscriptService(deps());
    const located = await service.locate(SESSION);
    const real = await realpath(join(storeDir, `${REF}.jsonl`));
    const info = await stat(real);
    expect(located.path).toBe(real);
    expect(located.identity).toEqual({ dev: info.dev, ino: info.ino });
    expect(located.ref).toBe(REF);
    expect(located.projector).toBe(claudeChatTranscript);
    expect((await errorOf(service.locate(CODEX_SESSION))).code).toBe('transcript_unsupported');
  });

  it.skipIf(!fileLinkable)(
    'refuses a transcript name that links to another file in the profile',
    async () => {
      const other = join(configDir, 'secret.json');
      await writeFile(other, '{"type":"user","note":"not a transcript"}\n');
      await symlink(other, join(storeDir, `${REF}.jsonl`), 'file');
      const error = await errorOf(new TranscriptService(deps()).page(SESSION, {}));
      expect(error.code).toBe('transcript_unavailable');
    },
  );

  it('maps a stale cursor and a malformed one to their own codes', async () => {
    await writeTranscript(6);
    const service = new TranscriptService(deps());
    const newest = await service.page(SESSION, { limit: 2 });
    await writeTranscript(1);
    expect((await errorOf(service.page(SESSION, { before: newest.older! }))).code).toBe(
      'transcript_cursor_stale',
    );
    expect((await errorOf(service.page(SESSION, { before: 'not-a-cursor' }))).code).toBe(
      'transcript_cursor_invalid',
    );
    expect((await errorOf(service.page(SESSION, { limit: 0 }))).code).toBe(
      'transcript_invalid_request',
    );
    expect(
      (await errorOf(service.page(SESSION, { before: newest.older!, after: newest.newer! }))).code,
    ).toBe('transcript_invalid_request');
  });

  it('places switch, migration and resume events with account labels and no ids', async () => {
    await writeTranscript(3);
    recordAt(
      SESSION,
      'native_switched_to',
      { cause: 'clear', source_session: CODEX_SESSION, conversation_id: 7 },
      '2026-12-06T10:00:02.500Z',
    );
    recordAt(SESSION, 'migrated', { from_account: 1, to_account: 2 }, '2026-12-06T10:00:03.500Z');
    recordAt(SESSION, 'resumed', { was_interrupted: true }, '2026-12-06T10:00:04.500Z');
    recordAt(
      SESSION,
      'native_switched_away',
      { cause: 'resume', target_session: CODEX_SESSION, conversation_id: 8 },
      '2026-12-06T10:00:05.500Z',
    );
    recordAt(SESSION, 'migrated', { from_account: 2, to_account: 42 }, '2026-12-06T10:00:06.000Z');
    recordAt(SESSION, 'killed', {}, '2026-12-06T10:00:06.500Z');
    recordAt(CODEX_SESSION, 'resumed', {}, '2026-12-06T10:00:04.000Z');

    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      { at: '2026-12-06T10:00:02.500Z', marker: 'switched_from', cause: 'clear' },
      { at: '2026-12-06T10:00:03.500Z', marker: 'account_switch', from: 'work', to: 'home' },
      { at: '2026-12-06T10:00:04.500Z', marker: 'resumed' },
      { at: '2026-12-06T10:00:05.500Z', marker: 'switched_to', cause: 'resume' },
      { at: '2026-12-06T10:00:06.000Z', marker: 'account_switch', from: 'home', to: null },
    ]);
    const text = JSON.stringify(page.events);
    expect(text).not.toContain(CODEX_SESSION);
    expect(text).not.toMatch(/_account|_session|conversation/);
    const ids = page.events.map((event) => event.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('shows peer start markers only to a query that asks with peers=1 (X12)', async () => {
    await writeTranscript(3);
    sessions.set(
      CODEX_SESSION,
      session(CODEX_SESSION, { agent_type: 'codex', account_id: 2, title: 'Review "it"' }),
    );
    sessions.set(SESSION, session(SESSION, { title: 'Main chat' }));
    recordAt(
      SESSION,
      'peer_started',
      { chat_id: CODEX_SESSION, account_id: 2, pattern: 'review', access: 'read', depth: 1 },
      '2026-12-06T10:00:02.500Z',
    );
    recordAt(SESSION, 'peer_started_by', { caller_id: CODEX_SESSION }, '2026-12-06T10:00:03.000Z');
    recordAt(SESSION, 'peer_started', { chat_id: 'gone' }, '2026-12-06T10:00:03.500Z');
    const service = new TranscriptService(deps());
    expect((await service.page(SESSION, {})).events).toEqual([]);
    const page = await service.page(SESSION, { peers: '1' });
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      {
        at: '2026-12-06T10:00:02.500Z',
        marker: 'peer_started',
        title: 'Review "it"',
        provider: 'codex',
        account: 'home',
      },
      { at: '2026-12-06T10:00:03.000Z', marker: 'peer_started_by', caller_title: 'Review "it"' },
      {
        at: '2026-12-06T10:00:03.500Z',
        marker: 'peer_started',
        title: null,
        provider: null,
        account: null,
      },
    ]);
    expect(JSON.stringify(page.events)).not.toContain(CODEX_SESSION);
  });

  it('shows move markers only to a query that asks with peers=2 (X16)', async () => {
    await writeTranscript(3);
    const move = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10';
    sessions.set(CODEX_SESSION, session(CODEX_SESSION, { agent_type: 'codex', title: 'Next' }));
    recordAt(
      SESSION,
      'peer_move_scheduled',
      { move_id: move, kind: 'hand_over', account_id: 2, stops_source: true },
      '2026-12-06T10:00:02.500Z',
    );
    recordAt(
      SESSION,
      'peer_move_done',
      {
        move_id: move,
        status: 'failed',
        error_code: 'stop_uncertain',
        new_chat_id: CODEX_SESSION,
        kind: 'hand_over',
        account_id: 2,
        stops_source: true,
      },
      '2026-12-06T10:00:03.000Z',
    );
    // A malformed record shows nothing rather than a marker with no move.
    recordAt(SESSION, 'peer_move_done', { status: 'done' }, '2026-12-06T10:00:03.500Z');
    const service = new TranscriptService(deps());
    expect((await service.page(SESSION, {})).events).toEqual([]);
    expect((await service.page(SESSION, { peers: '1' })).events).toEqual([]);
    const page = await service.page(SESSION, { peers: '2' });
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      {
        at: '2026-12-06T10:00:02.500Z',
        marker: 'peer_move',
        move_id: move,
        move_kind: 'hand_over',
        status: 'pending',
        stops_source: true,
        account: 'home',
        error: null,
        new_chat_title: null,
      },
      {
        at: '2026-12-06T10:00:03.000Z',
        marker: 'peer_move',
        move_id: move,
        move_kind: 'hand_over',
        status: 'failed',
        stops_source: true,
        account: 'home',
        error: 'stop_uncertain',
        new_chat_title: 'Next',
      },
    ]);
    expect(JSON.stringify(page.events)).not.toContain(CODEX_SESSION);
  });

  it('gives an account switch the digest of its continue message and drops a withdrawn one (K3)', async () => {
    await writeTranscript(3);
    const digest = 'a'.repeat(64);
    recordAt(
      SESSION,
      'migrated',
      { from_account: 1, to_account: 2, prompt_sha256: digest },
      '2026-12-06T10:00:02.500Z',
    );
    recordAt(
      SESSION,
      'migrated',
      { from_account: 2, to_account: 1, prompt_sha256: 'not a digest' },
      '2026-12-06T10:00:03.500Z',
    );
    recordAt(SESSION, 'migrated', { from_account: 1, to_account: 2 }, '2026-12-06T10:00:04.000Z');
    const withdrawn = events
      .list(SESSION)
      .filter(({ type }) => type === 'migrated')
      .at(-1)!.id;
    recordAt(SESSION, 'migration_withdrawn', { migrated: withdrawn }, '2026-12-06T10:00:04.500Z');
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      {
        at: '2026-12-06T10:00:02.500Z',
        marker: 'account_switch',
        from: 'work',
        to: 'home',
        continue_sha256: digest,
      },
      { at: '2026-12-06T10:00:03.500Z', marker: 'account_switch', from: 'home', to: 'work' },
    ]);
  });

  it('gives a Resume that sent a kept continue message its digest, and no other Resume (K5)', async () => {
    await writeTranscript(3);
    const digest = 'd'.repeat(64);
    recordAt(
      SESSION,
      'resumed',
      { was_interrupted: false, skip_permissions: false, prompt_sha256: digest },
      '2026-12-06T10:00:02.500Z',
    );
    recordAt(
      SESSION,
      'resumed',
      { was_interrupted: false, prompt_sha256: 'Continue.' },
      '2026-12-06T10:00:03.500Z',
    );
    recordAt(SESSION, 'resumed', { was_interrupted: true }, '2026-12-06T10:00:04.000Z');
    recordAt(SESSION, 'resumed', null, '2026-12-06T10:00:04.500Z');
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      { at: '2026-12-06T10:00:02.500Z', marker: 'resumed', continue_sha256: digest },
      { at: '2026-12-06T10:00:03.500Z', marker: 'resumed' },
      { at: '2026-12-06T10:00:04.000Z', marker: 'resumed' },
      { at: '2026-12-06T10:00:04.500Z', marker: 'resumed' },
    ]);
    expect(JSON.stringify(page.events)).not.toContain('Continue.');
  });

  it('drops the digest from an account switch a failed switch names, keeping its marker (K4)', async () => {
    await writeTranscript(3);
    const digest = 'b'.repeat(64);
    recordAt(
      SESSION,
      'migrated',
      { from_account: 1, to_account: 2, prompt_sha256: digest },
      '2026-12-06T10:00:02.000Z',
    );
    const failed = events
      .list(SESSION)
      .filter(({ type }) => type === 'migrated')
      .at(-1)!.id;
    recordAt(
      SESSION,
      'migrated',
      { from_account: 2, to_account: 1, prompt_sha256: digest },
      '2026-12-06T10:00:03.000Z',
    );
    // The target ended before it was ready: the failure names the first marker.
    recordAt(
      SESSION,
      'switch_failed',
      { reason: 'exited_before_ready', migrated: failed, kept_message: false },
      '2026-12-06T10:00:02.500Z',
    );
    // Malformed failures name nothing, and never drop every digest.
    recordAt(SESSION, 'switch_failed', { migrated: 'x' }, '2026-12-06T10:00:03.200Z');
    recordAt(SESSION, 'switch_failed', {}, '2026-12-06T10:00:03.300Z');
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events.map(({ id: _id, ...event }) => event)).toEqual([
      { at: '2026-12-06T10:00:02.000Z', marker: 'account_switch', from: 'work', to: 'home' },
      {
        at: '2026-12-06T10:00:03.000Z',
        marker: 'account_switch',
        from: 'home',
        to: 'work',
        continue_sha256: digest,
      },
    ]);
  });

  it('keeps the newest fifty events beside a failed switch (K4)', async () => {
    await writeTranscript(2);
    const at = (index: number) =>
      new Date(Date.parse('2026-12-06T11:00:00.000Z') + index * 1000).toISOString();
    for (let index = 0; index < 60; index += 1) recordAt(SESSION, 'resumed', {}, at(index));
    recordAt(
      SESSION,
      'migrated',
      { from_account: 1, to_account: 2, prompt_sha256: 'c'.repeat(64) },
      at(60),
    );
    const failed = events
      .list(SESSION)
      .filter(({ type }) => type === 'migrated')
      .at(-1)!.id;
    recordAt(SESSION, 'switch_failed', { migrated: failed }, at(61));
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events).toHaveLength(50);
    expect(page.events.at(-1)).toMatchObject({ at: at(60), marker: 'account_switch' });
    expect(page.events.at(-1)).not.toHaveProperty('continue_sha256');
  });

  it('keeps events older than an earlier page off the newest page', async () => {
    await writeTranscript(10);
    recordAt(SESSION, 'resumed', {}, '2026-12-06T10:00:01.500Z');
    recordAt(SESSION, 'resumed', {}, '2026-12-06T10:00:19.500Z');
    const service = new TranscriptService(deps());
    const newest = await service.page(SESSION, { limit: 4 });
    expect(newest.events.map((event) => event.at)).toEqual(['2026-12-06T10:00:19.500Z']);
    let older: TranscriptPage & { events: { at: string }[] } = newest;
    const seen = new Set<string>();
    while (older.older) {
      older = await service.page(SESSION, { before: older.older, limit: 4 });
      for (const event of older.events) seen.add(event.at);
    }
    expect(seen.has('2026-12-06T10:00:01.500Z')).toBe(true);
  });

  it('keeps the newest fifty events on the newest page', async () => {
    await writeTranscript(2);
    for (let index = 0; index < 60; index += 1)
      recordAt(
        SESSION,
        'resumed',
        {},
        new Date(Date.parse('2026-12-06T11:00:00.000Z') + index * 1000).toISOString(),
      );
    const page = await new TranscriptService(deps()).page(SESSION, {});
    expect(page.events).toHaveLength(50);
    expect(page.events[0]!.at).toBe('2026-12-06T11:00:10.000Z');
    expect(page.events.at(-1)!.at).toBe('2026-12-06T11:00:59.000Z');
  });

  it('keeps the newest fifty events when a withdrawn switch sits among them (K3)', async () => {
    await writeTranscript(2);
    const at = (index: number) =>
      new Date(Date.parse('2026-12-06T11:00:00.000Z') + index * 1000).toISOString();
    for (let index = 0; index < 60; index += 1) recordAt(SESSION, 'resumed', {}, at(index));
    recordAt(SESSION, 'migrated', { from_account: 1, to_account: 2 }, at(60));
    const withdrawn = events
      .list(SESSION)
      .filter(({ type }) => type === 'migrated')
      .at(-1)!.id;
    recordAt(SESSION, 'migration_withdrawn', { migrated: withdrawn }, at(61));
    const page = await new TranscriptService(deps()).page(SESSION, {});
    // A page with fifty events lists every newer one, so the browser can tell
    // a withdrawn marker from one that is only older than the page.
    expect(page.events).toHaveLength(50);
    expect(page.events[0]!.at).toBe(at(10));
    expect(page.events.at(-1)!.at).toBe(at(59));
  });

  it('keeps all fifty events and eight copies beside a page that fills its entry budget', async () => {
    const builder = new ClaudeTranscriptBuilder(REF);
    for (let index = 0; index < 30; index += 1) builder.user(`${index} ${'y'.repeat(56 * 1024)}`);
    await builder.write(join(storeDir, `${REF}.jsonl`));
    // Labels of control characters and lone surrogates escape to six bytes each.
    accounts.set(3, { config_dir: configDir, label: '\u0001'.repeat(64) });
    for (let index = 0; index < 60; index += 1)
      recordAt(
        SESSION,
        'migrated',
        { from_account: 3, to_account: 3 },
        new Date(Date.parse('2026-12-06T11:00:00.000Z') + index * 1000).toISOString(),
      );
    const wide: AgentAdapter = {
      ...claudeCode,
      id: 'wide-agent',
      chatTranscript: {
        ...claudeChatTranscript,
        conflictCopyLabel: (entry) => {
          const match = /\.c([0-9])\.conflict$/.exec(entry);
          return match ? `${'\ud800'.repeat(70)}${match[1]}` : null;
        },
      },
    };
    for (let index = 0; index < 8; index += 1)
      await writeFile(join(storeDir, `${REF}.jsonl.c${index}.conflict`), '');
    sessions.set(SESSION, session(SESSION, { agent_type: 'wide-agent' }));
    const service = new TranscriptService(
      deps({ adapters: new AdapterRegistry([claudeCode, wide]) }),
    );
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

    const newest = await service.page(SESSION, {});
    expect(newest.entries.length).toBeGreaterThan(1);
    expect(newest.older).not.toBeNull();
    expect(newest.events).toHaveLength(50);
    expect(newest.conflict_copies).toHaveLength(8);
    expect(newest.conflict_copies_truncated).toBe(false);
    expect(bytes(newest)).toBeLessThanOrEqual(256 * 1024);

    // An older page keeps the oldest fifty of its window, and none is trimmed for size.
    const older = await service.page(SESSION, { before: newest.older! });
    expect(older.tail).toBeNull();
    expect(older.events).toHaveLength(50);
    expect(older.events.at(-1)!.at).toBe('2026-12-06T11:00:49.000Z');
    expect(bytes(older)).toBeLessThanOrEqual(256 * 1024);
  });

  it('leaves out a conflict copy label the shared schema would refuse', async () => {
    await writeTranscript(2);
    const odd: AgentAdapter = {
      ...claudeCode,
      id: 'odd-agent',
      chatTranscript: {
        ...claudeChatTranscript,
        conflictCopyLabel: (entry) =>
          entry.endsWith('.a.conflict')
            ? 'home'
            : entry.endsWith('.b.conflict')
              ? 'bad\u0001label'
              : entry.endsWith('.c.conflict')
                ? 'l'.repeat(TRANSCRIPT_PAGE_LIMITS.conflictLabelChars + 1)
                : entry.endsWith('.d.conflict')
                  ? 'a label with spaces'
                  : null,
      },
    };
    for (const tag of ['a', 'b', 'c', 'd'])
      await writeFile(join(storeDir, `${REF}.jsonl.${tag}.conflict`), '');
    sessions.set(SESSION, session(SESSION, { agent_type: 'odd-agent' }));
    const page = await new TranscriptService(
      deps({ adapters: new AdapterRegistry([claudeCode, odd]) }),
    ).page(SESSION, {});
    expect(page.conflict_copies).toEqual(['a label with spaces', 'home']);
    expect(transcriptPageSchema.safeParse(page).success).toBe(true);
  });

  it('lists conflict copies beside the transcript on the newest page only', async () => {
    await writeTranscript(6);
    await writeFile(join(storeDir, `${REF}.jsonl.home.conflict`), '{}\n');
    await writeFile(join(storeDir, `${REF}.jsonl.home-2.conflict`), '{}\n');
    await writeFile(join(storeDir, `00000000-0000-4000-8000-000000000999.jsonl.x.conflict`), '');
    await writeFile(join(storeDir, `${REF}.jsonl.bad tag.conflict`), '');
    const service = new TranscriptService(deps());
    const newest = await service.page(SESSION, { limit: 2 });
    expect(newest.conflict_copies).toEqual(['home', 'home-2']);
    const older = await service.page(SESSION, { before: newest.older!, limit: 2 });
    expect(older.conflict_copies).toEqual([]);
  });

  it('lists a long label with its suffix and says when the list was cut', async () => {
    await writeTranscript(2);
    const long = 'a'.repeat(64);
    await writeFile(join(storeDir, `${REF}.jsonl.${long}-2.conflict`), '');
    const service = new TranscriptService(deps());
    const one = await service.page(SESSION, {});
    expect(one.conflict_copies).toEqual([`${long}-2`]);
    expect(one.conflict_copies_truncated).toBe(false);
    for (let index = 0; index < 9; index += 1)
      await writeFile(join(storeDir, `${REF}.jsonl.copy${index}.conflict`), '');
    const many = await service.page(SESSION, {});
    expect(many.conflict_copies).toHaveLength(8);
    expect(many.conflict_copies_truncated).toBe(true);
  });

  it('takes the transcript and conflict copy names from the adapter', async () => {
    // An agent that names its files unlike Claude: `rollout-<ref>.jsonl`.
    const name = (ref: string) => `rollout-${ref}.jsonl`;
    const other: AgentAdapter = {
      ...claudeCode,
      id: 'other-agent',
      chatTranscript: {
        ...claudeChatTranscript,
        locate: async (ref, account) => join(account.config_dir, 'projects', KEY, name(ref)),
        transcriptName: name,
        conflictCopyLabel: (entry, ref) =>
          entry.startsWith(`${name(ref)}~`) ? entry.slice(name(ref).length + 1) : null,
      },
    };
    sessions.set(SESSION, session(SESSION, { agent_type: 'other-agent' }));
    await writeTranscript(2, join(storeDir, name(REF)));
    await writeFile(join(storeDir, `${name(REF)}~home`), '');
    await writeFile(join(storeDir, `${REF}.jsonl.work.conflict`), '');
    const service = new TranscriptService(
      deps({ adapters: new AdapterRegistry([claudeCode, other]) }),
    );
    const page = await service.page(SESSION, {});
    expect(page.entries).toHaveLength(4);
    expect(page.conflict_copies).toEqual(['home']);
  });

  it('takes the subagent file and its name from the adapter (C18)', async () => {
    // An agent that keeps subagents as `helpers/<id>.log` beside the transcript.
    const other: AgentAdapter = {
      ...claudeCode,
      id: 'other-agent',
      chatTranscript: {
        ...claudeChatTranscript,
        subagentPath: (transcript, agent) => join(dirname(transcript), 'helpers', `${agent}.log`),
        subagentName: (agent) => `${agent}.log`,
      },
    };
    sessions.set(SESSION, session(SESSION, { agent_type: 'other-agent' }));
    await writeTranscript(1);
    await mkdir(join(storeDir, 'helpers'));
    await writeTranscript(2, join(storeDir, 'helpers', 'abc1.log'));
    // Claude's own layout is not consulted for this agent.
    await mkdir(join(storeDir, REF, 'subagents'), { recursive: true });
    await writeTranscript(3, join(storeDir, REF, 'subagents', 'agent-abc1.jsonl'));
    const service = new TranscriptService(
      deps({ adapters: new AdapterRegistry([claudeCode, other]) }),
    );
    const page = await service.page(SESSION, { agent: 'abc1' });
    expect(page.entries).toHaveLength(4);
    expect(page.events).toEqual([]);
    expect((await errorOf(service.page(SESSION, { agent: 'abc2' }))).code).toBe(
      'transcript_unavailable',
    );
    expect((await errorOf(service.page(SESSION, { agent: 'ABC1' }))).code).toBe(
      'transcript_invalid_request',
    );
  });

  it('never answers a subagent page from the follower ring', async () => {
    await writeTranscript(1);
    await mkdir(join(storeDir, REF, 'subagents'), { recursive: true });
    await writeTranscript(2, join(storeDir, REF, 'subagents', 'agent-abc1.jsonl'));
    let asked = 0;
    const service = new TranscriptService(
      deps({
        live: () => ({
          page: async () => {
            asked += 1;
            return null;
          },
        }),
      }),
    );
    const first = await service.page(SESSION, { agent: 'abc1' });
    await service.page(SESSION, { agent: 'abc1', after: first.newer! });
    expect(asked).toBe(0);
  });

  it('answers unavailable with fixed wording when the page builder throws', async () => {
    await writeTranscript(1);
    const build: typeof buildTranscriptPage = async () => {
      throw new RangeError('secret content from the transcript');
    };
    const error = await errorOf(new TranscriptService(deps({ build })).page(SESSION, {}));
    expect(error.code).toBe('transcript_unavailable');
    expect(error.message).not.toContain('secret');
  });

  it('runs four builds at once, queues thirty-two and refuses the next', async () => {
    await writeTranscript(1);
    const gates: Array<() => void> = [];
    let started = 0;
    const build: typeof buildTranscriptPage = async (projector, request) => {
      started += 1;
      const gate = deferred();
      gates.push(gate.release);
      await gate.promise;
      return buildTranscriptPage(projector, request);
    };
    const service = new TranscriptService(deps({ build }));
    const pages = Array.from({ length: 5 }, () => service.page(SESSION, {}));
    await until(() => started === 4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(4);
    // The first gate belongs to whichever page reached its build first, which
    // need not be pages[0], so wait for any page to finish.
    gates.shift()!();
    await until(() => started === 5);
    await expect(Promise.race(pages)).resolves.toMatchObject({ agent_session_ref: REF });

    const more = Array.from({ length: 32 }, () => service.page(SESSION, {}));
    // Four running and thirty-two waiting: the thirty-seventh is refused at once.
    expect((await errorOf(service.page(SESSION, {}))).code).toBe('transcript_busy');
    const rest = [...pages, ...more];
    let finished = 0;
    for (const promise of rest)
      promise.then(
        () => (finished += 1),
        () => (finished += 1),
      );
    while (finished < rest.length) {
      if (gates.length) gates.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const settled = await Promise.allSettled(rest);
    expect(settled.filter((result) => result.status === 'rejected')).toEqual([]);
    expect(settled.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(started).toBe(37);
  }, 30_000);

  it('answers a live after page from the follower ring, with events, and never rebranches parallel results', async () => {
    // The live path (C11): the follower read the appended lines already, so the
    // page comes from its ring. R31's parallel-call shape must not rebranch.
    const t = new ClaudeTranscriptBuilder(REF);
    t.user('go');
    const a1 = t.assistant([toolUseBlock('toolu_1', 'Bash', { command: 'a' })], {
      messageId: 'msg_q',
    });
    const a2 = t.assistant([toolUseBlock('toolu_2', 'Bash', { command: 'b' })], {
      messageId: 'msg_q',
    });
    const file = join(storeDir, `${REF}.jsonl`);
    await t.write(file);
    let builds = 0;
    const build: typeof buildTranscriptPage = (projector, request) => {
      builds += 1;
      return buildTranscriptPage(projector, request);
    };
    const held: { ring?: TranscriptFollower } = {};
    const service = new TranscriptService(deps({ build, live: () => held.ring }));
    const timers = new HandTimers();
    const ring = new TranscriptFollower({
      resolve: () => service.locate(SESSION).catch(() => null),
      status: () => 'running',
      timers,
      platform: 'win32',
    });
    held.ring = ring;
    ring.subscribe(() => undefined);
    await ring.idle();
    const first = await service.page(SESSION, {});
    t.toolResult(toolResultBlock('toolu_1', 'one'), a1.uuid as string);
    t.toolResult(toolResultBlock('toolu_2', 'two'), a2.uuid as string);
    t.assistant([textBlock('done')]);
    await t.write(file);
    recordAt(SESSION, 'resumed', {}, new Date().toISOString());
    timers.advance(1000);
    await ring.idle();

    builds = 0;
    const next = await service.page(SESSION, { after: first.newer! });
    expect(builds).toBe(0);
    expect(next.rebranch).toBe(false);
    expect(next.entries.map((entry) => entry.branch)).toEqual([false, false, false]);
    expect(next.tail?.open_tools).toEqual([]);
    expect(next.events.map((event) => event.marker)).toEqual(['resumed']);
    expect(next.conflict_copies).toEqual([]);
    transcriptPageSchema.parse(next);
    // Exactly the page the file gives.
    const fromFile = await new TranscriptService(deps()).page(SESSION, { after: first.newer! });
    expect(next).toEqual(fromFile);
    ring.dispose();
  });

  it('reads the file when the ring cannot answer or holds another conversation', async () => {
    await writeTranscript(2);
    let builds = 0;
    const build: typeof buildTranscriptPage = (projector, request) => {
      builds += 1;
      return buildTranscriptPage(projector, request);
    };
    let answer: TranscriptPage | null = null;
    const live = { page: async () => answer };
    const service = new TranscriptService(deps({ build, live: () => live }));
    const first = await service.page(SESSION, {});
    builds = 0;
    await service.page(SESSION, { after: first.newer! });
    expect(builds).toBe(1);
    // A ring page of another conversation (a native switch it has not seen) is not used.
    answer = { ...first, agent_session_ref: '00000000-0000-4000-8000-0000000000ff' };
    const page = await service.page(SESSION, { after: first.newer! });
    expect(builds).toBe(2);
    expect(page.agent_session_ref).toBe(REF);
    // The ring is never asked for the newest or an older page.
    const asked = vi.fn(async () => null);
    const quiet = new TranscriptService(deps({ live: () => ({ page: asked }) }));
    await quiet.page(SESSION, {});
    await quiet.page(SESSION, { before: first.newer! }).catch(() => undefined);
    expect(asked).not.toHaveBeenCalled();
  });

  it('gives an after page that reaches the end the newest events, before its lines or with none', async () => {
    const builder = await writeTranscript(2);
    const service = new TranscriptService(deps());
    const first = await service.page(SESSION, {});
    // A switch recorded with no new line, as on the old placement of a /clear.
    recordAt(SESSION, 'native_switched_away', { cause: 'clear' }, '2026-12-06T10:00:05.500Z');
    const empty = await service.page(SESSION, { after: first.newer! });
    expect(empty.entries).toEqual([]);
    expect(empty.events.map((event) => event.marker)).toEqual(['switched_to']);
    // A migration recorded before the next lines, which are newer than it.
    recordAt(SESSION, 'migrated', { from_account: 1, to_account: 2 }, '2026-12-06T10:00:06.500Z');
    builder.user('later question', { at: '2026-12-06T10:00:30.000Z' });
    builder.assistant([textBlock('later answer')], { at: '2026-12-06T10:00:31.000Z' });
    await builder.write(join(storeDir, `${REF}.jsonl`));
    const next = await service.page(SESSION, { after: first.newer! });
    expect(next.entries).toHaveLength(2);
    expect(next.events.map((event) => event.marker)).toEqual(['switched_to', 'account_switch']);
  });

  it('frees a slot when a build fails', async () => {
    let calls = 0;
    const build: typeof buildTranscriptPage = async () => {
      calls += 1;
      throw new Error('synthetic failure');
    };
    await writeTranscript(1);
    const service = new TranscriptService(deps({ build }));
    for (let round = 0; round < 40; round += 1)
      await expect(service.page(SESSION, {})).rejects.toThrow();
    expect(calls).toBe(40);
  });
});

describe('EventStore.onRecord', () => {
  it('tells listeners the session and type of each inserted event, never the payload', () => {
    const heard: unknown[][] = [];
    const stop = events.onRecord((...args) => heard.push(args));
    events.onRecord(() => {
      throw new Error('synthetic listener failure');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      events.record(SESSION, 'resumed', { secret: 'synthetic payload' });
      expect(events.recordOnce(SESSION, 'auto', { n: 1 })).toBe(true);
      expect(events.recordOnce(SESSION, 'auto', { n: 1 })).toBe(false);
      expect(heard).toEqual([
        [SESSION, 'resumed'],
        [SESSION, 'auto'],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('synthetic listener failure');
      stop();
      events.record(SESSION, 'migrated', {});
      expect(heard).toHaveLength(2);
      expect(events.list(SESSION)).toHaveLength(3);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('EventStore.listTypes', () => {
  it('never returns more than its limit and keeps to its types and window', () => {
    for (let index = 0; index < 300; index += 1)
      recordAt(
        SESSION,
        index % 3 === 0 ? 'killed' : 'resumed',
        { n: index },
        new Date(Date.parse('2026-12-06T10:00:00.000Z') + index * 1000).toISOString(),
      );
    recordAt(CODEX_SESSION, 'resumed', {}, '2026-12-06T10:00:30.000Z');

    const oldest = events.listTypes(SESSION, ['resumed'], { limit: 50 });
    expect(oldest).toHaveLength(50);
    expect(oldest.every((row) => row.type === 'resumed' && row.session_id === SESSION)).toBe(true);
    expect(oldest[0]!.created_at).toBe('2026-12-06T10:00:01.000Z');

    const newest = events.listTypes(SESSION, ['resumed'], { limit: 3, newest: true });
    expect(newest.map((row) => row.created_at)).toEqual([
      '2026-12-06T10:04:56.000Z',
      '2026-12-06T10:04:58.000Z',
      '2026-12-06T10:04:59.000Z',
    ]);

    const window = events.listTypes(SESSION, ['resumed', 'killed'], {
      since: '2026-12-06T10:00:10.000Z',
      until: '2026-12-06T10:00:13.000Z',
      limit: 50,
    });
    expect(window.map((row) => row.created_at)).toEqual([
      '2026-12-06T10:00:10.000Z',
      '2026-12-06T10:00:11.000Z',
      '2026-12-06T10:00:12.000Z',
    ]);

    expect(events.listTypes(SESSION, ['resumed'], { limit: 100_000 })).toHaveLength(200);
    expect(events.listTypes(SESSION, ['resumed'], { limit: 0 })).toEqual([]);
    expect(events.listTypes(SESSION, [], { limit: 10 })).toEqual([]);
    expect(TRANSCRIPT_EVENT_TYPES).toContain('migrated');
  });

  it('leaves out only the rows a withdrawal names by an integer id (K3)', () => {
    const withdrawn = { type: 'migrated', by: 'migration_withdrawn', field: 'migrated' };
    recordAt(SESSION, 'migrated', {}, '2026-12-06T10:00:01.000Z');
    recordAt(SESSION, 'migrated', {}, '2026-12-06T10:00:02.000Z');
    const [kept, taken] = events.list(SESSION);
    recordAt(SESSION, 'migration_withdrawn', { migrated: taken!.id }, '2026-12-06T10:00:03.000Z');
    // Malformed withdrawals name nothing, and never hide every row.
    recordAt(SESSION, 'migration_withdrawn', {}, '2026-12-06T10:00:04.000Z');
    recordAt(SESSION, 'migration_withdrawn', { migrated: 'x' }, '2026-12-06T10:00:05.000Z');
    recordAt(SESSION, 'migration_withdrawn', null, '2026-12-06T10:00:06.000Z');
    expect(
      events.listTypes(SESSION, ['migrated'], { limit: 10, withdrawn }).map((row) => row.id),
    ).toEqual([kept!.id]);
    expect(events.listTypes(SESSION, ['migrated'], { limit: 10 })).toHaveLength(2);
  });

  it('caps a large limit at its own bound', () => {
    for (let index = 0; index < 600; index += 1)
      recordAt(
        SESSION,
        'resumed',
        {},
        `2026-12-06T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
      );
    expect(events.listTypes(SESSION, ['resumed'], { limit: 10_000 }).length).toBeLessThanOrEqual(
      EventStore.LIST_TYPES_MAX,
    );
  });
});
