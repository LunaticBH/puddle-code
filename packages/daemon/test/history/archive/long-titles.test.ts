/**
 * Titles of any length (memory and history X1, F22). The front matter and the
 * reader's header hold the title cut to a named number of characters and say
 * it was cut, and the whole title stays in the chat file, in a section the
 * reader never parses to open the chat. Every archive is written by M4's real
 * import of a synthetic export.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { FRONT_MATTER_BYTES, readFrontMatter } from '../../../src/history/archive/front-matter.js';
import { listArchive } from '../../../src/history/archive/list.js';
import {
  MANIFEST_FILE,
  readManifest,
  rebuildManifest,
} from '../../../src/history/archive/manifest.js';
import { readPage } from '../../../src/history/archive/reader.js';
import { TITLE_CHARS } from '../../../src/history/archive/title.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import { uuidFor } from '../../helpers/claude-export.js';
import {
  archiveWorld,
  chat,
  NOW,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { countingFs, readDeps } from '../../helpers/history-reader.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const UUID = uuidFor(1);

const titles: Array<{ name: string; title: string }> = [
  {
    name: 'a 10 KiB title',
    title: `TITLE-MARKER ${'long title words '.repeat(640)}`.slice(0, 10 * 1024),
  },
  { name: 'a 300 KiB title', title: `TITLE-MARKER ${'x'.repeat(300 * 1024)}` },
  { name: '2,700 CJK characters', title: '長い題名の会話'.repeat(386).slice(0, 2700) },
  {
    name: 'a run of control characters',
    title: `TITLE-MARKER ${Array.from({ length: 1800 }, (_, i) => String.fromCharCode(i % 32)).join('')}`,
  },
];

/** The one-line JSON string of the "## Full title" section, parsed. */
function fullTitleIn(text: string): string | null {
  const match = /\n## Full title\n\n(".*")\n/.exec(text);
  return match ? (JSON.parse(match[1]!) as string) : null;
}

describe('a chat with a long title', () => {
  it('names the limit the wire already carries', () => {
    expect(TITLE_CHARS).toBe(HISTORY_ARCHIVE_LIMITS.titleChars);
  });

  for (const { name, title } of titles) {
    it(`keeps ${name} whole in the file and everything else working`, async () => {
      world = archiveWorld();
      const offered = chat(1, { title });
      await world.importExport({ conversations: [offered] });
      const file = world.chatPath(1);
      const text = world.read(file);

      // The front matter fits its bound, reads, and says the title was cut.
      expect(text.indexOf('\n---\n', 3) + 5).toBeLessThan(FRONT_MATTER_BYTES);
      const front = await readFrontMatter(nodeArchiveFs, file);
      if (front.state !== 'ok') throw new Error(`front matter ${front.state}`);
      const cut = Array.from(title).slice(0, TITLE_CHARS).join('');
      expect(front.fields.title).toBe(cut);
      expect(front.fields.title_cut).toBe(1);
      // The whole title is in the file.
      expect(fullTitleIn(text)).toBe(title);

      // Re-imported as it is: unchanged, no superseded copy, nothing rewritten.
      const before = world.mtimes();
      const again = await world.importExport({ conversations: [offered] });
      expect(again.summary.counts).toMatchObject({ unchanged: 1, superseded: 0, rerendered: 0 });
      expect(world.list(world.paths.conversations).some((n) => n.includes('superseded'))).toBe(
        false,
      );
      expect(world.mtimes().get(`conversations/${UUID}.md`)).toBe(
        before.get(`conversations/${UUID}.md`),
      );

      // Listed, cut and marked so.
      const list = await listArchive({
        profilesDir: world.profilesDir,
        profile: PROFILE,
        now: NOW,
        cursor: null,
        q: null,
        limit: 200,
      });
      expect(list.chats).toHaveLength(1);
      expect(list.chats[0]).toMatchObject({ title: cut, title_cut: true });

      // Opened: the header reads, with the table found and not cut.
      const page = await readPage(readDeps(world.paths, countingFs()), UUID, {});
      expect(page.chat).toMatchObject({ title: cut, title_cut: true, entries_cut: false });
      expect(page.messages).toHaveLength(2);

      // A manifest rebuild adopts it.
      const rebuilt = await rebuildManifest(nodeArchiveFs, world.paths.conversations);
      expect(rebuilt.unreadable).toBe(0);
      expect(rebuilt.entries.get(UUID)).toMatchObject({ title: cut, title_cut: true });
      rmSync(join(world.paths.claudeApp, MANIFEST_FILE));
      const listedAgain = await listArchive({
        profilesDir: world.profilesDir,
        profile: PROFILE,
        now: NOW,
        cursor: null,
        q: null,
        limit: 200,
      });
      expect(listedAgain.chats[0]).toMatchObject({ uuid: UUID, title: cut, title_cut: true });
    });
  }

  it('rerenders when only the part of the title past the cut changes', async () => {
    world = archiveWorld();
    const base = `TITLE-MARKER ${'y'.repeat(2000)}`;
    await world.importExport({ conversations: [chat(1, { title: `${base} one` })] });
    const run = await world.importExport({ conversations: [chat(1, { title: `${base} two` })] });
    expect(run.summary.counts).toMatchObject({ rerendered: 1, superseded: 0 });
    expect(fullTitleIn(world.read(world.chatPath(1)))).toBe(`${base} two`);
    const read = await readManifest(nodeArchiveFs, join(world.paths.claudeApp, MANIFEST_FILE));
    if (read.state !== 'ok') throw new Error('manifest');
    expect(read.entries.get(UUID)?.title_cut).toBe(true);
  });

  it('writes no cut marks or section for a short title', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const text = world.read(world.chatPath(1));
    expect(text).not.toContain('title_cut');
    expect(text).not.toContain('## Full title');
  });
});
