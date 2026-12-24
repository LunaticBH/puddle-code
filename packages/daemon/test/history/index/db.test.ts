/**
 * The history index file (memory and history M8a), through the real worker:
 * the FTS5 table the bundled SQLite accepts, rebuilding only a file that
 * positively fails its checks, the size cap and storage floor as coverage,
 * a terminated slice that never shows, and a profile folder that can be
 * renamed as soon as its worker is drained.
 */
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  openSync,
  readdirSync,
  renameSync,
  closeSync,
  writeSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  indexCloseContract,
  indexOpenContract,
} from '../../../src/history/worker/tasks/index-contracts.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';
import { indexWorld, type IndexWorld } from '../../helpers/history-index.js';
import {
  testIndexCatchUpContract,
  testIndexHoldWriteContract,
  testIndexLayoutContract,
  testIndexOpenContract,
} from '../../helpers/history-index-tasks.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';

const harness = historyWorkerHarness();
const worlds: IndexWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.dispose();
});

const REF = '00000000-0000-4000-8000-0000000000a1';

function world(options: Parameters<typeof harness.pool>[0] = {}): IndexWorld {
  const made = indexWorld(harness.pool(options));
  worlds.push(made);
  return made;
}

function indexDir(w: IndexWorld): string {
  return join(w.profilesDir, w.profile, 'history', 'index');
}

function indexFile(w: IndexWorld): string {
  return join(indexDir(w), 'index.sqlite');
}

async function oneChat(w: IndexWorld, text: string): Promise<void> {
  const builder = new ClaudeTranscriptBuilder(REF);
  builder.user(text);
  builder.assistant([textBlock('a plain reply')]);
  await w.write(REF, builder);
  await w.sources([{ id: 1, ref: REF, title: null, updated: null }]);
  await w.catchUpAll();
}

