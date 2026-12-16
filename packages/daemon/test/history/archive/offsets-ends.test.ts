/**
 * Offsets judged by where each message ends (memory and history X1, F13).
 * A record whose end is neither the chat file's end nor the start of the
 * next message's marker line is stale, so the reader rebuilds instead of
 * showing a message cut short. A store that could not write new offsets
 * removes the old ones. Every archive is written by M4's real import of a
 * synthetic export.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OFFSETS_HEADER_BYTES,
  OFFSETS_RECORD_BYTES,
  offsetsName,
} from '../../../src/history/archive/offsets.js';
import { readBlock, readPage } from '../../../src/history/archive/reader.js';
import { uuidFor } from '../../helpers/claude-export.js';
import {
  archiveWorld,
  chat,
  codeError,
  hookedFs,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { countingFs, readDeps } from '../../helpers/history-reader.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const UUID = uuidFor(1);

const threeMessages = (word: string) =>
  chat(1, {
    messages: 3,
    text: (i) =>
      [
        `TEXT-MARKER first ${word}`,
        `TEXT-MARKER second ${word}\n\nwith a closing line`,
        `TEXT-MARKER third ${word}\n\nand its own closing line`,
      ][i]!,
  });

const offsetsPath = (w: ArchiveWorld) => join(w.paths.conversations, offsetsName(UUID));

/** Rewrites record `n`'s length in place: same widths, same file size, same header. */
function shortenRecord(w: ArchiveWorld, n: number, by: number): void {
  const path = offsetsPath(w);
  const text = readFileSync(path, 'latin1');
  const at = OFFSETS_HEADER_BYTES + (n - 1) * OFFSETS_RECORD_BYTES + 17;
  const length = Number(text.slice(at, at + 16));
  const changed = text.slice(0, at) + String(length - by).padStart(16, '0') + text.slice(at + 16);
  expect(changed.length).toBe(text.length);
  writeFileSync(path, changed, 'latin1');
}

describe('a record that ends before its message does', () => {
  it('is stale in a page, which rebuilds and shows the whole message', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [threeMessages('one')] });
    shortenRecord(world, 2, 12);
    const rebuilds: string[] = [];
    const page = await readPage(readDeps(world.paths, countingFs(), rebuilds), UUID, {});
    expect(rebuilds).toEqual([UUID]);
    expect(page.messages[1]!.parts.map((part) => part.text).join('\n')).toBe(
      'TEXT-MARKER second one\n\nwith a closing line',
    );
  });

  it('is stale for the last message too, whose end must be the file end', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [threeMessages('one')] });
    shortenRecord(world, 3, 12);
    const rebuilds: string[] = [];
    const page = await readPage(readDeps(world.paths, countingFs(), rebuilds), UUID, { from: 3 });
    expect(rebuilds).toEqual([UUID]);
    expect(page.messages[0]!.parts.map((part) => part.text).join('\n')).toBe(
      'TEXT-MARKER third one\n\nand its own closing line',
    );
  });

  it('is stale for a range, which rebuilds and serves the bytes', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [threeMessages('one')] });
    const fresh = await readPage(readDeps(world.paths, countingFs()), UUID, { from: 2 });
    const part = fresh.messages[0]!.parts[0]!;
    shortenRecord(world, 2, 12);
    const rebuilds: string[] = [];
    const block = await readBlock(
      readDeps(world.paths, countingFs(), rebuilds),
      UUID,
      part.offset + part.length - 10,
      10,
    );
    expect(rebuilds).toEqual([UUID]);
    expect(block.bytes.toString('utf8')).toBe('osing line');
  });
});

describe('the cost of the check', () => {
  it('reads at most one small probe more for a page of short messages', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 40 })] });
    const fs = countingFs();
    const rebuilds: string[] = [];
    const page = await readPage(readDeps(world.paths, fs, rebuilds), UUID, { limit: 20 });
    expect(rebuilds).toEqual([]);
    expect(page.messages).toHaveLength(20);
    const size = statSync(world.chatPath(1)).size;
    // The header, each message laid out and its text read, then one probe after message 20.
    const bytes = fs.total(world.chatPath(1));
    // The numbers for the acceptance record.
    console.log(`offsets end check: page ${bytes} bytes of a ${size}-byte chat`);
    expect(bytes).toBeLessThanOrEqual(PAGE_BYTES_BEFORE + 161);
  });
});

describe('a store that could not write new offsets', () => {
  it('removes the old offsets, so no reader trusts them for the new chat file', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [threeMessages('one')] });
    expect(existsSync(offsetsPath(world))).toBe(true);
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && String(args[1]).endsWith('.offsets')) throw codeError('EIO');
    });
    const run = await world.importExport(
      { conversations: [threeMessages('two')] },
      { deps: { fs }, id: '7000000000000001' },
    );
    expect(run.summary.counts).toMatchObject({ superseded: 1 });
    expect(world.report('7000000000000001')).toMatchObject({ offsets_not_written: 1 });
    expect(existsSync(offsetsPath(world))).toBe(false);
    const rebuilds: string[] = [];
    const page = await readPage(readDeps(world.paths, countingFs(), rebuilds), UUID, {});
    expect(rebuilds).toEqual([UUID]);
    expect(page.messages[0]!.parts[0]!.text).toBe('TEXT-MARKER first two');
  });
});

/** Measured before the check existed (X1): the same page read 4,132 bytes of a 6,632-byte chat. */
const PAGE_BYTES_BEFORE = 4132;
