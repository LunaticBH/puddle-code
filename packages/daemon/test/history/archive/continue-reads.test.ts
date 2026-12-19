import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTINUE_ESTIMATE_CACHE,
  CONTINUE_ROOM_SCAN_MS,
} from '../../../src/history/archive/continue-reads.js';
import { lookupManifestEntry } from '../../../src/history/archive/manifest-entry.js';
import {
  MANIFEST_FILE,
  writeManifest,
  type ManifestEntry,
} from '../../../src/history/archive/manifest.js';
import {
  HISTORY_READ_WAIT_MS,
  HistoryArchive,
  type HistoryArchiveOptions,
} from '../../../src/history/archive/service.js';
import { nodeTextReaderFs, type TextReaderFs } from '../../../src/history/archive/text-reader.js';
import { HistoryError } from '../../../src/history/errors.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import type { HistoryWorkers } from '../../../src/history/worker/pool.js';
import { CONTINUE_ARTIFACT_FILES } from '../../../src/history/continue/limits.js';
import {
  artifactToolUse,
  assistant,
  conversation,
  human,
  textBlock,
  timeAt,
  uuidFor,
} from '../../helpers/claude-export.js';
import {
  ACCOUNT,
  archiveWorld,
  chat,
  codeError,
  hookedFs,
  noWaitRetry,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { historyWorkerHarness, manualClock } from '../../helpers/history-worker.js';
import { untilCancelledContract } from '../../helpers/history-worker-tasks.js';

/**
 * The archive reads the continue preflight uses (memory and history M16b):
 * a chat's facts, its manifest record, the counted estimate and the artifact
 * folder's bytes, each with its caches. The manual clock goes to the archive
 * only, never to the worker pool, whose idle timer would show in `pending()`.
 */
const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  world?.dispose();
  world = undefined;
  expect(logged.filter((line) => /TITLE-MARKER|TEXT-MARKER/.test(line))).toEqual([]);
});

const UUID = uuidFor(1);
const ESTIMATE = {
  parts: 1,
  tokens: 2,
  complete: true,
  artifacts: {
    to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
    recovered: 0,
    held: 0,
    too_large: 0,
    missing: 0,
  },
};

interface Reads {
  archive: HistoryArchive;
  clock: ReturnType<typeof manualClock>;
  busy: { value: boolean };
  runs: string[];
  /** Opens of the manifest through the archive's file system. */
  manifestOpens(): number;
  fsCalls: Array<[string, string]>;
}

function reads(
  w: ArchiveWorld,
  workers: Pick<HistoryWorkers, 'run'>,
  options: Partial<HistoryArchiveOptions> = {},
): Reads {
  const clock = manualClock();
  const busy = { value: false };
  const runs: string[] = [];
  const fs = hookedFs(() => {});
  const archive = new HistoryArchive({
    profilesDir: w.profilesDir,
    workers: {
      run: (profile, contract, input, opts) => {
        runs.push(contract.name);
        return workers.run(profile, contract, input, opts);
      },
    },
    clock,
    importBusy: () => busy.value,
    archiveFs: fs,
    ...options,
  });
  const manifest = join(w.paths.claudeApp, MANIFEST_FILE);
  return {
    archive,
    clock,
    busy,
    runs,
    manifestOpens: () =>
      fs.calls.filter(([call, path]) => call === 'open' && path === manifest).length,
    fsCalls: fs.calls,
  };
}

