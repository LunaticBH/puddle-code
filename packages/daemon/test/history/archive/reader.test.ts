import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HistoryArchiveMessage, HistoryArchivePage } from '@puddle/shared';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { ARCHIVE_FORMAT_VERSION } from '../../../src/history/archive/format.js';
import { HEADER_BYTES } from '../../../src/history/archive/header.js';
import { offsetsHeader, offsetsRecord } from '../../../src/history/archive/offsets.js';
import { partText } from '../../../src/history/archive/parts.js';
import { readBlock, readPage } from '../../../src/history/archive/reader.js';
import { withArchiveText } from '../../../src/history/archive/text-reader.js';
import { HistoryError } from '../../../src/history/errors.js';
import type { JsonObject, JsonValue } from '../../../src/history/archive/model.js';
import {
  assistant,
  attachment,
  conversation,
  human,
  textBlock,
  thinkingBlock,
  timeAt,
  toolResultBlock,
  toolUseBlock,
  uuidFor,
} from '../../helpers/claude-export.js';
import { archiveWorld, type ArchiveWorld } from '../../helpers/history-archive.js';
import { countingFs, fileBytes, readDeps } from '../../helpers/history-reader.js';

/**
 * Pages of an archived chat (memory and history M6). Every archive is written
 * by M4's real import of a synthetic export, and every expectation is what
 * the writer was given.
 */
let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

interface Expected {
  type: string;
  name: string | null;
  text?: string;
  json?: JsonValue;
}

const UUID = uuidFor(1);

/** Message `i` of the mixed chat, and the parts it must read back as. */
function mixedMessage(i: number): { message: JsonObject; parts: Expected[] } {
  const id = 10_000 + i;
  const blocks: JsonValue[] = [];
  const parts: Expected[] = [];
  const prose = (text: string) => {
    const last = parts.at(-1);
    if (last?.type === 'prose') last.text = `${last.text}\n\n${text}`;
    else parts.push({ type: 'prose', name: null, text });
  };
  const text =
    i % 13 === 0
      ? `Message ${i}\n<!-- puddle:m 7 human -->\n\\<!-- puddle:m 3 -->\n\`\`\`\`thinking\nnot a fence\n\`\`\`\`\nend`
      : i % 17 === 0
        ? `Code ${i}:\n\n\`\`\`js\nconst x = ${i};\n\`\`\``
        : `Message ${i} says héllo €`;
  blocks.push(textBlock(text));
  prose(text);
  if (i % 3 === 0) {
    const thought = `thinking ${i}\n\`\`\`tool-result inner\nnested ${i}\n\`\`\``;
    blocks.push(thinkingBlock(thought));
    parts.push({ type: 'thinking', name: null, text: thought });
  }
  if (i % 5 === 0) {
    const input = { query: `q ${i}`, depth: i };
    blocks.push(toolUseBlock('search', input, `tool-${i}`));
    parts.push({ type: 'tool-call', name: 'search', json: input });
    const result = `result ${i}\n<!-- puddle:m ${i + 1} assistant -->`;
    blocks.push(toolResultBlock(result, { toolUseId: `tool-${i}` }));
    parts.push({ type: 'tool-result', name: 'search', text: result });
  }
  if (i % 11 === 0) {
    const block = { type: 'mystery', value: i };
    blocks.push(block);
    parts.push({ type: 'unknown', name: 'mystery', json: block });
  }
  const attachments: JsonObject[] = [];
  if (i % 7 === 0) {
    attachments.push(
      attachment({ file_name: `notes-${i}.txt`, file_size: 12, extracted_content: `notes ${i}` }),
    );
    prose(`Attachment: notes-${i}.txt, 12 bytes`);
    parts.push({ type: 'attachment', name: `notes-${i}.txt`, text: `notes ${i}` });
  }
  const make = i % 2 === 0 ? human : assistant;
  return { message: make(id, blocks, attachments.length ? { attachments } : {}), parts };
}

function partsOf(message: HistoryArchiveMessage): Expected[] {
  return message.parts.map((part) =>
    part.type === 'tool-call' || part.type === 'unknown'
      ? { type: part.type, name: part.name, json: JSON.parse(part.text) as JsonValue }
      : { type: part.type, name: part.name, text: part.text },
  );
}

