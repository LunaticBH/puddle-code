/**
 * The import service (memory and history M4), through the real history worker
 * built from source (`history-worker.ts`). One import per profile, staging
 * removed after every ending a worker can have, cancel at a boundary, drain,
 * and the event-loop delay gate of roadmap section 4.3 while one large
 * conversation is imported.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readManifest } from '../../../src/history/archive/manifest.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import { historyPaths } from '../../../src/history/paths.js';
import {
  HistoryImportService,
  STAGED_IMPORT_MS,
  type HistoryImportServiceOptions,
  type ImportEnd,
  type ImportProgressEvent,
} from '../../../src/history/import/service.js';
import type { ImportInput } from '../../../src/history/import/run.js';
import { exportZip, uuidFor, type ExportZipContents } from '../../helpers/claude-export.js';
import { chat } from '../../helpers/history-archive.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { startHistoryWorker } from '../../helpers/history-worker-start.js';
import { testImportContract } from '../../helpers/history-worker-tasks.js';
import type { HistoryWorkersOptions } from '../../../src/history/worker/pool.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const P1 = 'aaaaaaaaaa';
const P2 = 'bbbbbbbbbb';
const ACCOUNT = { id: 1, label: 'Account one' };

const dirs: string[] = [];
const services: HistoryImportService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.drain();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Faults {
  probe?: 'ok' | 'critical' | 'throws';
  checkBytes?: number;
  renderBytes?: number;
  exitAfter?: number;
  throwAfter?: number;
  waitAfter?: number;
  whileReading?: 'exit' | 'hoard' | 'spin';
}

function setup(
  options: {
    faults?: Faults;
    product?: boolean;
    pool?: HistoryWorkersOptions;
  } & Partial<HistoryImportServiceOptions> = {},
) {
  const profilesDir = mkdtempSync(join(tmpdir(), 'puddle-history-service-'));
  dirs.push(profilesDir);
  const workers = harness.pool(options.pool);
  const progress: ImportProgressEvent[] = [];
  const ends: ImportEnd[] = [];
  // Waiters are checked on each event as it arrives: no timer polls for them.
  const waiters: Array<{ test: (event: ImportProgressEvent) => boolean; resolve: () => void }> = [];
  const { faults, product, pool: _pool, ...rest } = options;
  const service = new HistoryImportService({
    workers,
    profilesDir,
    admission: async () => {},
    onProgress: (event) => {
      progress.push(event);
      for (const waiter of [...waiters]) {
        if (!waiter.test(event)) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    onEnd: (end) => ends.push(end),
    ...(product
      ? {}
      : {
          contract: testImportContract,
          taskInput: (input: ImportInput) => ({ ...input, faults: faults ?? {} }) as ImportInput,
        }),
    ...rest,
  });
  services.push(service);
  const imports = (profile: string) => {
    try {
      return readdirSync(historyPaths(profilesDir, profile).imports);
    } catch {
      return [];
    }
  };
  /** Stages an export for `profile` and runs it. */
  async function start(profile: string, contents: ExportZipContents) {
    const staged = await service.createStaging(profile);
    const part = join(staged.dir, 'part-1.zip');
    await exportZip(part, contents);
    return {
      id: staged.id,
      done: service.run(profile, staged.id, { parts: [part], account: ACCOUNT }),
    };
  }
  const nextProgress = (test: (event: ImportProgressEvent) => boolean) =>
    new Promise<void>((resolve) => {
      if (progress.some(test)) resolve();
      else waiters.push({ test, resolve });
    });
  return { profilesDir, workers, service, progress, ends, imports, start, nextProgress };
}

const chats = (n: number) => ({ conversations: Array.from({ length: n }, (_, i) => chat(i + 1)) });

describe('one import per profile', () => {
  it('refuses a second import of one profile while another profile runs', async () => {
    const world = setup({ product: true });
    const first = await world.service.createStaging(P1);
    await expect(world.service.createStaging(P1)).rejects.toMatchObject({
      code: 'history_import_running',
    });
    const other = await world.start(P2, chats(2));
    expect((await other.done).status).toBe('completed');
    expect(world.service.status(P1)).toEqual({ state: 'staged', id: first.id, last: null });
    expect(await world.service.discardStaging(P1, first.id)).toBe(true);
    expect(world.imports(P1)).toEqual([]);
    expect(world.service.status(P2)).toEqual({ state: 'idle', last: other.id });
  });

  it('refuses to run an id it did not stage', async () => {
    const world = setup({ product: true });
    await expect(
      world.service.run(P1, '0123456789abcdef', { parts: ['x'], account: null }),
    ).rejects.toMatchObject({ code: 'history_import_unknown' });
  });

  it('maps a storage refusal at admission to a typed error and keeps no staging', async () => {
    const world = setup({
      product: true,
      admission: async () => {
        throw Object.assign(new Error('full'), { code: 'storage_critical' });
      },
    });
    await expect(world.service.createStaging(P1)).rejects.toMatchObject({
      code: 'history_import_storage_full',
    });
    expect(world.imports(P1)).toEqual([]);
    // The profile was not left reserved.
    expect(world.service.status(P1)).toEqual({ state: 'idle', last: null });
  });
});

