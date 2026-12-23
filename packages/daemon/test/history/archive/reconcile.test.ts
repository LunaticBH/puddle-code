/**
 * Chats an import wrote but never recorded (memory and history X1, F8). An
 * import checkpoints the manifest as it goes, and the list reconciles the
 * manifest with the chat files on disk: a file the manifest lacks is adopted
 * from its front matter, an entry whose file is gone is dropped, and a chat
 * an ended import changed shows what its file now says. Every archive is
 * written by M4's real import of a synthetic export.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HistoryArchiveListResponse } from '@puddle/shared';
import { listArchive } from '../../../src/history/archive/list.js';
import { setListCache } from '../../../src/history/archive/list-cache.js';
import {
  MANIFEST_FILE,
  readManifest,
  writeManifest,
} from '../../../src/history/archive/manifest.js';
import { PENDING_FILE } from '../../../src/history/archive/pending.js';
import { profileHistoryCounts } from '../../../src/history/counts.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import { createStagingDir } from '../../../src/history/import/staging.js';
import { archiveListContract } from '../../../src/history/worker/tasks/contracts.js';
import type { HistoryWorkers } from '../../../src/history/worker/pool.js';
import { exportZip, uuidFor, type ExportZipContents } from '../../helpers/claude-export.js';
import {
  ACCOUNT,
  archiveWorld,
  chat,
  codeError,
  DAY,
  hookedFs,
  noWaitRetry,
  NOW,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { testImportContract } from '../../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

/** Checkpoints that never come within these tests' sizes. */
const NO_CHECKPOINT = { conversations: 1_000_000, bytes: 2 ** 40 };

const listInput = (w: ArchiveWorld) => ({
  profilesDir: w.profilesDir,
  profile: PROFILE,
  now: NOW,
  cursor: null,
  q: null,
  limit: 200,
});

let imports = 0;

/** Stages `contents` and runs the test import task in `pool`. */
async function workerImport(
  pool: HistoryWorkers,
  w: ArchiveWorld,
  contents: ExportZipContents,
  faults: Record<string, unknown>,
): Promise<unknown> {
  const id = (0xa000 + ++imports).toString(16).padStart(16, '0');
  const staging = await createStagingDir(w.paths, id, nodeArchiveFs);
  const zip = join(staging.dir, 'part-1.zip');
  await exportZip(zip, contents);
  try {
    return await pool.run(PROFILE, testImportContract, {
      profilesDir: w.profilesDir,
      profile: PROFILE,
      importId: id,
      parts: [zip],
      staging: staging.dir,
      account: ACCOUNT,
      now: NOW,
      faults,
    });
  } finally {
    rmSync(staging.dir, { recursive: true, force: true });
  }
}

/** The second import: chat 2 grown and renamed (replaced), then chats 4 to 7 new. */
const second: ExportZipContents = {
  conversations: [
    chat(2, { messages: 4, title: 'TITLE-MARKER two renamed' }),
    chat(4),
    chat(5),
    chat(6),
    chat(7),
  ],
};

/** Every chat on disk listed once, chat 2 as its file now says. */
function expectReconciled(list: HistoryArchiveListResponse): void {
  const uuids = list.chats.map((c) => c.uuid).sort();
  expect(uuids).toEqual([1, 2, 3, 4, 5].map(uuidFor).sort());
  expect(list.total).toBe(5);
  const two = list.chats.find((c) => c.uuid === uuidFor(2))!;
  expect(two).toMatchObject({ title: 'TITLE-MARKER two renamed', messages: 4 });
  expect(list.rebuilt).toMatchObject({ reason: 'reconciled', unreadable: 0, omitted: 0 });
}

const manifestUuids = async (w: ArchiveWorld): Promise<string[]> => {
  const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, MANIFEST_FILE));
  if (read.state !== 'ok') throw new Error(`manifest ${read.state}`);
  return [...read.entries.keys()].sort();
};