async function importChat(messages: JsonValue[], title = 'Mixed chat'): Promise<ArchiveWorld> {
  world = archiveWorld();
  await world.importExport({
    conversations: [
      conversation({
        uuid: UUID,
        name: title,
        created_at: timeAt(0),
        updated_at: timeAt(1),
        chat_messages: messages,
      }),
    ],
  });
  return world;
}

type PageArgs = Parameters<typeof readPage>[2];

const offsetsPath = (w: ArchiveWorld) => join(w.paths.conversations, `${UUID}.offsets`);

describe('paging', () => {
  it('covers every message of a 5,000-message chat exactly once, forward and backward', async () => {
    const built = Array.from({ length: 5000 }, (_, i) => mixedMessage(i + 1));
    const w = await importChat(built.map((b) => b.message));
    const deps = readDeps(w.paths, countingFs());
    const check = (page: HistoryArchivePage, seen: Map<number, number>) => {
      for (const message of page.messages) {
        seen.set(message.number, (seen.get(message.number) ?? 0) + 1);
        expect(partsOf(message), `message ${message.number}`).toEqual(
          built[message.number - 1]!.parts,
        );
        expect(message.rest).toBeNull();
        for (const part of message.parts) expect(part.shown).toBe(part.length);
      }
    };
    const forward = new Map<number, number>();
    let page = await readPage(deps, UUID, {});
    expect(page.total).toBe(5000);
    expect(page.chat).toMatchObject({ title: 'Mixed chat', messages: 5000, uuid: UUID });
    let pages = 0;
    for (;;) {
      check(page, forward);
      pages++;
      expect(page.messages.length).toBeLessThanOrEqual(HISTORY_ARCHIVE_LIMITS.pageMessages);
      if (page.last === page.total) break;
      page = await readPage(deps, UUID, { from: page.last! + 1 });
    }
    expect(forward.size).toBe(5000);
    expect([...forward.values()].every((n) => n === 1)).toBe(true);
    expect(pages).toBeGreaterThanOrEqual(50);
    // Backward from past the end, each page ending just before the last one's first.
    const backward = new Map<number, number>();
    page = await readPage(deps, UUID, { before: 999_999 });
    expect(page.last).toBe(5000);
    for (;;) {
      check(page, backward);
      if (page.first === 1) break;
      const before: number = page.first!;
      page = await readPage(deps, UUID, { before });
      expect(page.last).toBe(before - 1);
    }
    expect(backward.size).toBe(5000);
    expect([...backward.values()].every((n) => n === 1)).toBe(true);
    // The reveal of message 4,200 opens there in one read.
    page = await readPage(deps, UUID, { from: 4200, limit: 1 });
    expect(page.first).toBe(4200);
    // Past the end: an empty page that still says the total.
    page = await readPage(deps, UUID, { from: 5001 });
    expect(page).toMatchObject({ first: null, last: null, messages: [], total: 5000 });
  }, 120_000);

  it('pages both ways over messages too large for 100 to fit a page, each exactly once', async () => {
    // About 6 KiB a message: a page stops at its byte cap long before 100 messages.
    const w = await importChat(
      Array.from({ length: 400 }, (_, i) =>
        (i % 2 ? assistant : human)(10_000 + i, [textBlock(`${i} ${'z'.repeat(6000)}`)]),
      ),
    );
    const deps = readDeps(w.paths, countingFs());
    const walk = async (step: (page: HistoryArchivePage) => PageArgs | null, start: PageArgs) => {
      const seen: number[] = [];
      let page = await readPage(deps, UUID, start);
      for (;;) {
        expect(page.messages.length).toBeLessThan(HISTORY_ARCHIVE_LIMITS.pageMessages);
        expect(page.messages.map((m) => m.number)).toEqual(
          Array.from({ length: page.messages.length }, (_, i) => page.first! + i),
        );
        seen.push(...page.messages.map((m) => m.number));
        const next = step(page);
        if (!next) return seen;
        page = await readPage(deps, UUID, next);
      }
    };
    const forward = await walk((p) => (p.last === p.total ? null : { from: p.last! + 1 }), {});
    const backward = await walk((p) => (p.first === 1 ? null : { before: p.first! }), {
      before: 401,
    });
    const all = Array.from({ length: 400 }, (_, i) => i + 1);
    expect(forward).toEqual(all);
    expect([...backward].sort((a, b) => a - b)).toEqual(all);
    expect(new Set(backward).size).toBe(400);
  }, 60_000);

  it('reads the first page of a 40 MiB chat within its raw read budget', async () => {
    const long = 'w'.repeat(8.5 * 1024);
    const w = await importChat(
      Array.from({ length: 5000 }, (_, i) => human(10_000 + i, [textBlock(`${i} ${long}`)])),
    );
    expect(fileBytes(w.chatPath(1)).length).toBeGreaterThan(40 * 1024 * 1024);
    const fs = countingFs();
    const page = await readPage(readDeps(w.paths, fs), UUID, {});
    expect(page.messages.length).toBeGreaterThan(20);
    // The header read, then each page message read twice (its layout and its text).
    expect(fs.total(w.chatPath(1))).toBeLessThan(
      HEADER_BYTES + 2 * HISTORY_ARCHIVE_LIMITS.pageBytes + 64 * 1024,
    );
    expect(fs.largest).toBeLessThanOrEqual(HEADER_BYTES);
    expect(fs.total(offsetsPath(w))).toBeLessThan(16 * 1024);
  }, 120_000);

  it('reads a message deep in a 1 GiB file from its offset, never from the start', async () => {
    const w = await importChat([
      human(1, [textBlock('first')]),
      assistant(2, [toolResultBlock('PADDING-HERE', { name: 'big' })]),
      human(3, [textBlock('the deep message')]),
    ]);
    const real = fileBytes(w.chatPath(1));
    const pad = real.indexOf('PADDING-HERE');
    const GIB = 1024 * 1024 * 1024;
    const grow = GIB - real.length;
    const fs = countingFs();
    // On NTFS a real sparse file may write its zeros, so the file layer serves this one.
    fs.serve(w.chatPath(1), GIB, (position, length) => {
      const out = Buffer.alloc(length);
      for (let i = 0; i < length;) {
        const at = position + i;
        if (at < pad) {
          const n = Math.min(length - i, pad - at);
          real.copy(out, i, at, at + n);
          i += n;
        } else if (at < pad + grow) {
          const n = Math.min(length - i, pad + grow - at);
          out.fill(0x61, i, i + n);
          i += n;
        } else {
          const n = length - i;
          real.copy(out, i, at - grow, at - grow + n);
          i += n;
        }
      }
      return out;
    });
    // Offsets for the grown file, written with M4's own record format.
    const text = real.toString('latin1');
    const starts = [1, 2, 3].map((n) => text.indexOf(`<!-- puddle:m ${n} `));
    const records = [
      { number: 1, offset: starts[0]!, length: starts[1]! - starts[0]!, uuid: uuidFor(1) },
      { number: 2, offset: starts[1]!, length: starts[2]! + grow - starts[1]!, uuid: uuidFor(2) },
      { number: 3, offset: starts[2]! + grow, length: GIB - (starts[2]! + grow), uuid: uuidFor(3) },
    ];
    writeFileSync(offsetsPath(w), offsetsHeader(GIB, 3) + records.map(offsetsRecord).join(''));
    const page = await readPage(readDeps(w.paths, fs), UUID, { from: 3 });
    expect(page.first).toBe(3);
    expect(page.messages[0]!.parts).toMatchObject([{ type: 'prose', text: 'the deep message' }]);
    expect(fs.total(w.chatPath(1))).toBeLessThan(64 * 1024);
  });
});

