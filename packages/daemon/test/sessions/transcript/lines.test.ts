import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, mkdtemp, open, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cut } from '../../../src/sessions/transcript/bounded-json.js';
import {
  LINE_LIMITS,
  TranscriptLinesError,
  findLineStarts,
  readLines,
  readSpans,
  type LineFiles,
  type ReadLinesOptions,
  type ReadLinesResult,
  type TranscriptLine,
} from '../../../src/sessions/transcript/lines.js';

const MiB = 1024 * 1024;
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'puddle-lines-'));
  file = join(dir, 'ref.jsonl');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A real file opener that records every read length and the bytes it returned. */
function countingFiles() {
  const reads: number[] = [];
  const files: LineFiles = {
    open: async (path) => {
      const handle = await open(path, 'r');
      return {
        stat: () => handle.stat(),
        close: () => handle.close(),
        read: async (buffer, offset, length, position) => {
          reads.push(length);
          return handle.read(buffer, offset, length, position);
        },
      };
    },
  };
  return { files, reads, total: () => reads.reduce((sum, n) => sum + n, 0) };
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`;

/** Follow continuations until the reader reaches the end of the complete lines. */
async function readAll(path: string, options: ReadLinesOptions = {}) {
  const lines: TranscriptLine[] = [];
  const pages: ReadLinesResult[] = [];
  let from = options.from ?? 0;
  let inside: number | undefined;
  for (;;) {
    const page = await readLines(path, { ...options, from, inside });
    pages.push(page);
    lines.push(...page.lines);
    if (page.done) return { lines, requests: pages.length, pages };
    expect(page.next).toBeGreaterThan(from); // always progress
    from = page.next;
    inside = page.inside ?? undefined;
  }
}

describe('readLines', () => {
  it('reads complete lines with their offsets and parses them', async () => {
    const a = line({ type: 'user', n: 1 });
    const b = line({ type: 'assistant', n: 2 });
    await writeFile(file, a + b);
    const page = await readLines(file);
    expect(page).toMatchObject({
      done: true,
      next: a.length + b.length,
      size: a.length + b.length,
    });
    expect(page.lines).toEqual([
      {
        kind: 'record',
        offset: 0,
        end: a.length,
        bytes: a.length - 1,
        parse: 'json',
        type: 'user',
        truncated: false,
        omitted: false,
        value: { type: 'user', n: 1 },
      },
      expect.objectContaining({
        offset: a.length,
        type: 'assistant',
        value: { type: 'assistant', n: 2 },
      }),
    ]);
  });

  it('does not emit a partial last line and leaves the cursor at its start', async () => {
    const a = line({ type: 'user' });
    await writeFile(file, `${a}{"type":"assist`);
    const page = await readLines(file);
    expect(page.lines).toHaveLength(1);
    expect(page.next).toBe(a.length);
    expect(page.done).toBe(true);

    await appendFile(file, 'ant"}\n');
    const later = await readLines(file, { from: page.next });
    expect(later.lines).toEqual([expect.objectContaining({ offset: a.length, type: 'assistant' })]);
  });

  it('strips one carriage return before the newline', async () => {
    await writeFile(file, '{"type":"user"}\r\n{"type":"x"}\n');
    const page = await readLines(file);
    expect(page.lines[0]).toMatchObject({ offset: 0, end: 17, bytes: 15, value: { type: 'user' } });
    expect(page.lines[1]).toMatchObject({ offset: 17, bytes: 12 });
  });

  it('skips blank lines and reports malformed ones by size only', async () => {
    const secret = 'zq-marker-7f3a';
    await writeFile(file, `\n\r\n{"type":"user","text":"${secret}"\n{"type":"x"}\n`);
    const page = await readLines(file);
    expect(page.lines.map((entry) => entry.kind)).toEqual(['invalid', 'record']);
    expect(page.lines[0]).toEqual({ kind: 'invalid', offset: 3, end: 42, bytes: 38 });
    expect(JSON.stringify(page)).not.toContain(secret);
  });

  it('reports a 9 MiB line as oversized with exact bytes and never holds more than 64 KiB', async () => {
    const big = 9 * MiB + 17;
    const handle = await open(file, 'w');
    await handle.write(line({ type: 'user' }));
    const filler = Buffer.alloc(MiB, 'a');
    await handle.write('{"type":"user","text":"');
    let written = 23;
    while (written + filler.length < big - 2) written += (await handle.write(filler)).bytesWritten;
    await handle.write(Buffer.alloc(big - 2 - written, 'b'));
    await handle.write('"}\n');
    await handle.write(line({ type: 'after' }));
    await handle.close();

    const { files, reads } = countingFiles();
    const { lines, pages } = await readAll(file, { files });
    const start = line({ type: 'user' }).length;
    expect(lines.map((entry) => entry.kind)).toEqual(['record', 'oversized', 'record']);
    expect(lines[1]).toEqual({
      kind: 'oversized',
      offset: start,
      end: start + big + 1,
      bytes: big,
    });
    expect(lines[2]).toMatchObject({ type: 'after', offset: start + big + 1 });
    expect(Math.max(...reads)).toBeLessThanOrEqual(LINE_LIMITS.chunkBytes);
    // The oversized line was left mid-way once, and resumed from inside it.
    expect(pages.some((page) => page.inside === start)).toBe(true);
    for (const page of pages) {
      expect(page.stats.heldBytes).toBeLessThanOrEqual(LINE_LIMITS.parseBytes);
      expect(page.stats.rawBytes).toBeLessThanOrEqual(
        LINE_LIMITS.rawBytes + LINE_LIMITS.chunkBytes,
      );
    }
  });

  it('streams a line over 64 KiB through bounded JSON', async () => {
    const text = 'x'.repeat(100 * 1024);
    await writeFile(file, line({ type: 'user', message: { content: text } }));
    const page = await readLines(file);
    expect(page.lines[0]).toMatchObject({ kind: 'record', parse: 'bounded', type: 'user' });
    const content = (page.lines[0] as { value: { message: { content: unknown } } }).value.message
      .content;
    expect(content).toBeInstanceOf(Cut);
    expect(content).toMatchObject({ kind: 'string', bytes: 100 * 1024 });
    expect(page.stats.heldBytes).toBeLessThanOrEqual(LINE_LIMITS.parseBytes);
  });

  it('skips a large housekeeping line after its type without building it', async () => {
    const blob = line({ type: 'api-request-blob', body: 'q'.repeat(2 * MiB) });
    const after = line({ type: 'user' });
    await writeFile(file, blob + after);
    const page = await readLines(file, { skipType: (type) => type === 'api-request-blob' });
    expect(page.lines).toEqual([
      {
        kind: 'skipped',
        offset: 0,
        end: blob.length,
        bytes: blob.length - 1,
        type: 'api-request-blob',
      },
      expect.objectContaining({ kind: 'record', offset: blob.length, type: 'user' }),
    ]);
  });

  it('stops at the raw budget with a continuation that loses and repeats nothing', async () => {
    const lines = Array.from({ length: 20 }, (_, i) =>
      line({ type: 'user', i, pad: 'p'.repeat(MiB) }),
    );
    await writeFile(file, lines.join(''));
    const { files, total } = countingFiles();
    const first = await readLines(file, { files });
    expect(first.done).toBe(false);
    expect(first.next).toBe(lines.slice(0, first.lines.length).join('').length);
    expect(first.lines.length).toBeGreaterThan(0);
    expect(total()).toBeLessThanOrEqual(LINE_LIMITS.rawBytes + LINE_LIMITS.chunkBytes);

    const { lines: all, requests } = await readAll(file);
    expect(requests).toBeGreaterThan(2);
    expect(all.map((entry) => (entry as { value: { i: number } }).value.i)).toEqual(
      Array.from({ length: 20 }, (_, i) => i),
    );
  });

  it('honours maxLines and an end offset', async () => {
    const parts = Array.from({ length: 6 }, (_, i) => line({ type: 'user', i }));
    await writeFile(file, parts.join(''));
    const limited = await readLines(file, { maxLines: 2 });
    expect(limited.lines).toHaveLength(2);
    expect(limited).toMatchObject({ done: false, next: parts[0]!.length + parts[1]!.length });
    const end = parts.slice(0, 4).join('').length;
    const bounded = await readLines(file, { from: parts[0]!.length, end });
    expect(bounded.lines.map((entry) => (entry as { value: { i: number } }).value.i)).toEqual([
      1, 2, 3,
    ]);
    expect(bounded).toMatchObject({ done: true, next: end });
  });

  it('decodes a multibyte character split over a chunk edge, in small and large lines', async () => {
    const chunk = LINE_LIMITS.chunkBytes;
    const prefix = '{"type":"user","text":"';
    const first = `${prefix}${'a'.repeat(40_001 - prefix.length - 3)}"}\n`;
    // Small line: the 3-byte "€" straddles the first chunk edge.
    const pad = 'a'.repeat(chunk - first.length - prefix.length - 1);
    const small = `${prefix}${pad}€x"}\n`;
    expect(small.length).toBeLessThan(LINE_LIMITS.parseBytes);
    // Large line: 4-byte emoji, misaligned with the chunk edges of a 200 KiB line.
    const large = `${prefix}${'😀'.repeat(50 * 1024)}"}\n`;
    expect((first.length + Buffer.byteLength(small) + prefix.length) % 4).not.toBe(0);
    await writeFile(file, first + small + large);
    const page = await readLines(file);
    expect(page.lines[1]).toMatchObject({ parse: 'json', offset: first.length });
    expect((page.lines[1] as { value: { text: string } }).value.text).toBe(`${pad}€x`);
    expect(page.lines[2]).toMatchObject({ parse: 'bounded', bytes: Buffer.byteLength(large) - 1 });
    const cut = (page.lines[2] as { value: { text: Cut } }).value.text;
    expect(cut).toMatchObject({ kind: 'string', bytes: 200 * 1024 });
    expect(cut.head).toBe('😀'.repeat(cut.head.length / 2));
  });

  it('yields to the event loop while reading many lines', async () => {
    await writeFile(
      file,
      Array.from({ length: 300 }, (_, i) => line({ type: 'user', i })).join(''),
    );
    let yields = 0;
    const page = await readLines(file, {
      pause: async () => {
        yields += 1;
      },
    });
    expect(page.lines).toHaveLength(300);
    expect(yields).toBeGreaterThanOrEqual(4);
  });

  it('stops a page of tiny lines at the default line cap', async () => {
    const count = LINE_LIMITS.maxLines + 500;
    await writeFile(file, 'x\n1\n'.repeat(count / 2));
    const page = await readLines(file);
    expect(page.lines).toHaveLength(LINE_LIMITS.maxLines);
    expect(page).toMatchObject({ done: false, next: 2 * LINE_LIMITS.maxLines });
    // A larger request is clamped to the same cap.
    const asked = await readLines(file, { maxLines: count });
    expect(asked.lines).toHaveLength(LINE_LIMITS.maxLines);
    expect(asked.done).toBe(false);
  });

  it('excludes the carriage return when an oversized line resumes at its newline', async () => {
    const big = 9 * MiB;
    const handle = await open(file, 'w');
    await handle.write('{"type":"user","text":"');
    let written = 23;
    const filler = Buffer.alloc(MiB, 'a');
    while (written + filler.length < big - 2) written += (await handle.write(filler)).bytesWritten;
    await handle.write(Buffer.alloc(big - 2 - written, 'b'));
    await handle.write('"}\r\n');
    await handle.close();
    // A previous request stopped with `next` exactly at the `\n`.
    const page = await readLines(file, { from: big + 1, inside: 0 });
    expect(page.lines).toEqual([{ kind: 'oversized', offset: 0, end: big + 2, bytes: big }]);
    const plain = await readLines(file, { from: big, inside: 0 });
    expect(plain.lines).toEqual([{ kind: 'oversized', offset: 0, end: big + 2, bytes: big }]);
  });

  it.skipIf(process.platform === 'win32')('refuses a symbolic link to a transcript', async () => {
    await writeFile(file, line({ type: 'user' }));
    const link = join(dir, 'link.jsonl');
    await symlink(file, link);
    await expect(readLines(link)).rejects.toMatchObject({ code: 'not_file' });
    await expect(findLineStarts(link, { before: 0, count: 1 })).rejects.toMatchObject({
      code: 'not_file',
    });
  });

  it('refuses a file whose identity differs from the one the caller checked', async () => {
    await writeFile(file, line({ type: 'user' }));
    const info = await stat(file);
    const same = await readLines(file, { identity: { dev: info.dev, ino: info.ino } });
    expect(same.lines).toHaveLength(1);
    await expect(
      readLines(file, { identity: { dev: info.dev, ino: info.ino + 1 } }),
    ).rejects.toMatchObject({ code: 'replaced' });
    await expect(
      findLineStarts(file, { before: 0, count: 1, identity: { dev: info.dev + 1, ino: info.ino } }),
    ).rejects.toMatchObject({ code: 'replaced' });
  });

  it('refuses a start beyond the end, a directory and a missing file with fixed messages', async () => {
    await writeFile(file, line({ type: 'user' }));
    await expect(readLines(file, { from: 10_000 })).rejects.toMatchObject({ code: 'beyond_end' });
    await expect(readLines(dir)).rejects.toMatchObject({ code: 'not_file' });
    const missing = join(dir, 'gone.jsonl');
    const error = await readLines(missing).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TranscriptLinesError);
    expect(error).toMatchObject({ code: 'missing' });
    expect(String((error as Error).message)).not.toContain(dir);
    await expect(readLines(file, { from: -1 })).rejects.toMatchObject({ code: 'invalid_range' });
  });

  it('hashes the bytes before each line boundary from the same reads', async () => {
    // Short lines, lines over a chunk and lines over 64 KiB, so windows cross chunk edges.
    const sizes = [10, 300, 5, 70_000, 2, 65_530, 200, 1, 130_000, 40];
    const text = sizes.map((size, i) => `{"n":${i},"s":"${'q'.repeat(size)}"}\n`).join('');
    await writeFile(file, text);
    const bytes = Buffer.from(text);
    const hash = (before: Buffer) => before.toString('base64');
    const window = (at: number) => hash(bytes.subarray(Math.max(0, at - 256), at));
    const boundaryHash = { bytes: 256, hash };
    const all = await readLines(file, { boundaryHash });
    expect(all.lines).toHaveLength(sizes.length);
    for (const line of all.lines) {
      expect(line.hashBefore).toBe(window(line.offset));
      expect(line.hashAfter).toBe(window(line.end));
    }
    // A call starting part-way reads the window before it once.
    const from = all.lines[3]!.offset;
    const later = await readLines(file, { from, boundaryHash });
    expect(later.lines[0]!.hashBefore).toBe(window(from));
    expect(later.lines.at(-1)!.hashAfter).toBe(window(bytes.length));
    // Without the option nothing is hashed.
    expect((await readLines(file)).lines[0]!.hashBefore).toBeUndefined();
    await expect(readLines(file, { boundaryHash: { bytes: 0, hash } })).rejects.toMatchObject({
      code: 'invalid_range',
    });
  });
});