describe('the index file', () => {
  it('accepts the FTS5 table, and a term, a two-letter and a three-letter prefix each find a row', async () => {
    const w = world();
    await oneChat(w, 'a wonderful afternoon');
    const all = await w.query(null);
    expect(all.ftsSql).toContain('contentless_delete = 1');
    expect(all.ftsSql).toContain("prefix = '2 3'");
    expect(all.ftsSql).toContain("tokenize = 'unicode61 remove_diacritics 2'");
    for (const match of ['wonderful', 'wo*', 'won*']) {
      const found = await w.query(match);
      expect(
        found.rows.map((row) => row.role),
        match,
      ).toEqual(['user']);
    }
    expect((await w.query('nothingsuch')).rows).toEqual([]);
  });

  it('is private and leaves no journal after a slice', async () => {
    const w = world();
    await oneChat(w, 'privacy');
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite']);
    if (process.platform !== 'win32') {
      // POSIX modes only: Windows has no mode bits for this.
      expect(statSync(indexFile(w)).mode & 0o777).toBe(0o600);
      expect(statSync(indexDir(w)).mode & 0o777).toBe(0o700);
    }
  });

  it('rebuilds a deleted file, one of another version, garbage bytes and one left half made', async () => {
    const w = world();
    await oneChat(w, 'rebuildable');
    const open = () => w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile });
    const close = () => w.run(indexCloseContract, {});

    expect(await open()).toEqual({ state: 'ready', rebuilt: null });
    await close();
    rmSync(indexFile(w));
    expect(await open()).toEqual({ state: 'ready', rebuilt: 'missing' });
    expect((await w.query(null)).rows).toEqual([]);

    await w.sources([{ id: 1, ref: REF, title: null, updated: null }]);
    await w.catchUpAll();
    expect((await w.query('rebuildable')).rows).toHaveLength(1);
    await close();
    // user_version is the four bytes at offset 60 of the header.
    const fd = openSync(indexFile(w), 'r+');
    writeSync(fd, Buffer.from([0, 0, 0, 99]), 0, 4, 60);
    closeSync(fd);
    expect(await open()).toEqual({ state: 'ready', rebuilt: 'version' });
    expect((await w.query(null)).rows).toEqual([]);

    await close();
    writeFileSync(indexFile(w), randomBytes(8192));
    expect(await open()).toEqual({ state: 'ready', rebuilt: 'corrupt' });

    await close();
    // An empty file is what a worker ended right after creating it leaves.
    writeFileSync(indexFile(w), '');
    expect(await open()).toEqual({ state: 'ready', rebuilt: 'version' });
    await close();
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite']);
  });

  it('keeps the file on a passing fault opening it, and on a link in its place', async (context) => {
    const w = world();
    await oneChat(w, 'keepsake');
    await w.run(indexCloseContract, {});
    const before = statSync(indexFile(w));
    expect(
      await w.run(testIndexOpenContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        emfile: true,
      }),
    ).toEqual({ state: 'unavailable', rebuilt: null });
    const after = statSync(indexFile(w));
    expect([after.ino, after.size, after.mtimeMs]).toEqual([
      before.ino,
      before.size,
      before.mtimeMs,
    ]);
    expect((await w.query('keepsake')).rows).toHaveLength(1);
    await w.run(indexCloseContract, {});

    const { symlinkSync } = await import('node:fs');
    renameSync(indexFile(w), join(w.top, 'kept.sqlite'));
    try {
      symlinkSync(join(w.top, 'kept.sqlite'), indexFile(w), 'file');
    } catch (error) {
      // Windows without the symlink privilege: the link case cannot be made here.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip();
      throw error;
    }
    expect(
      await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
    ).toEqual({ state: 'unavailable', rebuilt: null });
    expect(existsSync(join(w.top, 'kept.sqlite'))).toBe(true);
  });

  it('answers a passing fault on a history folder as coverage, never an error', async () => {
    const w = world();
    await oneChat(w, 'folderfault');
    await w.run(indexCloseContract, {});
    for (const [suffix, code] of [
      [`${sep}history`, 'EMFILE'],
      [`${sep}index`, 'EACCES'],
      [`${sep}history`, 'EBUSY'],
    ] as const) {
      expect(
        await w.run(testIndexOpenContract, {
          profilesDir: w.profilesDir,
          profile: w.profile,
          faults: [{ call: 'lstat', suffix, code }],
        }),
        `${suffix} ${code}`,
      ).toEqual({ state: 'unavailable', rebuilt: null });
    }
    expect((await w.query('folderfault')).rows).toHaveLength(1);
  });

  it('discards an index SQLite finds corrupt in use, with no error, and makes a fresh one', async () => {
    const w = world();
    const spoil = async () => {
      const layout = await w.run(testIndexLayoutContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
      });
      const fd = openSync(indexFile(w), 'r+');
      writeSync(
        fd,
        Buffer.alloc(layout.pageSize, 0xff),
        0,
        layout.pageSize,
        (layout.sourcesRoot - 1) * layout.pageSize,
      );
      closeSync(fd);
    };
    await oneChat(w, 'spoiled');
    await spoil();
    // The open's checks pass: only the sources table's page is spoiled.
    expect(await w.catchUp(1)).toMatchObject({ state: 'unavailable', outcome: 'none' });
    expect(existsSync(indexFile(w))).toBe(false);
    expect(
      await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
    ).toEqual({ state: 'ready', rebuilt: 'missing' });

    await w.sources([{ id: 1, ref: REF, title: null, updated: null }]);
    await w.catchUpAll();
    await spoil();
    expect(await w.sources([{ id: 1, ref: REF, title: null, updated: 'x' }])).toMatchObject({
      state: 'unavailable',
    });
    expect(existsSync(indexFile(w))).toBe(false);
    expect(w.seen.join('\n')).not.toContain('error');
  });

  it('removes a stray journal before it makes a missing index, and waits when it cannot', async () => {
    const pool = harness.pool({ drainMs: 200 });
    const w = indexWorld(pool);
    worlds.push(w);
    await oneChat(w, 'journalled');
    let held = false;
    const hold = w
      .run(
        testIndexHoldWriteContract,
        { profilesDir: w.profilesDir, profile: w.profile, text: 'strandedmarker' },
        { onProgress: () => (held = true) },
      )
      .catch(() => 'ended');
    await expect.poll(() => held, { interval: 10, timeout: 10_000 }).toBe(true);
    // The hot journal of the held write, kept as it is mid-transaction.
    const journal = `${indexFile(w)}-journal`;
    const side = join(w.top, 'hot-journal');
    copyFileSync(journal, side);
    await pool.drainProfile(w.profile);
    await hold;
    // A delete of the index that left its journal behind.
    rmSync(indexFile(w));
    copyFileSync(side, journal);
    expect(
      await w.run(testIndexOpenContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        faults: [{ call: 'unlink', suffix: 'index.sqlite-journal', code: 'EBUSY' }],
      }),
    ).toEqual({ state: 'unavailable', rebuilt: null });
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite-journal']);
    expect(
      await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
    ).toEqual({ state: 'ready', rebuilt: 'missing' });
    expect((await w.query(null)).rows).toEqual([]);
    await w.run(indexCloseContract, {});
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite']);
  });

  it('removes a journal SQLite does not treat as hot at the next open, and keeps every row', async () => {
    const w = world();
    await oneChat(w, 'kept');
    await w.run(indexCloseContract, {});
    // A worker ended before its first sync leaves a journal whose header is still zero.
    const journal = `${indexFile(w)}-journal`;
    writeFileSync(journal, Buffer.alloc(512));
    expect(
      await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
    ).toEqual({ state: 'ready', rebuilt: null });
    expect(existsSync(journal)).toBe(false);
    expect((await w.query('kept')).rows).toHaveLength(1);
    await w.run(indexCloseContract, {});
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite']);
  });

  it('keeps a stale journal it cannot remove, and still opens the index', async () => {
    const w = world();
    await oneChat(w, 'kept');
    await w.run(indexCloseContract, {});
    const journal = `${indexFile(w)}-journal`;
    writeFileSync(journal, Buffer.alloc(512));
    expect(
      await w.run(testIndexOpenContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        faults: [{ call: 'unlink', suffix: 'index.sqlite-journal', code: 'EBUSY' }],
      }),
    ).toMatchObject({ state: 'ready', rebuilt: null });
    expect(existsSync(journal)).toBe(true);
    expect((await w.query('kept')).rows).toHaveLength(1);
  });

  it('never shows a slice whose worker was terminated mid-write', async () => {
    const pool = harness.pool({ drainMs: 200 });
    const w = indexWorld(pool);
    worlds.push(w);
    await oneChat(w, 'committed');
    let held = false;
    const hold = w
      .run(
        testIndexHoldWriteContract,
        { profilesDir: w.profilesDir, profile: w.profile, text: 'uncommittedmarker' },
        { onProgress: () => (held = true) },
      )
      .then(
        () => 'returned',
        () => 'ended',
      );
    await expect.poll(() => held, { interval: 10, timeout: 10_000 }).toBe(true);
    // The worker spins: it ignores the drain's close, and the host kills its process.
    await pool.drainProfile(w.profile);
    expect(await hold).toBe('ended');
    expect((await w.query('uncommittedmarker')).rows).toEqual([]);
    const after = await w.query(null);
    expect(after.rows).toHaveLength(2);
    expect(after.sources.map((source) => source.key)).toEqual(['1']);
    await pool.drainProfile(w.profile);
    expect(readdirSync(indexDir(w))).toEqual(['index.sqlite']);
  });

  it('stops at its size cap and at the storage floor, as coverage', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(REF);
    for (let i = 0; i < 400; i++) builder.user(`filler ${randomBytes(512).toString('hex')}`);
    await w.write(REF, builder);
    await w.run(indexOpenContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      maxBytes: 128 * 1024,
    });
    await w.sources([{ id: 1, ref: REF, title: null, updated: null }]);
    const full = await w.catchUp(null);
    expect(full).toMatchObject({ state: 'index_full', rows: 0 });
    expect((await w.query(null)).rows).toEqual([]);
    expect(statSync(indexFile(w)).size).toBeLessThanOrEqual(128 * 1024);
    await w.run(indexCloseContract, {});

    const low = await w.run(testIndexCatchUpContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      source: null,
      probe: 'critical',
    });
    expect(low).toMatchObject({ state: 'storage_low', rows: 0 });
    expect((await w.query(null)).rows).toEqual([]);
  });

  it('leaves no row of a cancelled slice', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(REF);
    for (let i = 0; i < 20; i++) builder.user(`cancelmarker ${i}`);
    await w.write(REF, builder);
    await w.sources([{ id: 1, ref: REF, title: null, updated: null }]);
    const abort = new AbortController();
    const run = w
      .run(
        testIndexCatchUpContract,
        { profilesDir: w.profilesDir, profile: w.profile, source: null, holdAt: 10 },
        { signal: abort.signal, onProgress: () => abort.abort() },
      )
      .catch((error: unknown) => (error as { code?: string }).code);
    expect(await run).toBe('history_worker_cancelled');
    expect((await w.query('cancelmarker')).rows).toEqual([]);
    const done = await w.catchUpAll();
    expect(done[0]).toMatchObject({ outcome: 'indexed', rows: 20 });
  });

  it('lets the profile folder be renamed straight after its worker is drained', async () => {
    const pool = harness.pool();
    const w = indexWorld(pool);
    worlds.push(w);
    await oneChat(w, 'renamable');
    // The index is open in the worker now.
    await pool.drainProfile(w.profile);
    const leftover = join(
      w.profilesDir,
      `.deleting-${randomBytes(8).toString('hex')}-${w.profile}`,
    );
    renameSync(join(w.profilesDir, w.profile), leftover);
    expect(readdirSync(join(leftover, 'history', 'index'))).toEqual(['index.sqlite']);
    // A task after the rename never makes the profile again, nor an index in the leftover.
    expect(
      await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
    ).toEqual({ state: 'profile_missing', rebuilt: null });
    expect(await w.catchUp(null)).toMatchObject({ state: 'profile_missing', outcome: 'none' });
    expect(readdirSync(w.profilesDir)).toEqual([leftover.slice(w.profilesDir.length + 1)]);
    expect(readdirSync(join(leftover, 'history', 'index'))).toEqual(['index.sqlite']);
  });
});