describe('cut blocks and ranges', () => {
  it('cuts a 5 MiB tool result at 64 KiB and serves all of it in ranges, byte for byte', async () => {
    let big = '';
    for (let i = 0; big.length < (5 * 1024 * 1024) / 2; i++)
      big += `line ${i} €\u{1F600} résultat\n`;
    big = big.trimEnd();
    const w = await importChat([
      human(1, [textBlock('run it')]),
      assistant(2, [toolResultBlock(big, { name: 'shell' })]),
      human(3, [textBlock('thanks')]),
    ]);
    const deps = readDeps(w.paths, countingFs());
    // A message whose raw bytes pass the page cap never joins a page holding another.
    expect((await readPage(deps, UUID, {})).messages.map((m) => m.number)).toEqual([1]);
    const page = await readPage(deps, UUID, { from: 2 });
    expect(page.first).toBe(2);
    const part = page.messages[0]!.parts[0]!;
    expect(part).toMatchObject({ type: 'tool-result', name: 'shell' });
    expect(part.length).toBe(Buffer.byteLength(big));
    expect(part.shown).toBeLessThanOrEqual(HISTORY_ARCHIVE_LIMITS.blockPreviewBytes);
    expect(part.shown).toBeGreaterThan(HISTORY_ARCHIVE_LIMITS.blockPreviewBytes - 4);
    expect(Buffer.byteLength(part.text)).toBe(part.shown);
    expect(big.startsWith(part.text)).toBe(true);
    // The rest, in ranges of the cap, from where the page stopped. Joined before decoding.
    const pieces = [Buffer.from(part.text)];
    for (let at = part.offset + part.shown; at < part.offset + part.length;) {
      const length = Math.min(HISTORY_ARCHIVE_LIMITS.rangeBytes, part.offset + part.length - at);
      pieces.push((await readBlock(deps, UUID, at, length)).bytes);
      at += length;
    }
    expect(Buffer.concat(pieces).equals(Buffer.from(big))).toBe(true);
    const refused = async (offset: number, length: number) => {
      const error = await readBlock(deps, UUID, offset, length).catch((e: unknown) => e);
      expect(error, `${offset} ${length}`).toBeInstanceOf(HistoryError);
      expect((error as HistoryError).code).toBe('history_range_invalid');
    };
    await refused(0, 100); // the front matter
    await refused(part.offset - 5, 100); // across the opener line
    await refused(part.offset + part.length - 50, 100); // across the closer line
    await refused(fileBytes(w.chatPath(1)).length - 10, 100); // past the file
    await refused(part.offset, HISTORY_ARCHIVE_LIMITS.rangeBytes + 1);
    // A message's prose is one part too, and a range inside it is served.
    const prose = (await readPage(deps, UUID, {})).messages[0]!.parts[0]!;
    expect((await readBlock(deps, UUID, prose.offset, prose.length)).bytes.toString()).toBe(
      'run it',
    );
  }, 60_000);

  it('checks a range by reading only up to its end, not to the end of its part', async () => {
    // One part of many lines and one part of a single 5 MiB line.
    const lines = Array.from({ length: 120_000 }, (_, i) => `row ${i} of the result`).join('\n');
    const single = 'x'.repeat(5 * 1024 * 1024);
    const w = await importChat([
      human(1, [textBlock('start')]),
      assistant(2, [toolResultBlock(lines, { name: 'rows' })]),
      assistant(3, [toolResultBlock(single, { name: 'line' })]),
    ]);
    const plain = readDeps(w.paths, countingFs());
    const rows = (await readPage(plain, UUID, { from: 2 })).messages[0]!.parts[0]!;
    const line = (await readPage(plain, UUID, { from: 3 })).messages[0]!.parts[0]!;
    expect(rows.length).toBeGreaterThan(2 * 1024 * 1024);
    for (const part of [rows, line]) {
      const length = HISTORY_ARCHIVE_LIMITS.rangeBytes;
      const offset = part.offset + 256 * 1024;
      const fs = countingFs();
      const { bytes } = await readBlock(readDeps(w.paths, fs), UUID, offset, length);
      expect(bytes.equals(fileBytes(w.chatPath(1)).subarray(offset, offset + length))).toBe(true);
      // The probe reads from the message's marker to the range's end and one chunk more, then
      // the range itself. Never the rest of a part of several MiB.
      const reach = offset + length - (part.offset - 200);
      expect(fs.total(w.chatPath(1))).toBeLessThan(reach + 2 * 64 * 1024 + length);
    }
  }, 60_000);

  it('sends a message over the page cap alone, its parts cut to what is left and none dropped', async () => {
    const blocks = Array.from({ length: 8 }, (_, i) =>
      toolResultBlock(`${i}`.repeat(100 * 1024), { name: `t${i}` }),
    );
    const w = await importChat([
      human(1, [textBlock('small')]),
      assistant(2, blocks),
      human(3, [textBlock('after')]),
    ]);
    const deps = readDeps(w.paths, countingFs());
    const first = await readPage(deps, UUID, {});
    // The large message does not join a page holding another.
    expect(first.messages.map((m) => m.number)).toEqual([1]);
    const alone = await readPage(deps, UUID, { from: 2 });
    expect(alone.messages.map((m) => m.number)).toEqual([2]);
    const message = alone.messages[0]!;
    expect(message.first_part).toBe(0);
    let shown = 0;
    for (const part of message.parts) {
      expect(part.length).toBe(100 * 1024);
      shown += part.shown;
    }
    expect(shown).toBeLessThanOrEqual(HISTORY_ARCHIVE_LIMITS.pageBytes);
    // The listing stops at the part that spent the page, and says where the next one starts.
    expect(message.parts.length).toBeLessThan(8);
    const rest = message.rest!;
    expect(rest.part).toBe(message.parts.length);
    const names = message.parts.map((p) => p.name);
    let next = rest;
    while (next) {
      const more = await readPage(deps, UUID, { from: 2, part: next.part });
      expect(more.messages.map((m) => m.number)).toEqual([2]);
      const continued = more.messages[0]!;
      expect(continued.first_part).toBe(next.part);
      // The rest starts at the opener line of the first part it names.
      expect(continued.parts[0]!.offset).toBeGreaterThan(next.offset);
      expect(continued.parts[0]!.offset - next.offset).toBeLessThan(40);
      names.push(...continued.parts.map((p) => p.name));
      next = continued.rest!;
    }
    expect(names).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']);
    // A part index past the message's parts lists nothing.
    const past = await readPage(deps, UUID, { from: 2, part: 99 });
    expect(past.messages[0]).toMatchObject({ first_part: 99, parts: [], rest: null });
  });

  it('lists a message of more than 1,000 parts across pages, and serves ranges past the cap', async () => {
    const blocks: JsonValue[] = [textBlock('many tools')];
    const names: string[] = [];
    for (let i = 0; i < 700; i++) {
      blocks.push(toolUseBlock(`tool${i}`, { i }, `use-${i}`));
      blocks.push(toolResultBlock(`out ${i}`, { toolUseId: `use-${i}` }));
      names.push(`tool${i}`, `tool${i}`);
    }
    const w = await importChat([assistant(1, blocks), human(2, [textBlock('done')])]);
    const deps = readDeps(w.paths, countingFs());
    const first = await readPage(deps, UUID, {});
    const message = first.messages[0]!;
    expect(message.parts).toHaveLength(HISTORY_ARCHIVE_LIMITS.parts);
    expect(message.rest!.part).toBe(HISTORY_ARCHIVE_LIMITS.parts);
    const more = await readPage(deps, UUID, { from: 1, part: message.rest!.part });
    const tail = more.messages[0]!;
    expect(tail.rest).toBeNull();
    const all = [...message.parts, ...tail.parts];
    expect(all).toHaveLength(1401);
    expect(all.slice(1).map((p) => p.name)).toEqual(names);
    expect(all.at(-1)!.text).toBe('out 699');
    // A range inside a part past the listing cap is served like any other.
    const last = all.at(-1)!;
    expect((await readBlock(deps, UUID, last.offset, last.length)).bytes.toString()).toBe(
      'out 699',
    );
  });
});

