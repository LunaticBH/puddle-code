/**
 * Artifacts bound to their chat version (X1, finding F9). A superseding import
 * whose old artifacts folder cannot be moved, or a rewrite whose restore of
 * the folder it moved aside fails, must never let the route serve one
 * version's artifact as another's. Nothing is lost, and the next import puts
 * the right folder in place. Run with the injected win32 file layer, so busy
 * renames retry as they do on Windows.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HistoryArchive } from '../../../src/history/archive/service.js';
import { isHistoryError } from '../../../src/history/errors.js';
import type { ArchiveFs } from '../../../src/history/files.js';
import {
  artifactToolUse,
  assistant,
  human,
  textBlock,
  uuidFor,
} from '../../helpers/claude-export.js';
import {
  archiveWorld,
  codeError,
  hookedFs,
  noWaitRetry,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const UUID = uuidFor(1);

/** Chat 1 with one artifact whose body is `body`, and more artifacts after it when given. */
const withArtifacts = (body: string, more: string[] = []) => ({
  uuid: UUID,
  name: 'TITLE-MARKER',
  created_at: '2026-03-03T10:00:00.000Z',
  updated_at: '2026-03-03T10:01:00.000Z',
  chat_messages: [
    human(1000, [textBlock('TEXT-MARKER ask')]),
    assistant(1001, [
      artifactToolUse('create', { id: 'a1', title: 'notes', type: 'text/plain', content: body }),
    ]),
    ...more.flatMap((text, i) => [
      human(1002 + 2 * i, [textBlock(`TEXT-MARKER again ${i}`)]),
      assistant(1003 + 2 * i, [
        artifactToolUse('create', {
          id: `b${i}`,
          title: `more ${i}`,
          type: 'text/plain',
          content: text,
        }),
      ]),
    ]),
  ],
});

const archive = (w: ArchiveWorld) =>
  new HistoryArchive({
    profilesDir: w.profilesDir,
    workers: { run: () => Promise.reject(new Error('no worker in this test')) },
  });

/** What the route answers for artifact `n`: its body, or the history error code. */
async function served(w: ArchiveWorld, n: number): Promise<string> {
  try {
    const artifact = await archive(w).artifact(PROFILE, UUID, n);
    return await new Response(artifact.body).text();
  } catch (error) {
    if (isHistoryError(error)) return error.code;
    throw error;
  }
}

/** Every artifact file under the artifacts folder, by relative path, with its body. */
function artifactFiles(w: ArchiveWorld): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of w.tree()) {
    if (rel.endsWith('/') || !rel.includes('/artifacts/')) continue;
    if (rel.endsWith('.puddle-source')) continue;
    out.set(
      rel.slice(rel.indexOf('/artifacts/') + 11),
      readFileSync(join(w.profilesDir, rel), 'utf8'),
    );
  }
  return out;
}

const bodies = (w: ArchiveWorld) => [...artifactFiles(w).values()].sort();

/** A win32 file layer whose renames fail with `code` where `fails` says, while `on` holds. */
function faulty(
  w: ArchiveWorld,
  code: string,
  fails: (from: string, to: string, home: string) => boolean,
): { fs: ArchiveFs; on: { value: boolean }; hits: { value: number } } {
  const home = join(w.paths.artifacts, UUID);
  const on = { value: true };
  const hits = { value: 0 };
  const fs = hookedFs((call, args) => {
    if (call !== 'rename' || !on.value) return;
    if (fails(String(args[0]), String(args[1]), home)) {
      hits.value++;
      throw codeError(code);
    }
  });
  return { fs, on, hits };
}

const win32 = (fs: ArchiveFs) => ({ fs, platform: 'win32' as const, retry: noWaitRetry('win32') });