/** A worker that answers `reply` without a thread. */
function stub(reply: (n: number) => Promise<unknown>): Pick<HistoryWorkers, 'run'> {
  let n = 0;
  return {
    run: (async (
      _profile: string,
      _contract: unknown,
      _input: unknown,
      opts?: { onStart?: () => void },
    ) => {
      opts?.onStart?.();
      return reply(++n);
    }) as unknown as HistoryWorkers['run'],
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function digestOf(w: ArchiveWorld, n = 1): string {
  return /^source_digest: "(sha256:[0-9a-f]{64})"$/m.exec(w.read(w.chatPath(n)))![1]!;
}

function withArtifacts(count: number, n = 1) {
  return conversation({
    uuid: uuidFor(n),
    name: `TITLE-MARKER ${n}`,
    created_at: timeAt(0),
    updated_at: timeAt(1),
    chat_messages: [
      human(n * 1000, [textBlock('TEXT-MARKER ask')]),
      assistant(
        n * 1000 + 1,
        Array.from({ length: count }, (_, i) =>
          artifactToolUse('create', {
            id: `a${i}`,
            title: `notes ${i}`,
            type: 'text/plain',
            content: `TEXT-MARKER body ${i} ${'x'.repeat(100 * (i + 1))}`,
          }),
        ),
      ),
    ],
  });
}

async function rewriteManifest(w: ArchiveWorld, change: (entry: ManifestEntry) => ManifestEntry) {
  const found = await lookupManifestEntry(w.paths.claudeApp, UUID);
  if (found.lookup.state !== 'found') throw new Error('no entry');
  const done = await writeManifest(
    nodeArchiveFs,
    w.paths.claudeApp,
    new Map([[UUID, change(found.lookup.entry)]]),
    noWaitRetry(process.platform),
  );
  expect(done).toBe('done');
}

describe('continueFacts', () => {
  it("answers the chat file's size, digest and identity", async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    const stats = statSync(world.chatPath(1), { bigint: true });
    expect(facts).toEqual({
      size: Number(stats.size),
      source_digest: digestOf(world),
      identity: `${stats.dev}:${stats.ino}:${stats.size}`,
    });
    const missing = await r.archive.continueFacts(PROFILE, uuidFor(9)).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(HistoryError);
    expect((missing as HistoryError).code).toBe('history_archive_missing');
    expect(r.clock.pending()).toBe(0);
  });
});

describe('importRecord', () => {
  it('answers import_running while an import runs, and opens nothing', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    r.busy.value = true;
    expect(await r.archive.importRecord(PROFILE, UUID, digestOf(world))).toEqual({
      state: 'unknown',
      reason: 'import_running',
    });
    expect(r.fsCalls).toEqual([]);
  });

  it('answers the record for this version of the chat only', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] }, { account: ACCOUNT });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    expect(await r.archive.importRecord(PROFILE, UUID, digestOf(world))).toEqual({
      state: 'known',
      account_id: 3,
      account_label: 'Account three',
      continued: [],
      continued_total: 0,
    });
    expect(await r.archive.importRecord(PROFILE, UUID, `sha256:${'f'.repeat(64)}`)).toEqual({
      state: 'unknown',
      reason: 'archive_changed',
    });
    expect(await r.archive.importRecord(PROFILE, uuidFor(9), digestOf(world))).toEqual({
      state: 'unknown',
      reason: 'not_recorded',
    });
    writeFileSync(join(world.paths.claudeApp, MANIFEST_FILE), 'not json\n');
    expect(await r.archive.importRecord(PROFILE, UUID, digestOf(world))).toEqual({
      state: 'unknown',
      reason: 'manifest_unreadable',
    });
  });

  it('keeps 51 continued records and the total', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const continued = Array.from({ length: 80 }, (_, i) => ({
      project_id: i.toString(16).padStart(10, '0'),
      created: '2026-12-19T10:00:00.000Z',
    }));
    await rewriteManifest(world, (entry) => ({ ...entry, continued }));
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    const record = await r.archive.importRecord(PROFILE, UUID, digestOf(world));
    expect(record.state).toBe('known');
    if (record.state !== 'known') return;
    expect(record.continued).toEqual(continued.slice(0, 51));
    expect(record.continued_total).toBe(80);
    // From the cache, the same.
    expect(await r.archive.importRecord(PROFILE, UUID, digestOf(world))).toEqual(record);
    expect(r.manifestOpens()).toBe(1);
  });

  it('caches lookups by the manifest signature, bounded, and forgets a profile that ends', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    const digest = digestOf(world);
    await r.archive.importRecord(PROFILE, UUID, digest);
    await r.archive.importRecord(PROFILE, UUID, digest);
    expect(r.manifestOpens()).toBe(1);

    await rewriteManifest(world, (entry) => ({
      ...entry,
      continued: [{ project_id: 'a1b2c3d4e5', created: '2026-12-19T10:00:00.000Z' }],
    }));
    const changed = await r.archive.importRecord(PROFILE, UUID, digest);
    expect(r.manifestOpens()).toBe(2);
    expect(changed.state === 'known' && changed.continued_total).toBe(1);

    // 256 other chats push the first out.
    for (let n = 100; n < 356; n++) await r.archive.importRecord(PROFILE, uuidFor(n), digest);
    const before = r.manifestOpens();
    await r.archive.importRecord(PROFILE, UUID, digest);
    expect(r.manifestOpens()).toBe(before + 1);
    await r.archive.importRecord(PROFILE, UUID, digest);
    expect(r.manifestOpens()).toBe(before + 1);

    const release = await r.archive.end(PROFILE);
    release();
    await r.archive.importRecord(PROFILE, UUID, digest);
    expect(r.manifestOpens()).toBe(before + 2);
    expect(r.clock.pending()).toBe(0);
  });
});

