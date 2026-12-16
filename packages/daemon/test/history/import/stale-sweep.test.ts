/**
 * The archive list's stale staging sweep (X2, F10). The sweep is held as one
 * of the profile's reads, so profile deletion's `end` waits for it. It cannot
 * remove a staging folder a slot reserved after its check began, and a sweep
 * that fails is not an unhandled rejection and logs nothing. Every folder here
 * is a temporary one.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryArchive } from '../../../src/history/archive/service.js';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import { HistoryImportService } from '../../../src/history/import/service.js';
import { historyPaths } from '../../../src/history/paths.js';
import { archiveWorld, PROFILE, type ArchiveWorld } from '../../helpers/history-archive.js';
import { historyWorkerHarness, manualClock } from '../../helpers/history-worker.js';

const harness = historyWorkerHarness();
const worlds: ArchiveWorld[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function archiveWith(removeStale: (profile: string) => Promise<unknown>): HistoryArchive {
  const world = archiveWorld();
  worlds.push(world);
  return new HistoryArchive({
    profilesDir: world.profilesDir,
    workers: harness.pool(),
    clock: manualClock(),
    removeStale,
  });
}

describe("the list's stale sweep (X2, F10)", () => {
  it('is held, so ending the profile waits for it', async () => {
    let finish!: () => void;
    const sweep = new Promise<void>((resolve) => (finish = resolve));
    const archive = archiveWith(() => sweep);
    await archive.list(PROFILE, {});
    let ended = false;
    const ending = archive.end(PROFILE).then((release) => {
      ended = true;
      return release;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ended).toBe(false);
    finish();
    (await ending)();
    expect(ended).toBe(true);
  });

  it('fails quietly: no unhandled rejection, no log line, the list still answers', async () => {
    const marker = join(tmpdir(), 'PATH-MARKER');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const logs = (['error', 'warn', 'log', 'info'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      for (const removeStale of [
        () => Promise.reject(new Error(`EACCES: ${marker}`)),
        () => {
          throw new Error(`EACCES: ${marker}`);
        },
      ]) {
        const archive = archiveWith(removeStale as (profile: string) => Promise<unknown>);
        const reply = await archive.list(PROFILE, {});
        expect(reply.total).toBe(0);
        (await archive.end(PROFILE))();
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(JSON.stringify(logs.map((spy) => spy.mock.calls))).not.toContain('PATH-MARKER');
    } finally {
      process.off('unhandledRejection', onUnhandled);
      logs.forEach((spy) => spy.mockRestore());
    }
  });

  it('never removes the folder of a slot reserved after the sweep began', async () => {
    const profilesDir = mkdtempSync(join(tmpdir(), 'puddle-history-sweep-'));
    dirs.push(profilesDir);
    let gate: Promise<void> | null = null;
    let open!: () => void;
    let held = false;
    // The list's sweep is held at its listing of imports/, so it lists after the slot made its folder.
    const fs: ArchiveFs = {
      ...nodeArchiveFs,
      readdir: async (path: string) => {
        if (gate && !held) {
          held = true;
          await gate;
        }
        return nodeArchiveFs.readdir(path);
      },
    } as ArchiveFs;
    const service = new HistoryImportService({
      workers: harness.pool(),
      profilesDir,
      admission: async () => {},
      fs,
    });
    // An imports/ folder, so the sweep reaches its listing.
    await service.createStaging(PROFILE).then(({ id }) => service.discardStaging(PROFILE, id));
    gate = new Promise<void>((resolve) => (open = resolve));
    const sweep = service.removeStale(PROFILE);
    await vi.waitFor(() => expect(held).toBe(true));
    const staged = await service.createStaging(PROFILE);
    expect(existsSync(staged.dir)).toBe(true);
    open();
    expect(await sweep).toEqual({ removed: 0, failed: 0 });
    expect(existsSync(staged.dir)).toBe(true);
    expect(service.status(PROFILE)).toMatchObject({ state: 'staged', id: staged.id });
    expect(await service.discardStaging(PROFILE, staged.id)).toBe(true);
    expect(existsSync(historyPaths(profilesDir, PROFILE).imports)).toBe(true);
  });
});