describe('a staged import that never runs', () => {
  it('expires after its deadline, so the profile can import again', async () => {
    let now = Date.UTC(2026, 11, 16);
    const world = setup({ product: true, clock: () => now });
    const abandoned = await world.service.createStaging(P1);
    now += STAGED_IMPORT_MS - 1;
    await expect(world.service.createStaging(P1)).rejects.toMatchObject({
      code: 'history_import_running',
    });
    expect(world.service.status(P1)).toMatchObject({ state: 'staged', id: abandoned.id });
    now += 1;
    expect(world.service.status(P1)).toEqual({ state: 'idle', last: null });
    await expect(
      world.service.run(P1, abandoned.id, { parts: [join(abandoned.dir, 'a.zip')], account: null }),
    ).rejects.toMatchObject({ code: 'history_import_unknown' });
    const next = await world.service.createStaging(P1);
    expect(world.imports(P1)).toEqual([next.id]);
  });
});

describe('stale staging removal', () => {
  it('does nothing while the profile has an import, and removes leftovers otherwise', async () => {
    const world = setup({ product: true });
    const staged = await world.service.createStaging(P1);
    writeFileSync(join(staged.dir, 'part-1.zip'), 'uploading');
    expect(await world.service.removeStale(P1)).toEqual({ removed: 0, failed: 0 });
    expect(world.imports(P1)).toEqual([staged.id]);
    expect(await world.service.discardStaging(P1, staged.id)).toBe(true);
    const imports = historyPaths(world.profilesDir, P1).imports;
    mkdirSync(join(imports, 'ffffffffffffffff', 'spool'), { recursive: true });
    expect(await world.service.removeStale(P1)).toEqual({ removed: 1, failed: 0 });
    expect(world.imports(P1)).toEqual([]);
  });
});

describe('the parts of a run', () => {
  it('must lie directly in the staging folder, never in its spool or elsewhere', async () => {
    const world = setup({ product: true });
    const staged = await world.service.createStaging(P1);
    const outside = join(world.profilesDir, 'elsewhere.zip');
    writeFileSync(outside, 'not staged');
    for (const part of [
      outside,
      join(staged.spool, 'part-1.zip'),
      staged.spool,
      join(staged.dir, '..', 'part-1.zip'),
      'part-1.zip',
    ]) {
      await expect(
        world.service.run(P1, staged.id, { parts: [part], account: null }),
      ).rejects.toMatchObject({ code: 'history_path_unsafe' });
    }
    // A refused run leaves the import staged, to run or discard.
    expect(world.service.status(P1)).toMatchObject({ state: 'staged', id: staged.id });
    expect(await world.service.discardStaging(P1, staged.id)).toBe(true);
  });
});

describe('staging is removed', () => {
  const endings: Array<{ name: string; faults: Faults; status: string; error: string | null }> = [
    { name: 'success', faults: {}, status: 'completed', error: null },
    {
      name: 'a thrown task',
      faults: { throwAfter: 1 },
      status: 'failed',
      error: 'history_worker_task_failed',
    },
    {
      name: 'a storage stop',
      faults: { probe: 'critical', checkBytes: 1 },
      status: 'storage_full',
      error: 'history_import_storage_full',
    },
    {
      name: 'a killed worker',
      faults: { exitAfter: 1 },
      status: 'failed',
      error: 'history_worker_failed',
    },
  ];
  for (const ending of endings) {
    it(`after ${ending.name}`, async () => {
      const world = setup({ faults: ending.faults });
      const run = await world.start(P1, chats(3));
      const end = await run.done;
      expect(end).toMatchObject({
        status: ending.status,
        error: ending.error,
        stagingRemoved: true,
      });
      expect(world.imports(P1)).toEqual([]);
      expect(world.ends).toEqual([end]);
      expect(world.service.status(P1)).toEqual({ state: 'idle', last: run.id });
      expect(JSON.stringify(end)).not.toContain('MARKER');
    });
  }

  it('after a cancel, which stops at a boundary with the manifest listing exactly the chats written', async () => {
    const world = setup({ faults: { waitAfter: 2 } });
    const run = await world.start(P1, chats(5));
    await world.nextProgress((event) => event.progress.done >= 2);
    expect(world.service.status(P1)).toMatchObject({ state: 'running', id: run.id });
    expect(world.service.cancel(P1)).toBe(true);
    const end = await run.done;
    expect(end).toMatchObject({ status: 'cancelled', error: null, stagingRemoved: true });
    expect(end.summary?.counts.new).toBe(2);
    expect(world.imports(P1)).toEqual([]);
    const manifest = await readManifest(
      nodeArchiveFs,
      join(historyPaths(world.profilesDir, P1).claudeApp, 'manifest.jsonl'),
    );
    expect(manifest.state).toBe('ok');
    if (manifest.state === 'ok')
      expect([...manifest.entries.keys()]).toEqual([uuidFor(1), uuidFor(2)]);
    expect(JSON.stringify(world.progress)).not.toContain('MARKER');
  });

  it('left by a crash, at the next createStaging', async () => {
    const world = setup({ product: true });
    const imports = historyPaths(world.profilesDir, P1).imports;
    mkdirSync(join(imports, 'ffffffffffffffff', 'spool'), { recursive: true });
    writeFileSync(join(imports, 'ffffffffffffffff', 'part-1.zip'), 'left');
    writeFileSync(join(imports, 'stray'), 'left');
    const staged = await world.service.createStaging(P1);
    expect(world.imports(P1)).toEqual([staged.id]);
  });
});

