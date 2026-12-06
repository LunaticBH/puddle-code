import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account, SessionStatus } from '@puddle/shared';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeChatTranscript } from '../../../src/agents/claude-code/transcript/hooks.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { EventStore } from '../../../src/db/stores/events.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  FOLLOWER_LIMITS,
  TranscriptFollower,
  TranscriptFollowers,
  type FollowerDeps,
  type FollowerEvent,
  type FollowerTarget,
  type FollowerTimers,
} from '../../../src/sessions/transcript/follower.js';
import type { LineFile, LineFiles } from '../../../src/sessions/transcript/lines.js';
import { buildTranscriptPage } from '../../../src/sessions/transcript/pages.js';
import {
  TranscriptService,
  type TranscriptSession,
} from '../../../src/sessions/transcript/service.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolUseBlock,
} from '../../helpers/claude-transcript.js';

const REF = '00000000-0000-4000-8000-0000000000f1';
const KEY = '-synthetic-follow';
const SESSION = '44444444-4444-4444-8444-444444444444';

let root: string;
let profilesDir: string;
let storeDir: string;
let file: string;
let builder: ClaudeTranscriptBuilder;

/** Timers the test advances by hand. */
class ManualTimers implements FollowerTimers {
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
  /** Delays of the waiting tasks from now. */
  pending(): number[] {
    return [...this.tasks.values()].map((task) => task.at - this.current);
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

/** Counts every open, so a test can tell a file read from a ring answer. */
function countingFiles(): LineFiles & { opens: number } {
  const counter = {
    opens: 0,
    open: async (path: string): Promise<LineFile> => {
      counter.opens += 1;
      const { open } = await import('node:fs/promises');
      return open(path, 'r');
    },
  };
  return counter;
}

async function targetOf(path = file): Promise<FollowerTarget> {
  const real = await realpath(path);
  const info = await stat(real);
  return {
    path: real,
    identity: { dev: info.dev, ino: info.ino },
    ref: REF,
    projector: claudeChatTranscript,
  };
}

let timers: ManualTimers;
let status: SessionStatus;

function follower(extra: Partial<FollowerDeps> = {}): TranscriptFollower {
  return new TranscriptFollower({
    resolve: () => targetOf().catch(() => null),
    status: () => status,
    timers,
    platform: 'linux',
    watch: () => null,
    ...extra,
  });
}

function record(events: FollowerEvent[]) {
  return (event: FollowerEvent) => events.push(event);
}

const size = async () => (await stat(file)).size;

/** Appends one user and assistant pair. */
async function appendTurn(text: string) {
  const first = builder.records.length;
  builder.user(`question ${text}`);
  builder.assistant([textBlock(`answer ${text}`)]);
  const added = builder.records
    .slice(first)
    .map((value) => `${JSON.stringify(value)}\n`)
    .join('');
  await appendFile(file, added);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-transcript-follower-'));
  profilesDir = join(root, 'home', 'profiles');
  storeDir = join(profilesDir, 'p1', 'sessions', 'claude-code', KEY);
  await mkdir(storeDir, { recursive: true });
  file = join(storeDir, `${REF}.jsonl`);
  builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < 3; turn += 1) {
    builder.user(`question ${turn}`);
    builder.assistant([textBlock(`answer ${turn}`)]);
  }
  await builder.write(file);
  timers = new ManualTimers();
  status = 'running';
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('TranscriptFollower', () => {
  it('fires one change for an append and none for a write without a newline', async () => {
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();
    expect(events).toEqual([]);
    expect(subject.end).toBe(await size());

    await appendFile(file, '{"type":"user","uuid":"partial"');
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([]);

    await appendFile(file, ',"parentUuid":null}\n');
    await appendTurn('a');
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });

  it('emits reset on truncation and on a rewrite that does not extend the file', async () => {
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();

    await truncate(file, 10);
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'reset', reason: 'truncated' }]);
    subject.dispose();

    await builder.write(file);
    const replaced: FollowerEvent[] = [];
    const again = follower();
    again.subscribe(record(replaced));
    await again.idle();
    // In place, same file, longer, but not an extension of what was there.
    const other = new ClaudeTranscriptBuilder(REF);
    for (let turn = 0; turn < 20; turn += 1) other.user(`different ${turn}`);
    await writeFile(file, other.jsonl());
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await again.idle();
    expect(replaced).toEqual([{ type: 'reset', reason: 'replaced' }]);
    expect(again.end).toBe(await size());

    // A new file renamed over the old one, not extending it, is another file.
    const swapped = join(storeDir, 'swap.tmp');
    await writeFile(swapped, builder.jsonl() + builder.jsonl());
    await rename(swapped, file);
    replaced.length = 0;
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await again.idle();
    expect(replaced).toEqual([{ type: 'reset', reason: 'replaced' }]);
    again.dispose();
  });

