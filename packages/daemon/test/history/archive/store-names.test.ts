/**
 * Names the archive store gives recovered artifacts, and the win32 path limit
 * (memory and history M4, roadmap sections 4.2 and 7). Export data never
 * becomes a path: device names, trailing dots, case-only differences,
 * separators and long names each get a safe, distinct name.
 */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  artifactFileName,
  NameAllocator,
  pathFits,
  WIN32_PATH_CHARS,
} from '../../../src/history/archive/names.js';
import {
  artifactToolUse,
  assistant,
  human,
  textBlock,
  uuidFor,
} from '../../helpers/claude-export.js';
import { archiveWorld, chat, type ArchiveWorld } from '../../helpers/history-archive.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const TITLES = ['CON', 'a.', 'Notes', 'notes', '..\\..\\escape', 'é'.repeat(150), 'x/../y', 'C:z'];

function safe(name: string): void {
  expect(name).not.toMatch(/[\\/:]/);
  expect(name).not.toMatch(/^[. ]|[. ]$/);
  expect(name).not.toMatch(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i);
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(120);
}

describe('artifact names', () => {
  it('gives every hostile title a safe name, distinct without case', () => {
    const names = new NameAllocator();
    const out = TITLES.map((title, i) => names.allocate(artifactFileName(i + 1, title)));
    for (const name of out) {
      safe(name);
      expect(name.endsWith('.txt')).toBe(true);
    }
    expect(new Set(out.map((name) => name.toLowerCase())).size).toBe(out.length);
    // Two titles differing only in case, in the same row number, still differ.
    const again = new NameAllocator();
    const a = again.allocate(artifactFileName(1, 'Notes'));
    const b = again.allocate(artifactFileName(1, 'notes'));
    expect(a.toLowerCase()).not.toBe(b.toLowerCase());
    // The slug alone is checked too, so a device name never survives as a stem.
    expect(artifactFileName(1, 'CON')).toBe('1-CON_.txt');
    expect(artifactFileName(1, '..\\..\\escape')).toMatch(/^1-[^\\/]*escape\.txt$/);
  });

  it('refuses a path over the win32 limit only on win32', () => {
    const long = `C:\\${'a'.repeat(WIN32_PATH_CHARS - 3)}`;
    expect(pathFits(long, 'win32')).toBe(true);
    expect(pathFits(`${long}b`, 'win32')).toBe(false);
    expect(pathFits(`${long}b`, 'linux')).toBe(true);
  });

  it('writes the artifacts of an import under those names', async () => {
    world = archiveWorld();
    const blocks = TITLES.map((title, i) =>
      artifactToolUse('create', { id: `a${i}`, title, type: 'text/plain', content: `body ${i}` }),
    );
    await world.importExport({
      conversations: [
        {
          uuid: uuidFor(1),
          name: 'TITLE-MARKER',
          created_at: '2026-03-03T10:00:00.000Z',
          updated_at: '2026-03-03T10:01:00.000Z',
          chat_messages: [human(1000, [textBlock('ask')]), assistant(1001, blocks)],
        },
      ],
    });
    const dir = join(world.paths.artifacts, uuidFor(1));
    // Every artifact, and the mark that binds the folder to its chat (X1).
    const names = world.list(dir).filter((name) => name !== '.puddle-source');
    expect(world.list(dir)).toContain('.puddle-source');
    expect(names).toHaveLength(TITLES.length);
    for (const name of names) safe(name);
    // Nothing was written outside the chat's own folder.
    expect(world.list(world.paths.artifacts)).toEqual([uuidFor(1)]);
  });
});

describe('the win32 path limit', () => {
  it('skips and reports a chat whose path would pass it', async () => {
    world = archiveWorld({ profilesDirLength: 160 });
    const { summary } = await world.importExport(
      { conversations: [chat(1)] },
      { deps: { platform: 'win32' }, id: 'f000000000000001' },
    );
    expect(summary.counts).toMatchObject({ new: 0, skipped: 1 });
    expect(world.report('f000000000000001')['skipped']).toEqual([
      { part: 1, index: 0, uuid: uuidFor(1), reason: 'path_too_long' },
    ]);
    expect(world.list(world.paths.conversations)).toEqual([]);
  });

  it('writes the chat but reports an artifact whose path would pass it', async () => {
    world = archiveWorld({ profilesDirLength: 100 });
    const { summary } = await world.importExport(
      {
        conversations: [
          {
            uuid: uuidFor(1),
            name: 'TITLE-MARKER',
            created_at: '2026-03-03T10:00:00.000Z',
            updated_at: '2026-03-03T10:01:00.000Z',
            chat_messages: [
              human(1000, [textBlock('ask')]),
              assistant(1001, [
                artifactToolUse('create', { id: 's', title: 'short', content: 'one' }),
                artifactToolUse('create', { id: 'l', title: 'L'.repeat(300), content: 'two' }),
              ]),
            ],
          },
        ],
      },
      { deps: { platform: 'win32' }, id: 'f000000000000002' },
    );
    expect(summary.counts.new).toBe(1);
    expect(world.report('f000000000000002')['artifacts']).toMatchObject({
      written: 1,
      path_too_long: 1,
    });
    expect(world.list(join(world.paths.artifacts, uuidFor(1)))).toEqual([
      '.puddle-source',
      '1-short.txt',
    ]);
  });
});
