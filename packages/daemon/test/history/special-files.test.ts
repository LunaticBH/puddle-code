/**
 * A FIFO where an archive file goes (memory and history X1, finding F26).
 * Every reader of a file this package opens by name checks its type before
 * the open, so a named pipe never blocks a request or a libuv thread, and the
 * deletion and purge counts read it as "present, count unknown", so deletion
 * still asks. Every file here is synthetic, under a temporary folder.
 */
import { execFileSync } from 'node:child_process';
import {
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readFrontMatter } from '../../src/history/archive/front-matter.js';
import { listArchive } from '../../src/history/archive/list.js';
import { MANIFEST_FILE, readManifest } from '../../src/history/archive/manifest.js';
import { readOffsets } from '../../src/history/archive/offsets.js';
import { profileHistoryCounts } from '../../src/history/counts.js';
import { nodeArchiveFs, openRegular } from '../../src/history/files.js';
import { readPublicReport } from '../../src/history/import/public.js';
import { historyPaths } from '../../src/history/paths.js';
import { countPurgeHistory } from '../../src/host/removal/purge/history.js';
import {
  archiveWorld,
  chat,
  codeError,
  hookedFs,
  NOW,
  PROFILE as ARCHIVE_PROFILE,
  type ArchiveWorld,
} from '../helpers/history-archive.js';

const PROFILE = 'a1b2c3d4e5';
const UUID = '00000000-0000-4000-8000-000000000001';
const IMPORT = '0123456789abcdef';

const homes: string[] = [];
const fifos: string[] = [];
afterEach(() => {
  // A reader that did block is released by a writer, so no thread stays pinned.
  for (const fifo of fifos.splice(0)) {
    try {
      closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // No reader was waiting.
    }
  }
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function mkfifo(path: string): void {
  execFileSync('mkfifo', [path], { windowsHide: true, stdio: 'ignore' });
  fifos.push(path);
}

/** Resolves `promise`, or rejects once `ms` passes: a blocked open never settles. */
function within<T>(promise: Promise<T>, ms = 2_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('blocked on a FIFO')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function world() {
  const home = mkdtempSync(join(tmpdir(), 'puddle-history-fifo-'));
  homes.push(home);
  const profilesDir = join(home, 'profiles');
  const paths = historyPaths(profilesDir, PROFILE);
  mkdirSync(paths.conversations, { recursive: true, mode: 0o700 });
  mkdirSync(paths.reports, { recursive: true, mode: 0o700 });
  return { home, profilesDir, paths };
}

it('opens only a regular file by name, on every OS', async () => {
  const { paths } = world();
  const folder = join(paths.conversations, `${UUID}.md`);
  mkdirSync(folder);
  expect(await openRegular(nodeArchiveFs, folder)).toEqual({ state: 'unsafe' });
  expect(await openRegular(nodeArchiveFs, join(paths.conversations, 'absent.md'))).toEqual({
    state: 'missing',
  });
});

describe('a passing fault on opening an archive file (X1 review)', () => {
  let archive: ArchiveWorld | undefined;
  afterEach(() => {
    archive?.dispose();
    archive = undefined;
  });

  const openFails = (path: string, code: string) =>
    hookedFs((call, args) => {
      if (call === 'open' && String(args[0]) === path) throw codeError(code);
    });

  it('is thrown, and only a type refusal reads as unsafe', async () => {
    const { paths } = world();
    const file = join(paths.conversations, `${UUID}.md`);
    writeFileSync(file, 'x');
    for (const code of ['EACCES', 'EMFILE', 'EBUSY', 'EPERM']) {
      await expect(openRegular(openFails(file, code), file)).rejects.toMatchObject({ code });
    }
    for (const code of ['ELOOP', 'EISDIR', 'ENXIO']) {
      expect(await openRegular(openFails(file, code), file)).toEqual({ state: 'unsafe' });
    }
  });

  for (const code of ['EACCES', 'EMFILE']) {
    it(`leaves a healthy manifest in place, never rebuilt (${code})`, async () => {
      archive = archiveWorld();
      await archive.importExport({ conversations: [chat(1), chat(2)] });
      const manifest = join(archive.paths.claudeApp, MANIFEST_FILE);
      const before = readFileSync(manifest, 'utf8');
      const fs = openFails(manifest, code);
      await expect(readManifest(fs, manifest)).rejects.toMatchObject({ code });
      const input = {
        profilesDir: archive.profilesDir,
        profile: ARCHIVE_PROFILE,
        now: NOW,
        cursor: null,
        q: null,
        limit: 50,
      };
      await expect(listArchive(input, { fs })).rejects.toMatchObject({ code });
      expect(readFileSync(manifest, 'utf8')).toBe(before);
      expect(readdirSync(archive.paths.claudeApp).filter((n) => n.includes('corrupt'))).toEqual([]);
      // Once the fault passes, the list reads it as it was: nothing lost, nothing rebuilt.
      const list = await listArchive(input);
      expect(list.rebuilt).toBeNull();
      expect(list.total).toBe(2);
    });
  }
});

// Windows has no file system FIFO (`mkfifo` does not exist there), so this
// case runs on Linux and macOS only. The type check itself runs everywhere.
describe.skipIf(process.platform === 'win32')('a FIFO where an archive file goes', () => {
  it('is counted as present with its count unknown, by the deletion and purge counts', async () => {
    const { home, profilesDir, paths } = world();
    mkfifo(join(paths.claudeApp, MANIFEST_FILE));
    const counts = await within(
      profileHistoryCounts({ profilesDir, profile: PROFILE, catalogued: () => 0 }),
    );
    expect(counts.archived_chats).toBeGreaterThanOrEqual(1);
    expect(counts.partial).toBe(true);
    const purge = await within(countPurgeHistory(home));
    expect(purge).toMatchObject({ profiles: 1, partial: true });
    expect(purge.archived_chats).toBeGreaterThanOrEqual(1);
  });

  it('is refused by every reader that opens a file by name, without blocking', async () => {
    const { profilesDir, paths } = world();
    const manifest = join(paths.claudeApp, MANIFEST_FILE);
    const chat = join(paths.conversations, `${UUID}.md`);
    const offsets = join(paths.conversations, `${UUID}.offsets`);
    const report = join(paths.reports, `${IMPORT}.json`);
    for (const path of [manifest, chat, offsets, report]) mkfifo(path);
    expect(await within(readManifest(nodeArchiveFs, manifest))).toEqual({ state: 'corrupt' });
    expect(await within(readFrontMatter(nodeArchiveFs, chat))).toEqual({ state: 'unsafe' });
    expect(await within(readOffsets(nodeArchiveFs, offsets, 10, { from: 1, to: 1 }))).toEqual({
      state: 'stale',
    });
    expect(await within(readPublicReport(profilesDir, PROFILE, IMPORT))).toBeNull();
    expect(await within(openRegular(nodeArchiveFs, chat))).toEqual({ state: 'unsafe' });
  });

  it('is refused even when it appears between the type check and the open', async () => {
    const { paths } = world();
    const path = join(paths.conversations, `${UUID}.md`);
    mkfifo(path);
    // The lstat sees a regular file, the open meets the FIFO: the handle's own type refuses it.
    const fs = {
      ...nodeArchiveFs,
      lstat: (async () => ({
        isFile: () => true,
        isSymbolicLink: () => false,
      })) as unknown as typeof nodeArchiveFs.lstat,
    };
    expect(await within(openRegular(fs, path))).toEqual({ state: 'unsafe' });
  });
});