describe('structure', () => {
  it('keeps a whole archive file pasted into a message as one message, and marker lines as prose', async () => {
    const inner = await importChat([
      human(1, [textBlock('inner')]),
      assistant(2, [thinkingBlock('t')]),
    ]);
    const pasted = readFileSync(inner.chatPath(1), 'utf8').trimEnd();
    inner.dispose();
    world = undefined;
    const w = await importChat([
      human(1, [textBlock(pasted)]),
      assistant(2, [toolResultBlock(pasted, { name: 'cat' })]),
      human(3, [textBlock('<!-- puddle:m 99 human -->')]),
    ]);
    const page = await readPage(readDeps(w.paths, countingFs()), UUID, {});
    expect(page.total).toBe(3);
    expect(page.messages[0]!.parts).toEqual([
      expect.objectContaining({ type: 'prose', text: pasted }),
    ]);
    expect(page.messages[1]!.parts).toEqual([
      expect.objectContaining({ type: 'tool-result', text: pasted }),
    ]);
    expect(page.messages[2]!.parts[0]!.text).toBe('<!-- puddle:m 99 human -->');
  });

  it('reads cut prose back as the owner wrote it, whatever line a page or range cuts', async () => {
    const lines = [
      'plain start',
      '<!-- puddle:m 5 human -->',
      '\\<!-- puddle:m 2 -->',
      '\\\\\\```tool-result x',
      '````thinking',
      '```thinking',
      'a \\<!-- puddle: inside a line',
      'end',
    ];
    const text = lines.join('\n');
    const w = await importChat([human(1, [textBlock(text)]), assistant(2, [textBlock('ok')])]);
    const deps = readDeps(w.paths, countingFs());
    const part = (await readPage(deps, UUID, {})).messages[0]!.parts[0]!;
    expect(part).toMatchObject({ type: 'prose', text });
    const span = { type: 'prose' as const, name: null, offset: part.offset, length: part.length };
    // Every cut: the page's text up to it, then the rest in ranges of 3 bytes, joined.
    for (let cut = 0; cut < part.length; cut++) {
      const shown = await withArchiveText(w.paths, { kind: 'chat', uuid: UUID }, {}, (file) =>
        partText(file, span, cut),
      );
      expect(shown.shown).toBe(cut);
      const pieces = [Buffer.from(shown.text)];
      for (let at = part.offset + cut; at < part.offset + part.length; at += 3) {
        const length = Math.min(3, part.offset + part.length - at);
        const block = await readBlock(deps, UUID, at, length);
        expect(block.type).toBe('prose');
        pieces.push(block.bytes);
      }
      expect(Buffer.concat(pieces).toString(), `cut ${cut}`).toBe(text);
    }
  }, 60_000);

  it('reads the header: title, dates, counts, account, links and recovered artifacts', async () => {
    const w = await importChat(
      [
        human(1, [textBlock('see https://claude.ai/chat/abc and a | pipe')]),
        assistant(2, [
          textBlock('<antArtifact identifier="p" title="Plan | one">artifact body</antArtifact>'),
        ]),
      ],
      'A | titled chat',
    );
    const page = await readPage(readDeps(w.paths, countingFs()), UUID, {});
    expect(page.chat).toMatchObject({
      uuid: UUID,
      title: 'A | titled chat',
      title_cut: false,
      messages: 2,
      account: 'Account three',
      archive_format: ARCHIVE_FORMAT_VERSION,
      entries_cut: false,
    });
    expect(page.chat.created).toMatch(/^2026-03-03T10:00:00Z$/);
    expect(page.chat.entries).toEqual([
      expect.objectContaining({
        number: 1,
        kind: 'other',
        url: 'https://claude.ai/chat/abc',
        message: 1,
      }),
      expect.objectContaining({
        number: 2,
        kind: 'app artifact',
        title: 'Plan | one',
        url: null,
        message: 2,
        recovered: true,
      }),
    ]);
  });
});