  it('extends without a reset when the file grows by a prefix-preserving copy', async () => {
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();
    // The shared store's merge renames a longer copy that extends the file.
    await appendTurn('b');
    const copy = join(storeDir, 'copy.tmp');
    await writeFile(copy, builder.jsonl());
    await rename(copy, file);
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });

  it('starts its ring again at the newest lines after growth larger than the ring', async () => {
    const files = countingFiles();
    const events: FollowerEvent[] = [];
    const subject = follower({ files });
    subject.subscribe(record(events));
    await subject.idle();
    const target = await targetOf();
    const first = await buildTranscriptPage(claudeChatTranscript, {
      path: target.path,
      ref: REF,
      identity: target.identity,
    });
    // One long answer, then an unfinished line longer than the ring.
    await appendTurn('x'.repeat(FOLLOWER_LIMITS.ringBytes));
    const complete = await size();
    await appendFile(file, `{"type":"user","text":"${'y'.repeat(FOLLOWER_LIMITS.ringBytes)}`);
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: complete }]);
    // The long answer is not in the ring, so the old cursor goes to the file.
    expect(await subject.page({ after: first.newer! })).toBeNull();
    // No line starts inside the ring's window, so the ring holds nothing.
    expect(subject.ring).toEqual({ start: complete, lines: 0 });
    expect(subject.tail()).toBeNull();
    // Nothing more is read while the unfinished line does not grow.
    const opens = files.opens;
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(files.opens).toBe(opens);
    subject.dispose();
  });

  it('holds whole lines only after growth larger than the ring', async () => {
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();
    // The ring's window starts inside the long answer and takes the turns after it.
    await appendTurn('z'.repeat(FOLLOWER_LIMITS.ringBytes + 4096));
    // Enough lines after it for the ring to know the tail.
    for (let turn = 0; turn < 70; turn += 1) await appendTurn(`after ${turn}`);
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    const target = await targetOf();
    const build = (before?: string) =>
      buildTranscriptPage(claudeChatTranscript, {
        path: target.path,
        ref: REF,
        identity: target.identity,
        before,
        limit: 3,
      });
    const newest = await build();
    // The cursor of the newest three entries' first line: inside the ring.
    const after = newest.entries[0]!.cursor;
    const fromDisk = await buildTranscriptPage(claudeChatTranscript, {
      path: target.path,
      ref: REF,
      identity: target.identity,
      after,
    });
    expect(await subject.page({ after })).toEqual(fromDisk);
    expect(subject.tail()).toEqual(fromDisk.tail);
    subject.dispose();
  });

  it('re-resolves after deletion and recreation', async () => {
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();

    await rm(file);
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'reset', reason: 'missing' }]);
    // A missing file is asked for again with a growing delay, never every pass.
    expect(timers.pending()).toEqual([2 * FOLLOWER_LIMITS.activeMs]);
    timers.advance(2 * FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toHaveLength(1);
    expect(timers.pending()).toEqual([4 * FOLLOWER_LIMITS.activeMs]);

    await builder.write(file);
    timers.advance(FOLLOWER_LIMITS.resolveMs);
    await subject.idle();
    expect(events).toEqual([
      { type: 'reset', reason: 'missing' },
      { type: 'reset', reason: 'replaced' },
    ]);
    events.length = 0;
    await appendTurn('c');
    timers.advance(FOLLOWER_LIMITS.resolveMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });

  it('announces a transcript that appears after the follower started', async () => {
    await rm(file);
    const events: FollowerEvent[] = [];
    const subject = follower();
    subject.subscribe(record(events));
    await subject.idle();
    expect(events).toEqual([]);
    await builder.write(file);
    subject.refresh();
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });

  it('polls every 500 ms while running, every 3 s at waiting_input and not without subscribers', async () => {
    const subject = follower();
    const release = subject.subscribe(() => undefined);
    await subject.idle();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.activeMs]);
    status = 'waiting_input';
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.idleMs]);
    status = 'starting';
    timers.advance(FOLLOWER_LIMITS.idleMs);
    await subject.idle();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.activeMs]);
    release();
    expect(timers.pending()).toEqual([]);
    timers.advance(FOLLOWER_LIMITS.resolveMs);
    await subject.idle();
    expect(timers.pending()).toEqual([]);
    subject.dispose();
  });

  it('uses no watch on win32 and treats a watch event as a hint for an early pass', async () => {
    const dirs: string[] = [];
    const hold: { fire?: () => void } = {};
    const watch = (dir: string, onChange: () => void) => {
      dirs.push(dir);
      hold.fire = onChange;
      return { close: () => undefined };
    };
    const windows = follower({ platform: 'win32', watch });
    windows.subscribe(() => undefined);
    await windows.idle();
    expect(dirs).toEqual([]);
    windows.dispose();

    const events: FollowerEvent[] = [];
    const linux = follower({ watch });
    linux.subscribe(record(events));
    await linux.idle();
    expect(dirs).toEqual([await realpath(storeDir)]);
    await appendTurn('d');
    hold.fire!();
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await linux.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    linux.dispose();
  });

  it('runs at the active interval again after one failed pass', async () => {
    let fail = false;
    const files: LineFiles = {
      open: async (path) => {
        if (fail) {
          fail = false;
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
        const { open } = await import('node:fs/promises');
        return open(path, 'r');
      },
    };
    const events: FollowerEvent[] = [];
    const subject = follower({ files });
    subject.subscribe(record(events));
    await subject.idle();
    await appendTurn('f');
    fail = true;
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([]);
    expect(timers.pending()).toEqual([2 * FOLLOWER_LIMITS.activeMs]);
    timers.advance(2 * FOLLOWER_LIMITS.activeMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.activeMs]);
    subject.dispose();
  });

  it('rate limits watch hints and stops watching without subscribers', async () => {
    const files = countingFiles();
    const hold: { fire?: () => void } = {};
    let watches = 0;
    let closes = 0;
    const watch = (_dir: string, onChange: () => void) => {
      watches += 1;
      hold.fire = onChange;
      return { close: () => (closes += 1) };
    };
    const events: FollowerEvent[] = [];
    const subject = follower({ files, watch });
    const release = subject.subscribe(record(events));
    await subject.idle();
    expect(watches).toBe(1);

    // A burst of hints right after a pass waits for the floor and runs one pass.
    await appendTurn('g');
    const opens = files.opens;
    for (let hint = 0; hint < 5; hint += 1) hold.fire!();
    await subject.idle();
    expect(files.opens).toBe(opens);
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.hintMs]);
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);

    // A hint well after the last pass runs at once.
    timers.current += 2 * FOLLOWER_LIMITS.hintMs;
    await appendTurn('h');
    hold.fire!();
    await subject.idle();
    expect(events).toHaveLength(2);

    // Without subscribers the watch closes and a late hint reads nothing.
    release();
    expect(closes).toBe(1);
    const after = files.opens;
    hold.fire!();
    await subject.idle();
    expect(files.opens).toBe(after);
    expect(timers.pending()).toEqual([]);

    // The next subscriber watches again.
    subject.subscribe(() => undefined);
    await subject.idle();
    expect(watches).toBe(2);
    subject.dispose();
  });

  it('answers an after request from its ring without a file read and keeps the tail current', async () => {
    const files = countingFiles();
    const subject = follower({ files });
    subject.subscribe(() => undefined);
    await subject.idle();
    const target = await targetOf();
    const first = await buildTranscriptPage(claudeChatTranscript, {
      path: target.path,
      ref: REF,
      identity: target.identity,
    });

    builder.user('run it');
    builder.assistant([toolUseBlock('toolu_open', 'Bash', { command: 'true' })]);
    await appendFile(
      file,
      builder.records
        .slice(-2)
        .map((value) => `${JSON.stringify(value)}\n`)
        .join(''),
    );
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await subject.idle();

    const opens = files.opens;
    const fromRing = await subject.page({ after: first.newer! });
    expect(files.opens).toBe(opens);
    const fromDisk = await buildTranscriptPage(claudeChatTranscript, {
      path: target.path,
      ref: REF,
      identity: target.identity,
      after: first.newer!,
    });
    expect(fromRing).toEqual(fromDisk);
    expect(fromRing!.tail!.open_tools.map((tool) => tool.tool_id)).toEqual(['toolu_open']);
    expect(subject.tail()).toEqual(fromDisk.tail);
    subject.dispose();
  });

  it('leaves an after request it cannot answer from the ring to the file', async () => {
    // Older than the ring: the cursor's hash lies before the ring's start.
    for (let turn = 0; turn < FOLLOWER_LIMITS.ringLines; turn += 1) builder.user(`filler ${turn}`);
    await builder.write(file);
    const target = await targetOf();
    const build = (before?: string) =>
      buildTranscriptPage(claudeChatTranscript, {
        path: target.path,
        ref: REF,
        identity: target.identity,
        before,
        limit: 200,
      });
    let page = await build();
    while (page.older) page = await build(page.older);
    const subject = follower();
    subject.subscribe(() => undefined);
    await subject.idle();
    // A cursor at the start of the file is far behind the ring.
    expect(await subject.page({ after: page.entries[0]!.cursor })).toBeNull();
    // Another conversation's cursor is never answered.
    expect(await subject.page({ after: 'not-a-cursor' })).toBeNull();
    subject.dispose();
  });

  it('keeps following through another account link to the same file after a migration', async () => {
    if (process.platform === 'win32') return;
    const accountDir = (label: string) => join(profilesDir, 'p1', 'accounts', 'claude-code', label);
    for (const label of ['work', 'home']) {
      await mkdir(join(accountDir(label), 'projects'), { recursive: true });
      await symlink(storeDir, join(accountDir(label), 'projects', KEY), 'dir');
    }
    const accounts = new Map<number, Pick<Account, 'config_dir' | 'label'>>([
      [1, { config_dir: accountDir('work'), label: 'work' }],
      [2, { config_dir: accountDir('home'), label: 'home' }],
    ]);
    const session: TranscriptSession = {
      id: SESSION,
      kind: 'agent',
      agent_type: 'claude-code',
      agent_mode: 'interactive',
      account_id: 1,
      agent_session_ref: REF,
    };
    const db = openDatabase(join(root, 'puddle.db'));
    try {
      const service = new TranscriptService({
        sessions: {
          get: (id) => {
            if (id !== SESSION) throw ApiError.notFound('session', id);
            return session;
          },
        },
        accounts: {
          get: (id) => {
            const found = accounts.get(id);
            if (!found) throw ApiError.notFound('account', id);
            return found;
          },
        },
        adapters: new AdapterRegistry([claudeCode]),
        events: new EventStore(db),
        profilesDir,
      });
      const before = await service.page(SESSION, {});
      const events: FollowerEvent[] = [];
      const subject = follower({ resolve: () => service.locate(SESSION).catch(() => null) });
      subject.subscribe(record(events));
      await subject.idle();

      session.account_id = 2;
      subject.refresh();
      await subject.idle();
      expect(events).toEqual([]);

      await appendTurn('after the switch');
      timers.advance(FOLLOWER_LIMITS.activeMs);
      await subject.idle();
      expect(events).toEqual([{ type: 'changed', end: await size() }]);
      const page = await subject.page({ after: before.newer! });
      expect(page!.entries.map((entry) => entry.kind)).toEqual(['message', 'message']);
      subject.dispose();
    } finally {
      db.close();
    }
  });

  it('passes early when woken, as for a status change, and only while followed', async () => {
    status = 'waiting_input';
    const events: FollowerEvent[] = [];
    const subject = follower();
    const release = subject.subscribe(record(events));
    await subject.idle();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.idleMs]);
    await appendTurn('woken');
    status = 'running';
    // Within the hint floor of the last pass: brought forward to the floor.
    subject.wake();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.hintMs]);
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.activeMs]);
    release();
    subject.wake();
    expect(timers.pending()).toEqual([]);
    subject.dispose();
  });

  it('wakes a followed session through the registry and ignores one not followed', async () => {
    status = 'waiting_input';
    const registry = new TranscriptFollowers({
      resolve: () => targetOf().catch(() => null),
      status: () => status,
      timers,
      platform: 'linux',
      watch: () => null,
    });
    const events: FollowerEvent[] = [];
    registry.acquire(SESSION, record(events));
    await registry.get(SESSION)!.idle();
    registry.wake('not-followed');
    await appendTurn('registry');
    timers.advance(FOLLOWER_LIMITS.hintMs);
    registry.wake(SESSION);
    await registry.get(SESSION)!.idle();
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    registry.dispose();
  });

  it('finds a missing transcript on a recheck at most once a second', async () => {
    status = 'waiting_input';
    let calls = 0;
    let found = false;
    const subject = follower({
      resolve: async () => {
        calls += 1;
        return found ? targetOf() : null;
      },
    });
    const events: FollowerEvent[] = [];
    subject.subscribe(record(events));
    await subject.idle();
    expect(calls).toBe(1);
    // Missing: the next lookup waits out the backoff.
    expect(timers.pending()).toEqual([2 * FOLLOWER_LIMITS.idleMs]);
    // A lookup of a missing file lists the account's projects folder, so a
    // burst of session changes brings one forward no sooner than a second
    // after the last lookup.
    subject.recheck();
    subject.recheck();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.recheckMissingMs]);
    timers.advance(FOLLOWER_LIMITS.recheckMissingMs);
    await subject.idle();
    expect(calls).toBe(2);
    timers.advance(FOLLOWER_LIMITS.hintMs);
    subject.recheck();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.recheckMissingMs - FOLLOWER_LIMITS.hintMs]);
    found = true;
    timers.advance(FOLLOWER_LIMITS.recheckMissingMs - FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(calls).toBe(3);
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });

  it('keeps the hint floor for a recheck of a followed file and for a mark', async () => {
    status = 'waiting_input';
    let calls = 0;
    let found = false;
    const subject = follower({
      resolve: async () => {
        calls += 1;
        return found ? targetOf() : null;
      },
    });
    subject.subscribe(() => undefined);
    await subject.idle();
    // A recorded switch is rare and its file may have just moved: 100 ms.
    subject.mark();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.hintMs]);
    found = true;
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(calls).toBe(2);
    // Followed: the lookup goes through its cached path, so 100 ms again.
    subject.recheck();
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.hintMs]);
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(calls).toBe(3);
    subject.dispose();
  });

  it('holds a recheck that arrives during a pass on a missing file to the second', async () => {
    status = 'waiting_input';
    let calls = 0;
    const hold: { gate?: () => void } = {};
    const subject = follower({
      resolve: async () => {
        calls += 1;
        if (calls === 1) await new Promise<void>((done) => (hold.gate = done));
        return null;
      },
    });
    subject.subscribe(() => undefined);
    await new Promise((done) => setImmediate(done));
    subject.recheck();
    hold.gate?.();
    await subject.idle();
    expect(calls).toBe(1);
    expect(timers.pending()).toEqual([FOLLOWER_LIMITS.recheckMissingMs]);
    subject.dispose();
  });

  it('tells subscribers of a recorded marker and looks again, only while followed', async () => {
    status = 'waiting_input';
    let calls = 0;
    const subject = follower({
      resolve: async () => {
        calls += 1;
        return targetOf();
      },
    });
    const events: FollowerEvent[] = [];
    const release = subject.subscribe(record(events));
    await subject.idle();
    subject.mark();
    expect(events).toEqual([{ type: 'marked' }]);
    timers.advance(FOLLOWER_LIMITS.hintMs);
    await subject.idle();
    expect(calls).toBe(2);
    // The same file again: nothing more to say.
    expect(events).toEqual([{ type: 'marked' }]);
    release();
    subject.mark();
    subject.recheck();
    expect(events).toEqual([{ type: 'marked' }]);
    expect(timers.pending()).toEqual([]);
    subject.dispose();
  });

  it('runs another pass when a hint arrives during one', async () => {
    let calls = 0;
    const hold: { gate?: () => void } = {};
    const subject = follower({
      resolve: async () => {
        calls += 1;
        if (calls === 2) await new Promise<void>((resolve) => (hold.gate = resolve));
        return targetOf();
      },
    });
    const events: FollowerEvent[] = [];
    subject.subscribe(record(events));
    await subject.idle();
    subject.refresh();
    while (!hold.gate) await new Promise((resolve) => setTimeout(resolve, 1));
    await appendTurn('e');
    subject.refresh();
    hold.gate!();
    await subject.idle();
    expect(calls).toBe(3);
    expect(events).toEqual([{ type: 'changed', end: await size() }]);
    subject.dispose();
  });
});