describe('findLineStarts', () => {
  it('finds the starts of the lines before an offset, oldest first', async () => {
    const parts = ['{"a":1}\n', '{"b":2}\n', '{"c":3}\n'];
    await writeFile(file, parts.join(''));
    const size = parts.join('').length;
    await expect(findLineStarts(file, { before: size, count: 2 })).resolves.toMatchObject({
      starts: [8, 16],
      reachedStart: false,
    });
    await expect(findLineStarts(file, { before: size, count: 10 })).resolves.toMatchObject({
      starts: [0, 8, 16],
      reachedStart: true,
    });
    await expect(findLineStarts(file, { before: 0, count: 3 })).resolves.toMatchObject({
      starts: [],
      reachedStart: true,
    });
  });

  it('finds the start of a 2 MiB line when reading backwards', async () => {
    const first = line({ type: 'user' });
    const long = line({ type: 'assistant', pad: 'z'.repeat(2 * MiB) });
    const last = line({ type: 'user', n: 3 });
    await writeFile(file, first + long + last);
    const { files, reads } = countingFiles();
    const found = await findLineStarts(file, {
      before: first.length + long.length,
      count: 1,
      files,
    });
    expect(found.starts).toEqual([first.length]);
    expect(Math.max(...reads)).toBeLessThanOrEqual(LINE_LIMITS.chunkBytes);
    const page = await readLines(file, { from: found.starts[0], maxLines: 1 });
    expect(page.lines[0]).toMatchObject({ type: 'assistant', offset: first.length });
  });

  it('stops at its raw budget and can be resumed from where it stopped', async () => {
    const first = line({ type: 'user' });
    const long = line({ type: 'assistant', pad: 'z'.repeat(3 * MiB) });
    await writeFile(file, first + long);
    const size = first.length + long.length;
    const partial = await findLineStarts(file, { before: size, count: 1, maxRawBytes: MiB });
    expect(partial.starts).toEqual([]);
    expect(partial.reachedStart).toBe(false);
    expect(partial.scannedFrom).toBeGreaterThan(0);
    expect(size - partial.scannedFrom).toBeLessThanOrEqual(MiB + LINE_LIMITS.chunkBytes);
    let scannedFrom = partial.scannedFrom;
    let starts: number[] = [];
    while (!starts.length) {
      const next = await findLineStarts(file, {
        before: size,
        scannedFrom,
        count: 1,
        maxRawBytes: MiB,
      });
      expect(next.scannedFrom).toBeLessThan(scannedFrom);
      starts = next.starts;
      scannedFrom = next.scannedFrom;
    }
    expect(starts).toEqual([first.length]);
  });

  it('clamps the number of starts to the line cap', async () => {
    const count = LINE_LIMITS.maxLines + 500;
    await writeFile(file, '1\n'.repeat(count));
    const found = await findLineStarts(file, { before: 2 * count, count });
    expect(found.starts).toHaveLength(LINE_LIMITS.maxLines);
    expect(found.reachedStart).toBe(false);
    expect(found.starts[0]).toBe(2 * (count - LINE_LIMITS.maxLines));
  });

  it('resuming at a line boundary still finds the line that starts there', async () => {
    const first = line({ type: 'user', pad: 'a'.repeat(1000) });
    const second = line({ type: 'user', pad: 'b'.repeat(1000) });
    await writeFile(file, first + second);
    const size = first.length + second.length;
    // Pretend an earlier call scanned exactly the second line's bytes.
    const found = await findLineStarts(file, { before: size, scannedFrom: first.length, count: 1 });
    expect(found.starts).toEqual([first.length]);
    await expect(
      findLineStarts(file, { before: size, scannedFrom: size + 1, count: 1 }),
    ).rejects.toMatchObject({ code: 'invalid_range' });
  });
});

describe('readSpans', () => {
  it('reads short ranges through one handle and cuts a range at the end', async () => {
    await writeFile(file, 'abcdefghij');
    const counter = countingFiles();
    const { size, buffers } = await readSpans(
      file,
      [
        { position: 0, length: 3 },
        { position: 8, length: 5 },
        { position: 12, length: 2 },
      ],
      { files: counter.files },
    );
    expect(size).toBe(10);
    expect(buffers.map((buffer) => buffer.toString())).toEqual(['abc', 'ij', '']);
    expect(counter.total()).toBe(5);
  });

  it('refuses a long span, a negative position and a swapped file', async () => {
    await writeFile(file, 'abc');
    await expect(readSpans(file, [{ position: 0, length: 4097 }])).rejects.toMatchObject({
      code: 'invalid_range',
    });
    await expect(readSpans(file, [{ position: -1, length: 1 }])).rejects.toMatchObject({
      code: 'invalid_range',
    });
    await expect(
      readSpans(file, [{ position: 0, length: 1 }], { identity: { dev: 0, ino: 0 } }),
    ).rejects.toMatchObject({ code: 'replaced' });
  });
});
