import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccountRun, AgentUsage } from '../../../src/agents/adapter.js';
import { usageAttribution } from '../../../src/agents/accounts/usage-attribution.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeUsage } from '../../../src/agents/claude-code/usage.js';
import type { ConversationRunRow } from '../../../src/db/stores/conversation-runs.js';
import { accountRoutes, type AccountRouteDeps } from '../../../src/http/routes/accounts.js';

/**
 * Claude Code's usage scan with attribution (K18). Two accounts link the same
 * shared store, as after a switch, so both read every transcript in it. Each
 * record must be counted for the account whose runtime owner held the
 * conversation when Claude wrote it, and for no other.
 */

const observed = vi.hoisted(() => ({
  opened: [] as string[],
  reads: [] as Array<{ path: string; bytes: number }>,
}));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const path = String(args[0]);
      observed.opened.push(path);
      const file = await fs.open(...args);
      const read = file.read.bind(file);
      file.read = (async (...readArgs: Parameters<typeof read>) => {
        observed.reads.push({ path, bytes: readArgs[2] as number });
        return Reflect.apply(read, file, readArgs);
      }) as typeof file.read;
      return file;
    },
  };
});
const readFiles = () => [...new Set(observed.reads.map((read) => read.path))];

const roots: string[] = [];
afterEach(async () => {
  observed.opened.length = 0;
  observed.reads.length = 0;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const A = 1;
const B = 2;
/** The profile's two Claude accounts. */
const BOTH = [A, B];
const MOVED = '11111111-1111-4111-8111-111111111111';
const STAYED = '22222222-2222-4222-8222-222222222222';
const UNKNOWN = '33333333-3333-4333-8333-333333333333';
const PRIVATE = '44444444-4444-4444-8444-444444444444';
const FORK = '66666666-6666-4666-8666-666666666666';
const KEY = '-repo';

const time = (minute: number) => new Date(Date.UTC(2026, 11, 11, 20, minute)).toISOString();
const ms = (minute: number) => Date.parse(time(minute));
/** a ran 20:00 to 20:10, b 20:20 to 20:30, a again from 20:40 and still running. */
const runs = new Map<string, AccountRun[]>([
  [
    MOVED,
    [
      { account: A, from: ms(0), until: ms(10) },
      { account: B, from: ms(20), until: ms(30) },
      { account: A, from: ms(40), until: null },
    ],
  ],
  [STAYED, [{ account: A, from: ms(0), until: ms(50) }]],
]);

function row(tokens: number, minute: number | null, text = 'synthetic'): string {
  return (
    JSON.stringify({
      type: 'assistant',
      ...(minute === null ? {} : { timestamp: time(minute) }),
      message: { content: text, usage: { input_tokens: tokens, output_tokens: 1 } },
    }) + '\n'
  );
}
const prompt = (minute: number) =>
  JSON.stringify({ type: 'user', timestamp: time(minute), message: { content: 'hi' } }) + '\n';

const usage = (input: number, messages: number): AgentUsage => ({
  input_tokens: input,
  output_tokens: messages,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  message_count: messages,
});

/** A store with one directory of conversations, linked into each account's `projects`. */
async function store(labels: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'puddle-usage-attribution-'));
  roots.push(root);
  const shared = join(root, 'store', KEY);
  await mkdir(shared, { recursive: true });
  const homes: Record<string, string> = {};
  for (const label of labels) {
    const home = join(root, label);
    await mkdir(join(home, 'projects'), { recursive: true });
    // Windows links with a directory junction, as the shared store does.
    await symlink(
      shared,
      join(home, 'projects', KEY),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    homes[label] = home;
  }
  return { root, shared, homes };
}

describe('Claude usage counted for the account that answered (K18)', () => {
  it('credits each turn of a conversation that moved a to b to a once, to the right account', async () => {
    const f = await store(['a', 'b']);
    // a answers twice, b four times (one record far over a read), then a once more.
    const big = 'x'.repeat(200 * 1024);
    await writeFile(
      join(f.shared, `${MOVED}.jsonl`),
      prompt(1) +
        row(1, 2) +
        row(2, 9) +
        row(10, 21) +
        row(20, 22, big) +
        row(30, 25) +
        row(40, 30) +
        row(100, 41),
    );
    const a = await claudeUsage(f.homes.a!, usageAttribution(A, runs, BOTH));
    const b = await claudeUsage(f.homes.b!, usageAttribution(B, runs, BOTH));
    expect(a).toEqual({ ...usage(103, 3), shared: usage(0, 0) });
    expect(b).toEqual({ ...usage(100, 4), shared: usage(0, 0) });
  });

  it('counts a conversation that never moved as before while its owner held it, for its account only', async () => {
    const f = await store(['a', 'b']);
    // Written while its owner held it (20:00 to 20:50): at 20:03, and once with no time.
    const held = row(5, null) + row(7, 3);
    await writeFile(join(f.shared, `${STAYED}.jsonl`), held);
    const before = await claudeUsage(f.homes.a!);
    expect(before).toEqual(usage(12, 2));
    observed.opened.length = 0;
    const a = await claudeUsage(f.homes.a!, usageAttribution(A, runs, BOTH));
    expect(a).toEqual({ ...before!, shared: usage(0, 0) });
    // A turn at 21:39, after its owner ended: no owner held it, so Puddle cannot say
    // which account wrote it. It is shared, never a's own, and a's own count is unchanged.
    await appendFile(join(f.shared, `${STAYED}.jsonl`), row(9, 99));
    expect(await claudeUsage(f.homes.a!, usageAttribution(A, runs, BOTH))).toEqual({
      ...usage(12, 2),
      shared: usage(9, 1),
    });
    // b neither counts it nor opens it.
    observed.opened.length = 0;
    expect(await claudeUsage(f.homes.b!, usageAttribution(B, runs, BOTH))).toEqual({
      ...usage(0, 0),
      shared: usage(0, 0),
    });
    expect(observed.opened).toEqual([]);
  });

  it('never counts one turn as the own of two accounts, and shares what it cannot place', async () => {
    const f = await store(['a', 'b']);
    await writeFile(
      join(f.shared, `${MOVED}.jsonl`),
      row(1, 5) + row(2, 15) + row(4, 25) + row(8, null) + row(16, 35) + row(32, 45),
    );
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(64, 5));
    await writeFile(join(f.shared, `${UNKNOWN}.jsonl`), row(128, 5) + row(256, 6));
    // A conversation only a's own folder holds, which Puddle never ran: a's own as before.
    await mkdir(join(f.homes.a!, 'projects', '-private'));
    await writeFile(join(f.homes.a!, 'projects', '-private', `${PRIVATE}.jsonl`), row(512, 5));

    const a = (await claudeUsage(f.homes.a!, usageAttribution(A, runs, BOTH)))!;
    const b = (await claudeUsage(f.homes.b!, usageAttribution(B, runs, BOTH)))!;
    // a: 20:05 and 20:45 in its runs, the stayed one and its private one.
    expect(a.input_tokens).toBe(1 + 32 + 64 + 512);
    // b: 20:25 in its run.
    expect(b.input_tokens).toBe(4);
    // Shared by both: the gaps between runs of different accounts (20:15, 20:35), the
    // record without a time, and the conversation Puddle never ran, read through the link.
    expect(a.shared?.input_tokens).toBe(2 + 16 + 8 + 128 + 256);
    expect(b.shared?.input_tokens).toBe(2 + 16 + 8 + 128 + 256);
    // Every record is somebody's own once, or shared once: nothing is counted twice as own.
    const all = 1 + 2 + 4 + 8 + 16 + 32 + 64 + 128 + 256 + 512;
    expect(a.input_tokens + b.input_tokens + a.shared!.input_tokens).toBe(all);
    expect(a.message_count + b.message_count + a.shared!.message_count).toBe(10);
  });

  it('keeps unchanged files, and reads a moved one again only when its runs change', async () => {
    // The profile has both accounts. Only a's folder is needed here.
    const f = await store(['a']);
    await writeFile(join(f.shared, `${MOVED}.jsonl`), row(1, 5) + row(2, 25));
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(4, 5));
    await writeFile(join(f.shared, `${UNKNOWN}.jsonl`), row(8, 5));
    const first = await claudeUsage(f.homes.a!, usageAttribution(A, runs, BOTH));
    expect(first).toEqual({ ...usage(5, 2), shared: usage(8, 1) });

    observed.opened.length = 0;
    observed.reads.length = 0;
    expect(await claudeUsage(f.homes.a!, usageAttribution(A, new Map(runs), BOTH))).toEqual(first);
    expect(observed.reads).toEqual([]);

    // a's last run ends: only the moved conversation is read again.
    const ended = new Map(runs);
    ended.set(MOVED, [
      ...runs.get(MOVED)!.slice(0, 2),
      { account: A, from: ms(40), until: ms(50) },
    ]);
    observed.reads.length = 0;
    expect(await claudeUsage(f.homes.a!, usageAttribution(A, ended, BOTH))).toEqual(first);
    expect(readFiles().map((path) => path.endsWith(`${MOVED}.jsonl`))).toEqual([true]);

    // An append is read again as before.
    await appendFile(join(f.shared, `${STAYED}.jsonl`), row(16, 6));
    expect(await claudeUsage(f.homes.a!, usageAttribution(A, ended, BOTH))).toEqual({
      ...usage(21, 3),
      shared: usage(8, 1),
    });
  });

  it('answers a different question asked during a scan after it, not with its result', async () => {
    const f = await store(['a']);
    await writeFile(join(f.shared, `${MOVED}.jsonl`), row(1, 5) + row(2, 25));
    const attribution = usageAttribution(A, runs, BOTH);
    const first = claudeUsage(f.homes.a!, attribution);
    const same = claudeUsage(f.homes.a!, attribution);
    const unattributed = claudeUsage(f.homes.a!);
    expect(same).toBe(first);
    expect(await first).toEqual({ ...usage(1, 1), shared: usage(0, 0) });
    // Without attribution every transcript the account reads is its own, as before.
    expect(await unattributed).toEqual(usage(3, 2));
  });

  it('stays within its read bounds on a large store another account ran', async () => {
    const f = await store(['a', 'b']);
    const many = new Map(runs);
    const files = 400;
    for (let index = 0; index < files; index++) {
      const ref = `55555555-5555-4555-8555-${String(index).padStart(12, '0')}`;
      many.set(ref, [{ account: A, from: ms(0), until: null }]);
      await writeFile(join(f.shared, `${ref}.jsonl`), row(1, 5) + row(1, 6));
    }
    await writeFile(join(f.shared, `${MOVED}.jsonl`), row(1, 5) + row(1000, 25));

    const b = await claudeUsage(f.homes.b!, usageAttribution(B, many, BOTH));
    expect(b).toEqual({ ...usage(1000, 1), shared: usage(0, 0) });
    // b opens only the conversation it ran in, in reads of at most 64 KiB.
    expect(observed.opened).toHaveLength(1);
    expect(Math.max(...observed.reads.map((read) => read.bytes))).toBeLessThanOrEqual(64 * 1024);

    observed.opened.length = 0;
    const a = await claudeUsage(f.homes.a!, usageAttribution(A, many, BOTH));
    expect(a?.message_count).toBe(files * 2 + 1);
    expect(observed.opened).toHaveLength(files + 1);
  });

  it('counts everything a profile’s only account reads as its own, sharing nothing', async () => {
    const f = await store(['a']);
    // Conversations Puddle never ran, read through the link, one record without a time.
    await writeFile(join(f.shared, `${UNKNOWN}.jsonl`), row(8, 5) + row(16, null));
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(4, 5));
    const before = await claudeUsage(f.homes.a!);
    expect(before).toEqual(usage(28, 3));
    observed.reads.length = 0;
    expect(await claudeUsage(f.homes.a!, usageAttribution(A, runs, [A]))).toEqual({
      ...before!,
      shared: usage(0, 0),
    });
    // Both files are its own whole, as before, so the cache answers without a read.
    expect(observed.reads).toEqual([]);
  });

  it('shares imported turns and a fork’s copies, never giving them to the account that ran later', async () => {
    const f = await store(['a', 'b']);
    const later = new Map<string, AccountRun[]>([
      // History from 19:00, before any owner, then b ran it 20:20 to 20:30 and a from 20:40.
      [
        MOVED,
        [
          { account: B, from: ms(20), until: ms(30) },
          { account: A, from: ms(40), until: null },
        ],
      ],
      // a alone ran the parent 20:00 to 20:10. b ran its fork from 20:20, whose file
      // starts with a copy of the parent's turn at 20:05.
      [STAYED, [{ account: A, from: ms(0), until: ms(10) }]],
      [FORK, [{ account: B, from: ms(20), until: null }]],
    ]);
    await writeFile(
      join(f.shared, `${MOVED}.jsonl`),
      row(1, -60) + row(2, -50) + row(4, 25) + row(8, 45),
    );
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(16, 5));
    await writeFile(join(f.shared, `${FORK}.jsonl`), row(16, 5) + row(32, 25));

    const a = await claudeUsage(f.homes.a!, usageAttribution(A, later, BOTH));
    const b = await claudeUsage(f.homes.b!, usageAttribution(B, later, BOTH));
    // a: its turn at 20:45 and the parent's at 20:05. The history is shared, the fork not read.
    expect(a).toEqual({ ...usage(8 + 16, 2), shared: usage(1 + 2, 2) });
    // b: its turns at 20:25 in both. The history and the fork's copy are shared, never its own.
    expect(b).toEqual({ ...usage(4 + 32, 2), shared: usage(1 + 2 + 16, 3) });
  });

  /** The usage route over the given accounts of the profile, reading the test's runs. */
  function usageRoute(
    list: Array<{ id: number; label: string; home: string; agent?: string }>,
    rows: ConversationRunRow[],
  ) {
    const accounts = list.map(({ id, label, home, agent }) => ({
      id,
      profile_id: 'default',
      agent_type: agent ?? 'claude-code',
      label,
      config_dir: home,
      logged_in: false,
      created_at: '2026-12-11T19:00:00.000Z',
    }));
    const routes = accountRoutes({
      accounts: {
        get: (id: number) => accounts.find((account) => account.id === id)!,
        list: (profile: string) => accounts.filter((account) => account.profile_id === profile),
      },
      adapters: { get: () => claudeCode },
      sessions: {
        usageForAccount: () => ({
          session_count: 1,
          active_session_count: 0,
          last_activity_at: null,
        }),
        conversationRunsPage: (profile: string, agent: string, after: number) => ({
          rows: profile === 'default' && agent === 'claude-code' && after === 0 ? rows : [],
          next: null,
        }),
      },
      // The first read waits for its scan, which ends at once on these few files.
      historyFirstWaitMs: 60_000,
    } as unknown as AccountRouteDeps);
    return async (id: number) => (await routes.request(`/${id}/usage`)).json();
  }

  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
  const runRows: ConversationRunRow[] = [...runs].flatMap(([ref, list]) =>
    list.map((run) => ({
      ref,
      account_id: run.account,
      created_at: iso(run.from)!,
      ended_at: iso(run.until),
    })),
  );

  it('answers each account its own turns at the usage route, and the shared ones apart', async () => {
    const f = await store(['a', 'b']);
    await writeFile(
      join(f.shared, `${MOVED}.jsonl`),
      row(1, 5) + row(2, 15) + row(4, 25) + row(8, 45),
    );
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(16, 5));
    const read = usageRoute(
      [
        { id: A, label: 'a', home: f.homes.a! },
        { id: B, label: 'b', home: f.homes.b! },
      ],
      runRows,
    );
    const a = await read(A);
    const b = await read(B);
    expect(a).toMatchObject({ agent_usage: usage(1 + 8 + 16, 3), agent_usage_shared: usage(2, 1) });
    expect(b).toMatchObject({ agent_usage: usage(4, 1), agent_usage_shared: usage(2, 1) });
    // The own totals carry nothing of the split.
    expect(a.agent_usage).not.toHaveProperty('shared');
  });

  it('answers a profile’s only Claude account every turn it reads that nobody else answered', async () => {
    const f = await store(['a']);
    await writeFile(join(f.shared, `${UNKNOWN}.jsonl`), row(1, 5) + row(2, null));
    await writeFile(join(f.shared, `${STAYED}.jsonl`), row(4, 5));
    // An account of another agent shares no Claude conversations.
    const read = usageRoute(
      [
        { id: A, label: 'a', home: f.homes.a! },
        { id: 9, label: 'c', home: join(f.root, 'c'), agent: 'codex' },
      ],
      runRows,
    );
    expect(await read(A)).toMatchObject({
      agent_usage: usage(1 + 2 + 4, 3),
      agent_usage_shared: usage(0, 0),
    });
  });
});