describe('an import that ended after three of five chats', () => {
  it('when its worker was terminated: the next list shows every chat on disk once', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const pool = harness.pool();
    await expect(
      workerImport(pool, world, second, { exitAfter: 3, checkpoint: NO_CHECKPOINT }),
    ).rejects.toMatchObject({ code: 'history_worker_failed' });
    expect(await manifestUuids(world)).toEqual([1, 2, 3].map(uuidFor).sort());
    const list = await pool.run(PROFILE, archiveListContract, listInput(world));
    expectReconciled(list as HistoryArchiveListResponse);
    // The manifest now records them, so the next list rebuilds nothing.
    expect(await manifestUuids(world)).toEqual([1, 2, 3, 4, 5].map(uuidFor).sort());
    const again = (await pool.run(
      PROFILE,
      archiveListContract,
      listInput(world),
    )) as HistoryArchiveListResponse;
    expect(again.rebuilt).toBeNull();
    expect(again.total).toBe(5);
  });

  it('when its worker ran out of memory', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    // The heap must hold the real import of three chats before the hoard starts:
    // at 64 MiB the worker often ran out of memory before it wrote chats 4 and 5,
    // so the list had nothing to reconcile. The hoard still fills 192 MiB at once.
    const pool = harness.pool({
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 8 },
    });
    await expect(
      workerImport(pool, world, second, { hoardAfter: 3, checkpoint: NO_CHECKPOINT }),
    ).rejects.toMatchObject({
      code: 'history_worker_failed',
      details: { reason: 'out_of_memory' },
    });
    const list = await harness.pool().run(PROFILE, archiveListContract, listInput(world));
    expectReconciled(list as HistoryArchiveListResponse);
  });

  it('when its closing manifest write was refused', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && String(args[1]).endsWith(MANIFEST_FILE)) throw codeError('EIO');
    });
    // Offers only the first three of `second`, all written, none recorded.
    await world.importExport(
      { conversations: second.conversations!.slice(0, 3) },
      { deps: { fs, checkpoint: NO_CHECKPOINT } },
    );
    expect(await manifestUuids(world)).toEqual([1, 2, 3].map(uuidFor).sort());
    expectReconciled(await listArchive(listInput(world)));
  });

  it("still lists every chat while the list's own manifest write stays busy (X1 review)", async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const refused = hookedFs((call, args) => {
      if (call === 'rename' && String(args[1]).endsWith(MANIFEST_FILE)) throw codeError('EIO');
    });
    await world.importExport(
      { conversations: second.conversations!.slice(0, 3) },
      { deps: { fs: refused, checkpoint: NO_CHECKPOINT } },
    );
    const pendingFile = join(world.paths.claudeApp, PENDING_FILE);
    expect(existsSync(pendingFile)).toBe(true);
    // A Windows sharing violation on every rename over the manifest, past the retries.
    const busy = hookedFs((call, args) => {
      if (call === 'rename' && String(args[1]).endsWith(MANIFEST_FILE)) throw codeError('EBUSY');
    });
    const deps = { fs: busy, retry: noWaitRetry('win32') };
    expectReconciled(await listArchive(listInput(world), deps));
    // Nothing recorded, so nothing cleared or cached: the next list reconciles again.
    expect(await manifestUuids(world)).toEqual([1, 2, 3].map(uuidFor).sort());
    expect(existsSync(pendingFile)).toBe(true);
    expectReconciled(await listArchive(listInput(world), deps));
    // Once the write goes through, the manifest records them and the pending file goes.
    expectReconciled(await listArchive(listInput(world)));
    expect(await manifestUuids(world)).toEqual([1, 2, 3, 4, 5].map(uuidFor).sort());
    expect(existsSync(pendingFile)).toBe(false);
    expect((await listArchive(listInput(world))).rebuilt).toBeNull();
  });
});

describe('the reconcile', () => {
  it('drops an entry whose file is gone, saying when it had continued projects', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const manifestPath = join(world.paths.claudeApp, MANIFEST_FILE);
    const read = await readManifest(nodeArchiveFs, manifestPath);
    if (read.state !== 'ok') throw new Error('manifest');
    read.entries.get(uuidFor(2))!.continued = [
      { project_id: '0123456789', created: '2026-12-16T12:00:00Z' },
    ];
    await writeManifest(
      nodeArchiveFs,
      world.paths.claudeApp,
      read.entries,
      noWaitRetry(process.platform),
    );
    unlinkSync(world.chatPath(2));
    const list = await listArchive(listInput(world));
    expect(list.chats.map((c) => c.uuid).sort()).toEqual([uuidFor(1), uuidFor(3)].sort());
    expect(list.rebuilt).toEqual({
      reason: 'reconciled',
      lost: ['continued_projects'],
      unreadable: 0,
      omitted: 0,
    });
    expect(await manifestUuids(world)).toEqual([uuidFor(1), uuidFor(3)].sort());
  });

  it('counts a chat file whose front matter does not read, and leaves it on disk', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const stray = join(world.paths.conversations, `${uuidFor(9)}.md`);
    writeFileSync(stray, 'not an archive file\n');
    const list = await listArchive(listInput(world));
    expect(list.total).toBe(1);
    expect(list.rebuilt).toMatchObject({ reason: 'reconciled', unreadable: 1 });
    expect(world.read(stray)).toBe('not an archive file\n');
  });

  it('writes and rebuilds nothing when the manifest matches the folder', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const before = world.mtimes();
    const list = await listArchive(listInput(world));
    expect(list.rebuilt).toBeNull();
    expect(world.mtimes()).toEqual(before);
  });
});

describe('checkpoints', () => {
  it('record each batch, so a terminated import loses at most one', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const pool = harness.pool();
    await expect(
      workerImport(
        pool,
        world,
        { conversations: [4, 5, 6, 7, 8, 9].map((n) => chat(n)) },
        { exitAfter: 5, checkpoint: { conversations: 2, bytes: 2 ** 40 } },
      ),
    ).rejects.toMatchObject({ code: 'history_worker_failed' });
    // Checkpoints after the second and fourth chats, then the fifth was written unrecorded.
    expect(await manifestUuids(world)).toEqual([1, 4, 5, 6, 7].map(uuidFor).sort());
  });
});

