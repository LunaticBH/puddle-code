import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  nodeTextReaderFs,
  openArchiveText,
  TEXT_CALL_BYTES,
  TEXT_CHUNK_BYTES,
  utf8Boundary,
  withArchiveText,
  type TextStats,
} from '../../../src/history/archive/text-reader.js';
import { HistoryError } from '../../../src/history/errors.js';
import { assistant, human, textBlock, uuidFor } from '../../helpers/claude-export.js';
import { archiveWorld, chat, type ArchiveWorld } from '../../helpers/history-archive.js';
import { countingFs, fileBytes } from '../../helpers/history-reader.js';

/**
 * The archive's guarded raw-text reader (memory and history M6). Archives are
 * written by M4's real import. A link at any level is refused with one fixed
 * error naming no path, reads are bounded, and byte ranges are raw bytes.
 */
let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

/** Stats as a plain object, so a test can replace one field. */
function plainStats(stats: TextStats): TextStats {
  return {
    size: stats.size,
    dev: stats.dev,
    ino: stats.ino,
    isFile: () => stats.isFile(),
    isDirectory: () => stats.isDirectory(),
    isSymbolicLink: () => stats.isSymbolicLink(),
  };
}

async function oneChat(): Promise<ArchiveWorld> {
  world = archiveWorld();
  await world.importExport({ conversations: [chat(1, { messages: 4 })] });
  return world;
}

/** A link to `target` at `path`: a junction for a folder on Windows, a symbolic link elsewhere. */
function link(target: string, path: string, folder: boolean): boolean {
  try {
    symlinkSync(target, path, folder ? 'junction' : 'file');
    return true;
  } catch (error) {
    // A file symbolic link on Windows needs Developer Mode or elevation. Folders use junctions.
    if (process.platform === 'win32' && !folder) return false;
    throw error;
  }
}

async function refusal(promise: Promise<unknown>): Promise<HistoryError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HistoryError);
  return error as HistoryError;
}

describe('the guard', () => {
  it('opens a chat file and its offsets file and reads byte ranges of them', async () => {
    const w = await oneChat();
    const fs = countingFs();
    const whole = fileBytes(w.chatPath(1));
    await withArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(1) }, { fs }, async (file) => {
      expect(file.size).toBe(whole.length);
      expect((await file.read(10, 40)).equals(whole.subarray(10, 50))).toBe(true);
      // Cut at the size, never past it.
      expect((await file.read(whole.length - 5, 100)).length).toBe(5);
      const pieces: Buffer[] = [];
      for await (const piece of file.chunks(0, whole.length)) pieces.push(piece);
      expect(Buffer.concat(pieces).equals(whole)).toBe(true);
      await expect(file.read(0, TEXT_CALL_BYTES + 1)).rejects.toThrow(RangeError);
    });
    expect(fs.largest).toBeLessThanOrEqual(TEXT_CHUNK_BYTES);
    const offsets = await openArchiveText(w.paths, { kind: 'offsets', uuid: uuidFor(1) }, { fs });
    expect(offsets.size).toBeGreaterThan(44);
    await offsets.close();
  });

  it('refuses a chat that is not there as missing, and a malformed uuid as unsafe', async () => {
    const w = await oneChat();
    expect((await refusal(openArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(2) }))).code).toBe(
      'history_archive_missing',
    );
    expect((await refusal(openArchiveText(w.paths, { kind: 'chat', uuid: '../x' }))).code).toBe(
      'history_path_unsafe',
    );
    const empty = archiveWorld();
    try {
      expect(
        (await refusal(openArchiveText(empty.paths, { kind: 'chat', uuid: uuidFor(1) }))).code,
      ).toBe('history_archive_missing');
    } finally {
      empty.dispose();
    }
  });

  it('refuses a link at claude-app, at conversations and at an artifact folder, naming no path', async () => {
    world = archiveWorld();
    const conversation = chat(1);
    (conversation.chat_messages as unknown[]).push(
      assistant(1500, [
        textBlock('<antArtifact identifier="a" title="Plan">artifact body</antArtifact>'),
      ]),
    );
    await world.importExport({ conversations: [conversation] });
    const w = world;
    const outside = join(w.profilesDir, 'outside');
    mkdirSync(outside);
    const cases: Array<{ dir: string; target: () => Promise<unknown> }> = [
      {
        dir: w.paths.claudeApp,
        target: () => openArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(1) }),
      },
      {
        dir: w.paths.conversations,
        target: () => openArchiveText(w.paths, { kind: 'offsets', uuid: uuidFor(1) }),
      },
      {
        dir: join(w.paths.artifacts, uuidFor(1)),
        target: () =>
          openArchiveText(w.paths, { kind: 'artifact', uuid: uuidFor(1), name: '1-Plan.txt' }),
      },
    ];
    for (const { dir, target } of cases) {
      const aside = `${dir}.aside`;
      renameSync(dir, aside);
      link(aside, dir, true);
      const error = await refusal(target());
      expect(error.code).toBe('history_path_unsafe');
      expect(error.message).not.toContain(w.profilesDir);
      expect(error.message).not.toMatch(/[\\/]/);
      // Put it back for the next case.
      renameSync(dir, `${dir}.link`);
      renameSync(aside, dir);
    }
  });

  it('refuses a link swapped in for the chat file and for the offsets file', async (context) => {
    const w = await oneChat();
    const outside = join(w.profilesDir, 'secret.md');
    writeFileSync(outside, 'not part of the archive');
    for (const kind of ['chat', 'offsets'] as const) {
      const path =
        kind === 'chat' ? w.chatPath(1) : join(w.paths.conversations, `${uuidFor(1)}.offsets`);
      renameSync(path, `${path}.aside`);
      if (!link(outside, path, false)) {
        // Windows without Developer Mode cannot make a file link: the folder cases cover junctions.
        context.skip();
      }
      const error = await refusal(openArchiveText(w.paths, { kind, uuid: uuidFor(1) }));
      expect(error.code).toBe('history_path_unsafe');
      expect(error.message).not.toContain(w.profilesDir);
    }
  });

  it('refuses a handle whose inode is not the file the checks saw', async () => {
    const w = await oneChat();
    const fs = countingFs();
    fs.swap(w.chatPath(1));
    expect(
      (await refusal(openArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(1) }, { fs }))).code,
    ).toBe('history_path_unsafe');
  });

  it('compares file identities exactly, never through a rounded number', async () => {
    const w = await oneChat();
    // A Windows file index can pass 2^53, where two indices a few apart round to one number.
    const seen = await nodeTextReaderFs.lstat(w.chatPath(1));
    expect(typeof seen.ino).toBe('bigint');
    expect(typeof seen.dev).toBe('bigint');
    const handle = await nodeTextReaderFs.open(w.chatPath(1));
    try {
      const info = await handle.stat();
      expect(typeof info.ino).toBe('bigint');
      expect(info.ino).toBe(seen.ino);
      expect(info.size).toBe(fileBytes(w.chatPath(1)).length);
    } finally {
      await handle.close();
    }
    // Indices that a double would round together are still told apart.
    const big = 2n ** 60n;
    const fs = {
      ...nodeTextReaderFs,
      lstat: async (path: string) => {
        const stats = await nodeTextReaderFs.lstat(path);
        return path === w.chatPath(1) ? { ...plainStats(stats), ino: big } : stats;
      },
      open: async (path: string) => {
        const opened = await nodeTextReaderFs.open(path);
        return {
          ...opened,
          read: opened.read.bind(opened),
          close: opened.close.bind(opened),
          stat: async () => ({ ...plainStats(await opened.stat()), ino: big + 1n }),
        };
      },
    };
    expect(Number(big)).toBe(Number(big + 1n));
    expect(
      (await refusal(openArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(1) }, { fs }))).code,
    ).toBe('history_path_unsafe');
  });

  it('refuses a folder where the chat file goes', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    mkdirSync(join(world.paths.conversations, `${uuidFor(2)}.md`));
    expect(
      (await refusal(openArchiveText(world.paths, { kind: 'chat', uuid: uuidFor(2) }))).code,
    ).toBe('history_path_unsafe');
  });
});

