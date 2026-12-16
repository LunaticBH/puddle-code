import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { listArchive, type ListArchiveInput } from '../../../src/history/archive/list.js';
import {
  MANIFEST_FILE,
  readManifest,
  writeManifest,
} from '../../../src/history/archive/manifest.js';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import {
  archiveWorld,
  chat,
  noWaitRetry,
  NOW,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';

/**
 * The archive's chat list run directly (memory and history M6 review): what it
 * reads per request, and continued projects past the listing cap. Every
 * archive is written by M4's real import of a synthetic export.
 */
let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

/** `nodeArchiveFs`, counting manifest opens and folder listings by path. */
function countingArchiveFs(): ArchiveFs & { opens: string[]; listings: string[] } {
  const opens: string[] = [];
  const listings: string[] = [];
  return {
    ...nodeArchiveFs,
    opens,
    listings,
    open: ((path: string, ...rest: unknown[]) => {
      opens.push(path);
      return (nodeArchiveFs.open as (...args: unknown[]) => unknown)(path, ...rest);
    }) as ArchiveFs['open'],
    readdir: ((path: string, ...rest: unknown[]) => {
      listings.push(path);
      return (nodeArchiveFs.readdir as (...args: unknown[]) => unknown)(path, ...rest);
    }) as ArchiveFs['readdir'],
  };
}

const input = (w: ArchiveWorld, extra: Partial<ListArchiveInput> = {}): ListArchiveInput => ({
  profilesDir: w.profilesDir,
  profile: PROFILE,
  now: NOW,
  cursor: null,
  q: null,
  limit: 200,
  ...extra,
});

describe('the chat list in the worker', () => {
  it('keeps the parsed manifest between requests until the manifest or folder changes', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const fs = countingArchiveFs();
    const manifest = join(world.paths.claudeApp, MANIFEST_FILE);
    const first = await listArchive(input(world), { fs });
    expect(first.total).toBe(3);
    const opened = fs.opens.filter((p) => p === manifest).length;
    const listed = fs.listings.filter((p) => p === world!.paths.conversations).length;
    expect(opened).toBe(1);
    expect(listed).toBe(1);
    // A filter and a page later, nothing is read again.
    const filtered = await listArchive(input(world, { q: 'marker 2', limit: 1 }), { fs });
    expect(filtered.chats.map((c) => c.title)).toEqual(['TITLE-MARKER 2']);
    await listArchive(input(world), { fs });
    expect(fs.opens.filter((p) => p === manifest)).toHaveLength(1);
    expect(fs.listings.filter((p) => p === world!.paths.conversations)).toHaveLength(1);
    // Another import rewrites the manifest: the next list reads it again and sees the new chat.
    await world.importExport({ conversations: [chat(4)] });
    const after = await listArchive(input(world), { fs });
    expect(after.total).toBe(4);
    expect(fs.opens.filter((p) => p === manifest)).toHaveLength(2);
  });

  it('says when a chat has more continued projects than the list carries', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const read = await readManifest(nodeArchiveFs, join(world.paths.claudeApp, MANIFEST_FILE));
    if (read.state !== 'ok') throw new Error('manifest not readable');
    const entry = read.entries.get(chat(1).uuid as string)!;
    entry.continued = Array.from({ length: HISTORY_ARCHIVE_LIMITS.continued + 10 }, (_, i) => ({
      project_id: i.toString(16).padStart(10, '0'),
      created: '2026-12-16T12:00:00Z',
    }));
    expect(
      await writeManifest(
        nodeArchiveFs,
        world.paths.claudeApp,
        read.entries,
        noWaitRetry(process.platform),
      ),
    ).toBe('done');
    const list = await listArchive(input(world));
    const one = list.chats.find((c) => c.uuid === chat(1).uuid)!;
    const two = list.chats.find((c) => c.uuid === chat(2).uuid)!;
    expect(one.continued).toHaveLength(HISTORY_ARCHIVE_LIMITS.continued);
    expect(one.continued_cut).toBe(true);
    expect(two).toMatchObject({ continued: [], continued_cut: false });
  });
});