describe('TranscriptFollowers', () => {
  it('shares one follower per session, counts references and refuses the sixty-fifth', async () => {
    const created: string[] = [];
    const registry = new TranscriptFollowers({
      resolve: (id) => {
        created.push(id);
        return targetOf().catch(() => null);
      },
      status: () => status,
      timers,
      platform: 'linux',
      watch: () => null,
    });
    const releaseA = registry.acquire(SESSION, () => undefined)!;
    const releaseB = registry.acquire(SESSION, () => undefined)!;
    expect(registry.size).toBe(1);
    await registry.get(SESSION)!.idle();
    expect(created).toEqual([SESSION]);
    releaseA();
    expect(registry.size).toBe(1);
    expect(registry.followed()).toEqual([SESSION]);
    releaseB();
    expect(registry.size).toBe(0);
    expect(registry.followed()).toEqual([]);
    releaseB();
    expect(registry.size).toBe(0);
    // Marks and rechecks of a session nobody follows do nothing.
    registry.mark(SESSION);
    registry.recheck(SESSION);
    expect(registry.size).toBe(0);

    const releases = [];
    for (let index = 0; index < FOLLOWER_LIMITS.followers; index += 1)
      releases.push(registry.acquire(`session-${index}`, () => undefined));
    expect(releases.every((release) => release !== null)).toBe(true);
    expect(registry.acquire('one-too-many', () => undefined)).toBeNull();
    // An existing follower still takes more subscribers.
    expect(registry.acquire('session-0', () => undefined)).not.toBeNull();
    await Promise.all(
      Array.from({ length: FOLLOWER_LIMITS.followers }, (_, index) =>
        registry.get(`session-${index}`)!.idle(),
      ),
    );
    registry.dispose();
    expect(registry.size).toBe(0);
    expect(timers.pending()).toEqual([]);
  });
});