describe('bounded reads', () => {
  it('reads deep into a file far larger than any disk read, without reading from the start', async () => {
    const w = await oneChat();
    const fs = countingFs();
    const GIB = 1024 * 1024 * 1024;
    // The real file keeps its identity for the guard. Its bytes come from a generator.
    fs.serve(w.chatPath(1), GIB, (position, length) =>
      Buffer.alloc(length, position % 2 === 0 ? 'a' : 'b'),
    );
    await withArchiveText(w.paths, { kind: 'chat', uuid: uuidFor(1) }, { fs }, async (file) => {
      expect(file.size).toBe(GIB);
      const bytes = await file.read(GIB - 1000, 1000);
      expect(bytes.length).toBe(1000);
    });
    expect(fs.total(w.chatPath(1))).toBe(1000);
  });
});

describe('UTF-8 boundaries', () => {
  it('moves a cut back to the start of a character, and keeps a byte range raw', async () => {
    world = archiveWorld();
    // A three-byte character straddling the first 64 KiB of a message's text.
    const text = `${'x'.repeat(TEXT_CHUNK_BYTES - 1)}€ and \u{1F600} end`;
    await world.importExport({
      conversations: [
        {
          ...chat(1, { messages: 0 }),
          chat_messages: [human(1000, [textBlock(text)])],
        },
      ],
    });
    const whole = fileBytes(world.chatPath(1));
    const euro = whole.indexOf(Buffer.from('€'));
    expect(utf8Boundary(whole, euro + 1)).toBe(euro);
    expect(utf8Boundary(whole, euro + 2)).toBe(euro);
    expect(utf8Boundary(whole, euro + 3)).toBe(euro + 3);
    const emoji = whole.indexOf(Buffer.from('\u{1F600}'));
    expect(utf8Boundary(whole, emoji + 3)).toBe(emoji);
    expect(utf8Boundary(whole, whole.length + 10)).toBe(whole.length);
    // Two ranges cut inside the character join back to it byte for byte.
    await withArchiveText(world.paths, { kind: 'chat', uuid: uuidFor(1) }, {}, async (file) => {
      const left = await file.read(euro - 10, 11);
      const right = await file.read(euro + 1, 12);
      expect(Buffer.concat([left, right]).toString('utf8')).toBe(
        whole.subarray(euro - 10, euro + 13).toString('utf8'),
      );
      expect(left.toString('utf8')).toContain('�');
    });
  });
});