describe('a superseding import whose old artifacts folder cannot be moved', () => {
  for (const code of ['EBUSY', 'EIO']) {
    it(`never serves the old artifact (${code} on the move aside)`, async () => {
      world = archiveWorld();
      await world.importExport({ conversations: [withArtifacts('TEXT-MARKER one')] });
      expect(await served(world, 1)).toBe('TEXT-MARKER one');

      const layer = faulty(world, code, (from, _to, home) => from === home);
      const first = await world.importExport(
        { conversations: [withArtifacts('TEXT-MARKER two')] },
        { deps: win32(layer.fs), id: '7000000000000001' },
      );
      expect(layer.hits.value).toBeGreaterThan(0);
      expect(first.summary.counts.superseded).toBe(1);
      expect(world.read(world.chatPath(1))).toContain('TEXT-MARKER two');
      // The folder in place is the older version's: refused, never served as this one's.
      expect(await served(world, 1)).toBe('history_artifacts_held');
      expect(world.report('7000000000000001')['artifacts']).toMatchObject({
        written: 0,
        not_written: 1,
        held: 1,
      });
      // Nothing lost: the older artifact is still on disk.
      expect(bodies(world)).toEqual(['TEXT-MARKER one']);

      // The next import, with the same export and no fault, puts the right folder in place.
      layer.on.value = false;
      const second = await world.importExport(
        { conversations: [withArtifacts('TEXT-MARKER two')] },
        { deps: win32(layer.fs), id: '7000000000000002' },
      );
      expect(second.summary.counts.rerendered).toBe(1);
      expect(await served(world, 1)).toBe('TEXT-MARKER two');
      expect(bodies(world)).toEqual(['TEXT-MARKER one', 'TEXT-MARKER two']);
      expect(world.tree().filter((rel) => /\.puddle-(tmp|aside)-/.test(rel))).toEqual([]);

      // And then it is unchanged.
      const third = await world.importExport(
        { conversations: [withArtifacts('TEXT-MARKER two')] },
        { deps: win32(layer.fs), id: '7000000000000003' },
      );
      expect(third.summary.counts.unchanged).toBe(1);
    });
  }
});

describe('a rewrite whose restore of the folder moved aside fails', () => {
  it('holds the artifacts, loses nothing, and the next import writes them all', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts('TEXT-MARKER one')] });

    // The continued chat replaces the file. Putting its new folder in fails
    // (EIO), and so does putting the old one back (busy, every time).
    const layer = faulty(world, 'EBUSY', (from, to, home) => {
      if (to !== home) return false;
      if (from.includes('.puddle-tmp-')) throw codeError('EIO');
      return from.includes('.puddle-aside-');
    });
    const first = await world.importExport(
      { conversations: [withArtifacts('TEXT-MARKER one', ['TEXT-MARKER more'])] },
      { deps: win32(layer.fs), id: '7100000000000001' },
    );
    expect(first.summary.counts.replaced).toBe(1);
    expect(layer.hits.value).toBeGreaterThan(0);
    expect(await served(world, 1)).toBe('history_artifacts_held');
    expect(await served(world, 2)).toBe('history_artifacts_held');
    expect(world.report('7100000000000001')['artifacts']).toMatchObject({ held: 1 });
    // The older folder is still on disk, under its aside name.
    expect(bodies(world)).toEqual(['TEXT-MARKER one']);

    layer.on.value = false;
    const second = await world.importExport(
      { conversations: [withArtifacts('TEXT-MARKER one', ['TEXT-MARKER more'])] },
      { deps: win32(layer.fs), id: '7100000000000002' },
    );
    expect(second.summary.counts.rerendered).toBe(1);
    expect(await served(world, 1)).toBe('TEXT-MARKER one');
    expect(await served(world, 2)).toBe('TEXT-MARKER more');
    expect(world.tree().filter((rel) => /\.puddle-(tmp|aside)-/.test(rel))).toEqual([]);
  });
});

describe('the route', () => {
  it('refuses a folder with no mark, or another version mark, and serves its own', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts('TEXT-MARKER one')] });
    const mark = join(world.paths.artifacts, UUID, '.puddle-source');
    const own = readFileSync(mark, 'utf8');
    expect(own).toMatch(/^sha256:[0-9a-f]{64}\n$/);
    writeFileSync(mark, `sha256:${'0'.repeat(64)}\n`);
    expect(await served(world, 1)).toBe('history_artifacts_held');
    rmSync(mark);
    expect(await served(world, 1)).toBe('history_artifacts_held');
    writeFileSync(mark, own);
    expect(await served(world, 1)).toBe('TEXT-MARKER one');
  });

  it('holds, never calls missing, the unmarked artifacts of a chat written before format 2 (X1 review)', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifacts('TEXT-MARKER one')] });
    // As an archive format 1 build left it: no `artifact_files`, no mark.
    const file = world.chatPath(1);
    const text = world.read(file);
    expect(text).toMatch(/^puddle_archive: 2$/m);
    expect(text).toMatch(/^artifact_files: 1\n/m);
    writeFileSync(
      file,
      text
        .replace(/^puddle_archive: 2$/m, 'puddle_archive: 1')
        .replace(/^artifact_files: 1\n/m, ''),
    );
    rmSync(join(world.paths.artifacts, UUID, '.puddle-source'));
    expect(await served(world, 1)).toBe('history_artifacts_held');
    // A number with no file stays missing.
    expect(await served(world, 2)).toBe('history_archive_missing');
    // The next import writes the chat in the current format, and its artifact is served.
    const next = await world.importExport({ conversations: [withArtifacts('TEXT-MARKER one')] });
    expect(next.summary.counts.rerendered).toBe(1);
    expect(await served(world, 1)).toBe('TEXT-MARKER one');
  });
});