describe('continueEstimate', () => {
  it('counts in the worker once per chat version, sharing a count in flight', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 4 }), chat(2)] });
    const r = reads(world, harness.pool());
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    const first = await r.archive.continueEstimate(PROFILE, UUID, facts);
    expect(first.state).toBe('known');
    if (first.state !== 'known') return;
    expect(first.complete).toBe(true);
    expect(first.parts).toBeGreaterThan(0);
    expect(await r.archive.continueEstimate(PROFILE, UUID, facts)).toEqual(first);
    expect(r.runs).toEqual(['continue-estimate']);

    const other = await r.archive.continueFacts(PROFILE, uuidFor(2));
    const [a, b] = await Promise.all([
      r.archive.continueEstimate(PROFILE, uuidFor(2), other),
      r.archive.continueEstimate(PROFILE, uuidFor(2), other),
    ]);
    expect(a).toEqual(b);
    expect(r.runs).toHaveLength(2);

    // A new version of the chat counts again, and the older one's key is gone.
    await world.importExport({ conversations: [chat(1, { messages: 6 }), chat(2)] });
    const grown = await r.archive.continueFacts(PROFILE, UUID);
    expect(grown.source_digest).not.toBe(facts.source_digest);
    expect((await r.archive.continueEstimate(PROFILE, UUID, grown)).state).toBe('known');
    expect(r.runs).toHaveLength(3);
    expect(await r.archive.continueEstimate(PROFILE, UUID, facts)).toEqual({
      state: 'unknown',
      reason: 'archive_changed',
    });
    expect(r.runs).toHaveLength(4);
    expect(r.clock.pending()).toBe(0);
  });

  it('counts again after a rewrite with the same digest pulled a held artifact', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts(1)] });
    // The artifact folder goes, so the chat's artifact is held.
    rmSync(join(world.paths.artifacts, UUID), { recursive: true, force: true });
    const r = reads(world, harness.pool());
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    const held = await r.archive.continueEstimate(PROFILE, UUID, facts);
    expect(held.state === 'known' && held.artifacts.recovered).toBe(0);

    const again = await world.importExport({ conversations: [withArtifacts(1)] });
    expect(again.summary.counts.rerendered).toBe(1);
    const rewritten = await r.archive.continueFacts(PROFILE, UUID);
    expect(rewritten.source_digest).toBe(facts.source_digest);
    expect(rewritten.identity).not.toBe(facts.identity);
    const pulled = await r.archive.continueEstimate(PROFILE, UUID, rewritten);
    expect(r.runs).toHaveLength(2);
    expect(pulled.state === 'known' && pulled.artifacts.recovered).toBe(1);
  });

  it(`keeps at most ${CONTINUE_ESTIMATE_CACHE} counts, incomplete ones too, and never a failure`, async () => {
    world = archiveWorld();
    await world.importExport({
      conversations: Array.from({ length: CONTINUE_ESTIMATE_CACHE + 1 }, (_, i) => chat(i + 1)),
    });
    let fail = false;
    const r = reads(
      world,
      stub(async () => {
        if (fail) throw new HistoryError('history_unavailable');
        return { ...ESTIMATE, complete: false };
      }),
    );
    const factsOf = (n: number) => r.archive.continueFacts(PROFILE, uuidFor(n));
    const first = await r.archive.continueEstimate(PROFILE, uuidFor(1), await factsOf(1));
    expect(first).toEqual({ state: 'known', ...ESTIMATE, complete: false });
    await r.archive.continueEstimate(PROFILE, uuidFor(1), await factsOf(1));
    expect(r.runs).toHaveLength(1);
    for (let n = 2; n <= CONTINUE_ESTIMATE_CACHE + 1; n++)
      await r.archive.continueEstimate(PROFILE, uuidFor(n), await factsOf(n));
    expect(r.runs).toHaveLength(CONTINUE_ESTIMATE_CACHE + 1);
    await r.archive.continueEstimate(PROFILE, uuidFor(1), await factsOf(1));
    expect(r.runs).toHaveLength(CONTINUE_ESTIMATE_CACHE + 2);

    fail = true;
    const facts = await factsOf(2);
    // Chat 2 was pushed out by chat 1's return, so both of these run.
    expect(await r.archive.continueEstimate(PROFILE, uuidFor(2), facts)).toEqual({
      state: 'unknown',
      reason: 'unavailable',
    });
    expect(await r.archive.continueEstimate(PROFILE, uuidFor(2), facts)).toEqual({
      state: 'unknown',
      reason: 'unavailable',
    });
    expect(r.runs).toHaveLength(CONTINUE_ESTIMATE_CACHE + 4);
    expect(r.clock.pending()).toBe(0);
  });

  it('answers history_busy when the worker does not start it in time, leaving the held task', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const pool = harness.pool();
    const r = reads(world, pool);
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    const blocker = new AbortController();
    let started!: () => void;
    let held = false;
    const holding = pool
      .run(
        PROFILE,
        untilCancelledContract,
        {},
        {
          signal: blocker.signal,
          onProgress: () => started(),
        },
      )
      .catch((error: unknown) => error)
      .finally(() => (held = true));
    await new Promise<void>((resolve) => (started = resolve));
    const answer = r.archive.continueEstimate(PROFILE, UUID, facts);
    while (r.clock.pending() < 1) await settle();
    r.clock.advance(HISTORY_READ_WAIT_MS);
    expect(await answer).toEqual({ state: 'unknown', reason: 'history_busy' });
    await settle();
    expect(held).toBe(false);
    expect(r.clock.pending()).toBe(0);
    blocker.abort();
    await holding;
  });

  it('asks no worker while an import runs', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    r.busy.value = true;
    expect(await r.archive.continueEstimate(PROFILE, UUID, facts)).toEqual({
      state: 'unknown',
      reason: 'import_running',
    });
    expect(r.runs).toEqual([]);
  });

  it('turns history errors into reasons', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const cases: Array<[HistoryError, string]> = [
      [
        new HistoryError('history_archive_changed', { reason: 'artifact_folder' }),
        'too_many_artifacts',
      ],
      [new HistoryError('history_archive_changed'), 'archive_changed'],
      [new HistoryError('history_archive_missing'), 'archive_changed'],
      [new HistoryError('history_busy'), 'history_busy'],
      [new HistoryError('history_worker_draining'), 'stopped'],
      [new HistoryError('history_import_draining'), 'stopped'],
      [new HistoryError('history_continue_cancelled'), 'stopped'],
      [new HistoryError('history_worker_failed'), 'unavailable'],
    ];
    for (const [error, reason] of cases) {
      const r = reads(
        world,
        stub(async () => Promise.reject(error)),
      );
      const facts = await r.archive.continueFacts(PROFILE, UUID);
      expect(await r.archive.continueEstimate(PROFILE, UUID, facts), reason).toEqual({
        state: 'unknown',
        reason,
      });
    }
    const r = reads(
      world,
      stub(async () => Promise.reject(new TypeError('a programming error'))),
    );
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    await expect(r.archive.continueEstimate(PROFILE, UUID, facts)).rejects.toThrow(TypeError);
    const bad = reads(
      world,
      stub(async () => ({ ...ESTIMATE, parts: -1 })),
    );
    expect(await bad.archive.continueEstimate(PROFILE, UUID, facts)).toEqual({
      state: 'unknown',
      reason: 'unavailable',
    });
  });

  it('answers archive_changed and keeps nothing when the chat is replaced during the count', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 4 })] });
    const w = world;
    const r = reads(
      w,
      stub(async (n) => {
        if (n === 1) await w.importExport({ conversations: [chat(1, { messages: 6 })] });
        return ESTIMATE;
      }),
    );
    const facts = await r.archive.continueFacts(PROFILE, UUID);
    expect(await r.archive.continueEstimate(PROFILE, UUID, facts)).toEqual({
      state: 'unknown',
      reason: 'archive_changed',
    });
    const now = await r.archive.continueFacts(PROFILE, UUID);
    expect((await r.archive.continueEstimate(PROFILE, UUID, now)).state).toBe('known');
    expect(r.runs).toHaveLength(2);
  });
});

