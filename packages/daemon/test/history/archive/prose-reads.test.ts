/**
 * What a prose page costs when every line starts with a backslash (memory and
 * history X1, findings F15 and F23): LaTeX and Windows paths put one at the
 * start of many lines, and the escape of each such line is decided from bytes
 * already read, reading the file only for a line whose start the bytes in
 * hand do not hold. Every archive is written by M4's real import of a
 * synthetic export.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { HEADER_BYTES } from '../../../src/history/archive/header.js';
import { readBlock, readPage } from '../../../src/history/archive/reader.js';
import { assistant, conversation, human, textBlock, uuidFor } from '../../helpers/claude-export.js';
import { archiveWorld, type ArchiveWorld } from '../../helpers/history-archive.js';
import { countingFs, readDeps } from '../../helpers/history-reader.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const UUID = uuidFor(1);
const KIB = 1024;

/** Short lines that each start with a backslash, about `bytes` long, with escaped look-alikes. */
function backslashLines(bytes: number): string {
  const kinds = [
    (i: number) => `\\frac{${i}}{2}`,
    (i: number) => `\\Users\\owner\\file-${i}.txt`,
    (i: number) => `\\item ${i}`,
    (i: number) => `\\\\server\\share\\${i}`,
    // Lines the archive escapes: the owner wrote a marker or an opener after backslashes.
    (i: number) => `\\<!-- puddle:m ${i} human -->`,
    (i: number) => `\\\\\`\`\`thinking ${i}`,
  ];
  const lines: string[] = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const line = kinds[i % kinds.length]!(i);
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join('\n');
}

async function oneLongChat(w: ArchiveWorld, text: string) {
  await w.importExport({
    conversations: [
      conversation({
        uuid: UUID,
        name: 'TITLE-MARKER',
        created_at: '2026-03-03T10:00:00.000Z',
        updated_at: '2026-03-03T10:01:00.000Z',
        chat_messages: [
          human(1000, [textBlock('TEXT-MARKER ask')]),
          assistant(1001, [textBlock(text)]),
        ],
      }),
    ],
  });
}

describe('a prose page of lines that start with a backslash', () => {
  it('reads a bounded number of bytes for a page and for a range, and reads back as written', async () => {
    world = archiveWorld();
    const text = backslashLines(250 * KIB);
    await oneLongChat(world, text);
    const fs = countingFs();
    const deps = readDeps(world.paths, fs);
    const chat = world.chatPath(1);

    // Message 2 alone fills the page.
    const page = await readPage(deps, UUID, { from: 2 });
    const pageBytes = fs.total(chat);
    const message = page.messages[0]!;
    expect(message.parts).toHaveLength(1);
    const part = message.parts[0]!;
    expect(part.type).toBe('prose');
    // The text a page shows is the owner's text, cut at what it shows.
    expect(text.startsWith(part.text)).toBe(true);
    expect(part.text.length).toBeGreaterThan(200 * KIB);
    // The header, the layout of the message and its text, with room to spare: never 64 KiB a line.
    expect(pageBytes).toBeLessThan(HEADER_BYTES + 3 * HISTORY_ARCHIVE_LIMITS.pageBytes);

    // The same part read back as 256 KiB ranges: the whole text, byte for byte.
    const before = fs.total(chat);
    const pieces: Buffer[] = [];
    for (let at = part.offset; at < part.offset + part.length;) {
      const length = Math.min(HISTORY_ARCHIVE_LIMITS.rangeBytes, part.offset + part.length - at);
      pieces.push((await readBlock(deps, UUID, at, length)).bytes);
      at += length;
    }
    expect(Buffer.concat(pieces).toString('utf8')).toBe(text);
    const rangeBytes = fs.total(chat) - before;
    // Each range reads from the marker to its end (the probe), then the range itself.
    expect(rangeBytes).toBeLessThan(4 * HISTORY_ARCHIVE_LIMITS.rangeBytes);
    // The before and after numbers for the acceptance record.
    console.log(`prose reads: page ${pageBytes} bytes, ranges ${rangeBytes} bytes`);
  });

  it('decides a line whose start the bytes in hand cut, from a small read of the file', async () => {
    world = archiveWorld();
    // One line of 70,000 backslashes, then a marker look-alike: the run passes any first window.
    const long = `${'\\'.repeat(70_000)}<!-- puddle:m 9 human -->`;
    const text = `start\n${long}\nend`;
    await oneLongChat(world, text);
    const fs = countingFs();
    const deps = readDeps(world.paths, fs);
    const page = await readPage(deps, UUID, { from: 2 });
    const part = page.messages[0]!.parts[0]!;
    expect(part.text).toBe(text);
    // A range that starts inside the run and ends before its end still decides from the file.
    const lineStart = part.offset + Buffer.byteLength('start\n');
    const range = await readBlock(deps, UUID, lineStart, 10);
    // The escape added one backslash at the line's start, removed here.
    expect(range.bytes.toString('latin1')).toBe('\\'.repeat(9));
  });

  it('holds the event-loop delay gate while such a chat is paged', async (context) => {
    world = archiveWorld();
    await oneLongChat(world, backslashLines(250 * KIB));
    const deps = readDeps(world.paths, countingFs());
    const { verdict } = await gateLoopDelay(async () => {
      for (let i = 0; i < 20; i++) await readPage(deps, UUID, { from: 2 });
    });
    // The loop-delay numbers for the acceptance record.
    console.log(`prose paging loop delay: ${verdict.summary}`);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  }, 120_000);
});
