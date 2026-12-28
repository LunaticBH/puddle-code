import { execFileSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, root, startFixtureDaemon, stop } from './helpers.js';
import {
  afterInterruptedImport,
  busyImport,
  coldStarts,
  HISTORY_WORKER_FLAG,
  historyClient,
  historyFiles,
  reportMeasurements,
  syntheticExport,
  waitFor,
  WORKER_LIMIT_FLAGS,
  type HistoryClient,
  type WorkerProcess,
} from './helpers/history-workers.js';

/**
 * History work inside a running daemon on POSIX, on the harness of connection.test.ts: the
 * built daemon (`pnpm build`) as the fixture daemon process, the built CLI's frontend in a
 * temporary home with a sanitised environment, and only the gateway between them. The
 * fixture daemon is this test's own child, so it is stopped the way the harness stops it:
 * `SIGTERM` by its handle, which runs the daemon's own close. A replacement is started the
 * same way. Each history worker is the daemon's child, found by its command line in one
 * `ps` listing and never signalled here. Measurements are printed, not asserted.
 *
 * Skipped on Windows: this harness runs a POSIX shell and signals. The Windows file on the
 * shipped archive and its supervisor is windows-history-workers.test.ts.
 */
const posix = process.platform !== 'win32';
const entry = resolve(root, 'packages/daemon/dist/history/worker/entry.js');

/** Every history worker of this build's daemon, from one `ps` listing. */
function workers(): Promise<WorkerProcess[]> {
  const out = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,args='], {
    windowsHide: true,
    encoding: 'utf8',
  });
  const found: WorkerProcess[] = [];
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const commandLine = match[3]!;
    if (commandLine.includes(entry) && commandLine.includes(HISTORY_WORKER_FLAG))
      found.push({ pid: Number(match[1]), ppid: Number(match[2]), commandLine });
  }
  return Promise.resolve(found);
}

describe.runIf(posix)('history workers in a running daemon', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let client: HistoryClient;
  let daemon: ChildProcess;
  const daemons: ChildProcess[] = [];
  let exportFile: string;
  const measured: Record<string, unknown> = {};

  beforeAll(async () => {
    f = await fixture();
    daemon = f.daemon;
    daemons.push(daemon);
    client = historyClient(f.origin, f.credential);
    exportFile = join(f.home, 'export.zip');
    measured.exportBytes = await syntheticExport(exportFile, 1500);
  }, 120_000);

  afterAll(async () => {
    if (f === undefined) return;
    reportMeasurements(measured);
    await f.close();
    for (const child of daemons) await stop(child);
    // A worker whose daemon has gone ends on its closed channel. None may be left.
    const left = await waitFor(workers, (list) => list.length === 0, 'no worker left', 30_000, 250)
      .then(() => [])
      .catch(async () => workers());
    rmSync(f.home, { recursive: true, force: true });
    expect(left).toEqual([]);
  }, 120_000);

  /** The harness's stop: `SIGTERM` by the handle, then the daemon's exit. */
  async function stopDaemon(): Promise<number> {
    const started = performance.now();
    await stop(daemon);
    return Math.round(performance.now() - started);
  }

  async function startDaemon(): Promise<void> {
    daemon = (await startFixtureDaemon(f.home)).daemon;
    daemons.push(daemon);
    await waitFor(
      () => f.state(),
      (state) => state.upstream === 'ready',
      'the gateway reaching the new daemon',
      60_000,
      100,
    );
  }

  function expectChildOfDaemon(worker: WorkerProcess): void {
    expect(worker.ppid).toBe(daemon.pid);
    for (const flag of WORKER_LIMIT_FLAGS) expect(worker.commandLine).toContain(flag);
  }

  it('serves history from a worker process that closes when idle', async () => {
    expect(await workers()).toEqual([]);
    const profile = await client.newProfile('inside', 'fake');
    expect(await workers()).toEqual([]);
    const starts = await coldStarts(client, profile, {
      count: 5,
      workers,
      seen: (worker) => Promise.resolve(expectChildOfDaemon(worker)),
      goneWithinMs: 60_000,
      pollMs: 100,
    });
    measured.coldStarts = starts;
    for (const start of starts) expect(start.goneAfterMs).toBeGreaterThan(10_000);
  }, 300_000);

  it('leaves no worker when the daemon stops beside an idle one', async () => {
    const profile = await client.newProfile('idle', 'fake');
    expect((await client.search(profile)).ok).toBe(true);
    const [worker] = await workers();
    expect(worker).toBeDefined();
    expectChildOfDaemon(worker!);
    measured.idleStopMs = await stopDaemon();
    expect(await workers()).toEqual([]);
    expect(historyFiles(f.home, profile).index).toEqual(['index.sqlite']);
    await startDaemon();
    const search = await client.search(profile);
    expect(search.ok).toBe(true);
    measured.searchAfterIdleStop = search.ms;
  }, 180_000);

  it('leaves no worker when the daemon stops in the middle of an import', async () => {
    const profile = await client.newProfile('busy', 'fake');
    // The profile's index exists first, so the stop has an index to leave whole.
    expect((await client.search(profile)).ok).toBe(true);
    const { importId, progress } = await busyImport(client, profile, exportFile);
    const [worker] = await workers();
    expect(worker).toBeDefined();
    expectChildOfDaemon(worker!);
    measured.busyStopMs = await stopDaemon();
    measured.busyProgress = progress;
    expect(await workers()).toEqual([]);
    const files = historyFiles(f.home, profile);
    expect(files.index).toEqual(['index.sqlite']);
    expect(files.chats).toBeGreaterThan(0);
    await startDaemon();
    const after = await afterInterruptedImport(client, profile, importId);
    measured.afterBusyStop = { ...after, chatsAtStop: files.chats };
    expect(after.interrupted.state).toBe('cancelled');
    expect(after.interrupted.done).toBe(files.chats);
    expect(after.archived).toBe(files.chats);
    expect(after.firstSearch.ok).toBe(true);
    expect(after.found).toBeGreaterThan(0);
  }, 300_000);
});