describe('artifactBytes', () => {
  function textFs(
    hook: { readdir?: (path: string) => string[] | undefined; lstat?: (path: string) => void } = {},
  ): TextReaderFs & { lstats: string[]; readdirs: string[] } {
    const lstats: string[] = [];
    const readdirs: string[] = [];
    return {
      lstats,
      readdirs,
      lstat: async (path) => {
        lstats.push(path);
        hook.lstat?.(path);
        return nodeTextReaderFs.lstat(path);
      },
      realpath: nodeTextReaderFs.realpath,
      readdir: async (path) => {
        readdirs.push(path);
        return hook.readdir?.(path) ?? nodeTextReaderFs.readdir(path);
      },
      open: nodeTextReaderFs.open,
    };
  }

  it('sums the regular files in the chat artifact folder', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts(3), chat(2)] });
    const folder = join(world.paths.artifacts, UUID);
    const names = readdirSync(folder);
    expect(names.filter((name) => /^\d+-/.test(name))).toHaveLength(3);
    const sum = names.reduce((total, name) => total + statSync(join(folder, name)).size, 0);
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    expect(await r.archive.artifactBytes(PROFILE, UUID)).toEqual({ state: 'known', bytes: sum });
    expect(await r.archive.artifactBytes(PROFILE, uuidFor(2))).toEqual({
      state: 'known',
      bytes: 0,
    });

    // A folder (a junction on Windows) inside adds nothing.
    mkdirSync(join(world.paths.root, 'elsewhere'));
    writeFileSync(join(world.paths.root, 'elsewhere', 'big'), 'x'.repeat(10_000));
    symlinkSync(join(world.paths.root, 'elsewhere'), join(folder, '9-link'), 'junction');
    mkdirSync(join(folder, '10-folder'));
    expect(await r.archive.artifactBytes(PROFILE, UUID)).toEqual({ state: 'known', bytes: sum });
    expect(r.clock.pending()).toBe(0);
  });

  it('answers too many names without measuring any', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts(1)] });
    const folder = join(world.paths.artifacts, UUID);
    const fs = textFs({
      readdir: (path) =>
        path === folder
          ? Array.from({ length: CONTINUE_ARTIFACT_FILES + 1 }, (_, i) => `${i + 1}-x.txt`)
          : undefined,
    });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
      { text: { fs } },
    );
    expect(await r.archive.artifactBytes(PROFILE, UUID)).toEqual({
      state: 'unknown',
      reason: 'too_many_artifacts',
    });
    expect(fs.lstats.filter((path) => path.startsWith(`${folder}${sep}`))).toEqual([]);
  });

  it('answers slow past its deadline and unreadable when a file cannot be measured', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts(3)] });
    let now = 0;
    const fs = textFs({ lstat: () => (now += CONTINUE_ROOM_SCAN_MS) });
    const slow = reads(
      world,
      stub(async () => ESTIMATE),
      { text: { fs }, elapsed: () => now },
    );
    expect(await slow.archive.artifactBytes(PROFILE, UUID)).toEqual({
      state: 'unknown',
      reason: 'artifacts_slow',
    });

    const folder = join(world.paths.artifacts, UUID);
    const denied = textFs({
      lstat: (path) => {
        if (path.startsWith(folder) && path !== folder) throw codeError('EACCES');
      },
    });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
      { text: { fs: denied } },
    );
    expect(await r.archive.artifactBytes(PROFILE, UUID)).toEqual({
      state: 'unknown',
      reason: 'artifacts_unreadable',
    });
  });

  it('lists nothing while an import runs', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts(1)] });
    const fs = textFs();
    const r = reads(
      world,
      stub(async () => ESTIMATE),
      { text: { fs } },
    );
    r.busy.value = true;
    expect(await r.archive.artifactBytes(PROFILE, UUID)).toEqual({
      state: 'unknown',
      reason: 'import_running',
    });
    expect([...fs.lstats, ...fs.readdirs]).toEqual([]);
  });
});