/**
 * Descriptors this process and its child processes (the history workers) hold
 * open on a path under `dir`. Linux only.
 */
function openUnder(dir: string): number {
  const pids = ['self'];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      // The parent id is the second field after the command, which ends at the last ')'.
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (ppid === process.pid) pids.push(entry);
    } catch {
      // Ended while listed.
    }
  }
  let count = 0;
  for (const pid of pids) {
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        if (readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith(dir)) count++;
      } catch {
        // Closed while listed.
      }
    }
  }
  return count;
}

describe('a worker that ends while a part is open (X2, F17)', () => {
  const cases: Array<{
    name: string;
    fault: Faults['whileReading'];
    pool?: HistoryWorkersOptions;
  }> = [
    { name: 'exits', fault: 'exit' },
    {
      name: 'runs out of memory',
      fault: 'hoard',
      pool: { resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 } },
    },
    { name: 'is terminated after the drain deadline', fault: 'spin', pool: { drainMs: 200 } },
  ];
  for (const ending of cases) {
    it(`closes the part and removes the staging when it ${ending.name}`, async () => {
      const world = setup({
        faults: { whileReading: ending.fault },
        ...(ending.pool ? { pool: ending.pool } : {}),
      });
      const imports = historyPaths(world.profilesDir, P1).imports;
      const run = await world.start(P1, chats(3));
      if (ending.fault === 'spin') {
        // Only a precondition: a cold worker process start can outlast the default second.
        await vi.waitFor(() => expect(readdirSync(join(imports, run.id))).toContain('spinning'), {
          timeout: 10_000,
          interval: 10,
        });
        // The part is open while the worker blocks.
        if (process.platform === 'linux') expect(openUnder(imports)).toBeGreaterThan(0);
        await world.service.drain();
      }
      const end = await run.done;
      expect(end).toMatchObject({ status: 'failed', stagingRemoved: true });
      expect(world.imports(P1)).toEqual([]);
      // A part's descriptor goes with the worker: none is left naming the staging folder.
      if (process.platform === 'linux') expect(openUnder(imports)).toBe(0);
    });
  }
});

describe('drain', () => {
  it('resolves only when the staging is gone and the worker has ended', async () => {
    const world = setup({ faults: { waitAfter: 1 } });
    const run = await world.start(P1, chats(3));
    await world.nextProgress((event) => event.progress.done >= 1);
    expect(world.workers.threads()).toBe(1);
    await world.service.drain();
    expect(world.imports(P1)).toEqual([]);
    expect(world.workers.threads()).toBe(0);
    const end = await run.done;
    expect(end.status).toBe('cancelled');
    await expect(world.service.createStaging(P2)).rejects.toMatchObject({
      code: 'history_import_draining',
    });
    world.service.resume();
    const staged = await world.service.createStaging(P2);
    expect(await world.service.discardStaging(P2, staged.id)).toBe(true);
  });
});

describe('the event-loop delay gate', () => {
  it('holds while one large conversation is imported', async (ctx) => {
    const world = setup({ product: true });
    // One conversation of 4,000 messages of about 2 KiB each: about 8 MiB of text.
    const body = (i: number) => `TEXT-MARKER ${i} ${'lorem ipsum dolor sit amet '.repeat(75)}`;
    const big = chat(1, { messages: 4000, text: body });
    const staged = await world.service.createStaging(P1);
    const part = join(staged.dir, 'part-1.zip');
    await exportZip(part, { conversations: [big] });
    // The worker starts before the window: its one-off start is gated by its
    // own case in `worker/stop.test.ts`, not by this import's gate.
    const worker = await startHistoryWorker(world.workers, P1);
    let ms = 0;
    const { result, verdict } = await gateLoopDelay(async () => {
      const started = performance.now();
      const end = await world.service.run(P1, staged.id, { parts: [part], account: ACCOUNT });
      ms = performance.now() - started;
      return end;
    });
    await worker.expectSameWorker();
    // Opt-in measurement record for the acceptance file.
    const report = process.env.PUDDLE_HISTORY_IMPORT_REPORT;
    if (report) writeFileSync(report, `${JSON.stringify({ ms, verdict }, null, 2)}\n`);
    expect(result).toMatchObject({ status: 'completed', stagingRemoved: true });
    expect(result.summary?.counts.new).toBe(1);
    expectLoopDelayGate(verdict, (note) => ctx.skip(note));
  });
});