describe('stale offsets', () => {
  async function staleCase(spoil: (w: ArchiveWorld) => void) {
    const built = Array.from({ length: 30 }, (_, i) => mixedMessage(i + 1));
    const w = await importChat(built.map((b) => b.message));
    spoil(w);
    const rebuilds: string[] = [];
    const page = await readPage(readDeps(w.paths, countingFs(), rebuilds), UUID, { from: 10 });
    expect(rebuilds).toEqual([UUID]);
    expect(page.first).toBe(10);
    for (const message of page.messages)
      expect(partsOf(message)).toEqual(built[message.number - 1]!.parts);
    // The rebuilt file serves the next read without another rebuild.
    await readPage(readDeps(w.paths, countingFs(), rebuilds), UUID, { from: 20 });
    expect(rebuilds).toEqual([UUID]);
  }

  it('rebuilds a missing offsets file', () => staleCase((w) => rmSync(offsetsPath(w))));

  it('rebuilds one that records another size', () =>
    staleCase((w) => {
      const text = readFileSync(offsetsPath(w), 'latin1');
      const size = Number(text.slice(17, 33));
      writeFileSync(
        offsetsPath(w),
        text.replace(text.slice(17, 33), String(size + 1).padStart(16, '0')),
      );
    }));

  it('rebuilds one whose offsets point at the wrong bytes', () =>
    staleCase((w) => {
      const text = readFileSync(offsetsPath(w), 'latin1');
      // Swap the records of messages 10 and 11: the size still fits, the markers do not.
      const at = (n: number) => 44 + (n - 1) * 71;
      const ten = text.slice(at(10), at(11));
      const eleven = text.slice(at(11), at(12));
      writeFileSync(offsetsPath(w), text.slice(0, at(10)) + eleven + ten + text.slice(at(12)));
    }));
});