describe('a pending path that is not a file (X1 review)', () => {
  const pendingOf = (w: ArchiveWorld) => join(w.paths.claudeApp, PENDING_FILE);
  const keptOf = (w: ArchiveWorld) => join(w.paths.claudeApp, `${PENDING_FILE}.unsafe-${DAY}-1`);

  /** A folder at `manifest.pending` holding a file of its own. */
  function folderAtPending(w: ArchiveWorld): void {
    rmSync(pendingOf(w), { force: true });
    mkdirSync(pendingOf(w), { mode: 0o700 });
    writeFileSync(join(pendingOf(w), 'KEEP.txt'), 'kept');
  }

  const expectKept = (w: ArchiveWorld) => {
    expect(existsSync(pendingOf(w))).toBe(false);
    expect(readFileSync(join(keptOf(w), 'KEEP.txt'), 'utf8')).toBe('kept');
  };

  it('is set aside, kept, before an import writes any chat, and no chat is skipped', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    folderAtPending(world);
    const run = await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    expect(run.summary.counts).toMatchObject({ new: 2, unchanged: 1, skipped: 0 });
    expect(await manifestUuids(world)).toEqual([1, 2, 3].map(uuidFor).sort());
    expectKept(world);
  });

  it('is set aside by the list once the manifest records every chat, so it is read once', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    folderAtPending(world);
    const list = await listArchive(listInput(world));
    expect(list.total).toBe(2);
    expectKept(world);
    // A later uncached list reads no chat's front matter.
    setListCache(null);
    const reads = hookedFs(() => {});
    expect((await listArchive(listInput(world), { fs: reads })).total).toBe(2);
    expect(reads.calls.filter(([call, path]) => call === 'open' && path.endsWith('.md'))).toEqual(
      [],
    );
  });

  it('that appears during an import ends it at the next chat, losing nothing', async () => {
    world = archiveWorld();
    let caught: unknown;
    await world
      .importExport(
        { conversations: [chat(1), chat(2), chat(3)] },
        {
          id: '7200000000000001',
          deps: {
            checkpoint: NO_CHECKPOINT,
            afterConversation: async (done) => {
              if (done === 1) folderAtPending(world!);
            },
          },
        },
      )
      .catch((error: unknown) => (caught = error));
    expect(caught).toMatchObject({ code: 'history_path_unsafe' });
    // Chat 1 was written and recorded by the closing write, which also set the folder aside.
    expect(await manifestUuids(world)).toEqual([uuidFor(1)]);
    expectKept(world);
    expect(world.tree().filter((rel) => rel.includes('.puddle-tmp-'))).toEqual([]);
    // The next import writes the rest.
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    expect(await manifestUuids(world)).toEqual([1, 2, 3].map(uuidFor).sort());
  });

  it('a passing failure to name a chat writes it anyway and records it at once', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    let opens = 0;
    const fs = hookedFs((call, args) => {
      if (call === 'open' && String(args[0]).endsWith(PENDING_FILE) && ++opens === 1) {
        throw codeError('EBUSY');
      }
    });
    let afterFirst: string[] = [];
    const run = await world.importExport(
      { conversations: [chat(2), chat(3), chat(4)] },
      {
        deps: {
          fs,
          checkpoint: NO_CHECKPOINT,
          afterConversation: async (done) => {
            if (done === 1) afterFirst = await manifestUuids(world!);
          },
        },
      },
    );
    expect(run.summary.counts).toMatchObject({ new: 3, skipped: 0 });
    // Chat 2 had no pending line, so the manifest recorded it right after it was written.
    expect(afterFirst).toEqual([1, 2].map(uuidFor).sort());
    expect(await manifestUuids(world)).toEqual([1, 2, 3, 4].map(uuidFor).sort());
  });
});

describe('the deletion count', () => {
  it('does not read zero for an archive whose manifest is behind', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    writeFileSync(join(world.paths.claudeApp, MANIFEST_FILE), '{"version":1,"chats":0}\n');
    const counts = await profileHistoryCounts({
      profilesDir: world.profilesDir,
      profile: PROFILE,
      catalogued: () => 0,
    });
    expect(counts.archived_chats).toBe(2);
  });

  it('agrees with the list for an ended import whose manifest is behind (X3, F12)', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [1, 2, 3].map(chat) });
    const manifest = join(world.paths.claudeApp, MANIFEST_FILE);
    const behind = readFileSync(manifest, 'utf8');
    await world.importExport({ conversations: [1, 2, 3, 4, 5].map(chat) });
    // An import that ended before its manifest write: the header still says
    // three, and the pending file names the chats it wrote after that.
    writeFileSync(manifest, behind);
    writeFileSync(join(world.paths.claudeApp, PENDING_FILE), `${uuidFor(4)}\n${uuidFor(5)}\n`);
    const count = () =>
      profileHistoryCounts({
        profilesDir: world!.profilesDir,
        profile: PROFILE,
        catalogued: () => 0,
      });
    expect((await count()).archived_chats).toBe(5);
    expect((await listArchive(listInput(world))).total).toBe(5);
    expect((await count()).archived_chats).toBe(5);
  });
});