describe('the page header account id', () => {
  it('names the import account only when the route asks', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] }, { account: ACCOUNT });
    const r = reads(world, harness.pool());
    const plain = await r.archive.page(PROFILE, UUID, {});
    expect(plain.chat).not.toHaveProperty('account_id');
    const asked = await r.archive.page(PROFILE, UUID, {}, { importAccount: true });
    expect(asked.chat.account_id).toBe(3);
    expect({ ...asked, chat: { ...asked.chat, account_id: undefined } }).toEqual({
      ...plain,
      chat: { ...plain.chat, account_id: undefined },
    });

    writeFileSync(join(world.paths.claudeApp, MANIFEST_FILE), 'not json\n');
    const broken = await r.archive.page(PROFILE, UUID, {}, { importAccount: true });
    expect(broken.chat.account_id).toBeNull();
    expect({ ...broken, chat: { ...broken.chat, account_id: undefined } }).toEqual({
      ...plain,
      chat: { ...plain.chat, account_id: undefined },
    });
    expect(r.clock.pending()).toBe(0);
  });

  it('rejects a failed page only after the manifest is closed', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] }, { account: ACCOUNT });
    const manifest = join(world.paths.claudeApp, MANIFEST_FILE);
    let pageFailed!: () => void;
    const failed = new Promise<void>((resolve) => (pageFailed = resolve));
    const text: TextReaderFs = {
      ...nodeTextReaderFs,
      lstat: async (path) => {
        if (path.endsWith('.offsets')) {
          pageFailed();
          throw codeError('EACCES');
        }
        return nodeTextReaderFs.lstat(path);
      },
    };
    let opens = 0;
    let closes = 0;
    const archiveFs = {
      lstat: nodeArchiveFs.lstat,
      open: (async (...args: Parameters<typeof nodeArchiveFs.open>) => {
        if (String(args[0]) === manifest) {
          // The page's own read has failed before the manifest is open.
          await failed;
          for (let i = 0; i < 5; i++) await settle();
          opens++;
          const handle = await nodeArchiveFs.open(...args);
          const close = handle.close.bind(handle);
          handle.close = async () => {
            closes++;
            return close();
          };
          return handle;
        }
        return nodeArchiveFs.open(...args);
      }) as typeof nodeArchiveFs.open,
    };
    const r = reads(world, harness.pool(), { text: { fs: text }, archiveFs });
    const error = await r.archive
      .page(PROFILE, UUID, {}, { importAccount: true })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HistoryError);
    expect(opens).toBe(1);
    expect(closes).toBe(1);
  });
});

describe('a manifest written by hand', () => {
  it('is read as its record says', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] }, { account: null });
    const r = reads(
      world,
      stub(async () => ESTIMATE),
    );
    expect(await r.archive.importRecord(PROFILE, UUID, digestOf(world))).toMatchObject({
      state: 'known',
      account_id: null,
      account_label: null,
    });
    expect(readFileSync(join(world.paths.claudeApp, MANIFEST_FILE), 'utf8')).not.toBe('');
  });
});
