/**
 * The streaming header reader of memory and history M15a: every row of the
 * artifact table and every recovered-contents note, past the page header's
 * caps, from chat files the real import wrote.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { recoveredArtifactState } from '../../../src/history/archive/artifact-source.js';
import { ArchiveHeaderStream } from '../../../src/history/archive/header-stream.js';
import { parseChatHeader, type ArchiveTableRow } from '../../../src/history/archive/header.js';
import { isHistoryError } from '../../../src/history/errors.js';
import {
  CONTINUE_NOTES_BYTES,
  CONTINUE_ROW_LINE_BYTES,
} from '../../../src/history/continue/limits.js';
import {
  artifactToolUse,
  assistant,
  conversation,
  human,
  textBlock,
  timeAt,
  uuidFor,
} from '../../helpers/claude-export.js';
import { archiveWorld, type ArchiveWorld } from '../../helpers/history-archive.js';

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

interface Read {
  rows: ArchiveTableRow[];
  notes: Array<[number, string]>;
}

/** Feeds every line before `## Messages`, honouring the stream's line limit. */
function feed(lines: Iterable<Buffer>): Read {
  const out: Read = { rows: [], notes: [] };
  const stream = new ArchiveHeaderStream({
    onRow: (row) => out.rows.push(row),
    onNote: (row, text) => out.notes.push([row, text]),
  });
  for (const line of lines) {
    if (line.toString('utf8') === '## Messages') break;
    const limit = stream.lineLimit();
    stream.line(line.subarray(0, limit), line.length > limit);
  }
  stream.end();
  return out;
}

function* linesOf(bytes: Buffer): Generator<Buffer> {
  let start = 0;
  for (;;) {
    const newline = bytes.indexOf(0x0a, start);
    if (newline === -1) return;
    yield bytes.subarray(start, newline);
    start = newline + 1;
  }
}

const lines = (text: string) => [...linesOf(Buffer.from(text, 'utf8'))];

function code(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (isHistoryError(error)) return error.code;
    throw error;
  }
  return 'no error';
}

async function chatWith(title: string, links: number, artifacts: number): Promise<Buffer> {
  world = archiveWorld();
  const messages = [];
  for (let i = 0; i < links; i++) {
    messages.push(human(i, [textBlock(`see https://claude.ai/artifact/link${i} now`)]));
  }
  for (let i = 0; i < artifacts; i++) {
    messages.push(
      assistant(1000 + i, [
        artifactToolUse('create', {
          id: `a${i}`,
          title: `Art | ${i}`,
          type: 'text/plain',
          content: `body ${i}`,
        }),
      ]),
    );
  }
  messages.push(human(5000, [textBlock('end')]));
  await world.importExport({
    conversations: [
      conversation({
        uuid: uuidFor(1),
        name: title,
        created_at: timeAt(1),
        updated_at: timeAt(2),
        chat_messages: messages,
      }),
    ],
  });
  return readFileSync(world.chatPath(1));
}

describe('ArchiveHeaderStream', () => {
  it('reads the same rows as the page header under 1,000 rows, and every note', async () => {
    const bytes = await chatWith('A title', 5, 4);
    const read = feed(linesOf(bytes));
    const header = parseChatHeader(uuidFor(1), bytes, true)!;
    expect(header.entries_cut).toBe(false);
    expect(read.rows).toHaveLength(9);
    expect(
      read.rows.map(({ copy, ...row }) => ({
        ...row,
        recovered: copy === 'recovered from the chat',
      })),
    ).toEqual(header.entries);
    expect(read.rows.slice(0, 5).every((row) => row.url !== null && row.copy === '')).toBe(true);
    expect(read.rows.slice(5).every((row) => row.url === null)).toBe(true);
    expect(read.rows[5]!.title).toBe('Art | 0');
    expect(read.notes.map(([row]) => row)).toEqual([6, 7, 8, 9]);
    expect(read.notes[0]![1]).toMatch(/^from an artifact tool call in message \d+\.$/);
  });

  it('reads past the page header cap of 1,000 rows', async () => {
    const bytes = await chatWith('Many', 1_100, 0);
    expect(parseChatHeader(uuidFor(1), bytes, true)!.entries_cut).toBe(true);
    const read = feed(linesOf(bytes));
    expect(read.rows.map((row) => row.number)).toEqual(
      Array.from({ length: 1_100 }, (_, i) => i + 1),
    );
  });

  it('skips the whole title without asking for its bytes', async () => {
    const bytes = await chatWith('T'.repeat(5_000), 1, 1);
    const asked: number[] = [];
    const stream = new ArchiveHeaderStream({ onRow: () => {}, onNote: () => {} });
    let fullTitle = false;
    for (const line of linesOf(bytes)) {
      const text = line.toString('utf8');
      if (text === '## Messages') break;
      const limit = stream.lineLimit();
      if (fullTitle && text.startsWith('"')) asked.push(limit);
      if (text === '## Full title') fullTitle = true;
      stream.line(line.subarray(0, limit), line.length > limit);
    }
    stream.end();
    expect(fullTitle).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeLessThan(1_000);
  });

  it('reads an empty table', () => {
    const read = feed(
      lines(
        '---\nx: 1\n---\n\n# T\n\nS.\n\n## Artifacts and claude.ai links\n\nNo artifacts or claude.ai links were found in this chat.\n\n## Messages\n\n',
      ),
    );
    expect(read).toEqual({ rows: [], notes: [] });
  });

  const head =
    '## Artifacts and claude.ai links\n\n| # | Kind | Type | Title | Link | First mentioned | Local copy |\n| --- | --- | --- | --- | --- | --- | --- |\n';
  const link = (n: number) =>
    `| ${n} | app artifact | unknown |  | https://claude.ai/artifact/x${n} | message 1 |  |\n`;
  const recovered = (n: number) =>
    `| ${n} | app artifact | unknown | t |  | message 1 | recovered from the chat |\n`;

  it.each([
    ['a row out of order', head + link(2)],
    ['a row that does not parse', head + '| 1 | app artifact | unknown |\n'],
    ['a row of an unknown kind', head + '| 1 | doc | unknown |  | u | message 1 |  |\n'],
    ['a note naming a link row', head + link(1) + '\nRecovered contents:\n\n- 1: from x.\n'],
    [
      'a note naming a row past the table',
      head + recovered(1) + '\nRecovered contents:\n\n- 2: from x.\n',
    ],
    ['an unexpected line in the table', head + link(1) + 'stray\n'],
    [
      'an unexpected line among the notes',
      head + recovered(1) + '\nRecovered contents:\n\nstray\n',
    ],
    ['a table head with no rows', head],
    ['no artifacts section', '# T\n\nS.\n'],
  ])('refuses %s as changed', (_, text) => {
    expect(code(() => feed(lines(`${text}\n## Messages\n`)))).toBe('history_archive_changed');
  });

  it('refuses a row line over its bound and a note line over its bound', () => {
    const longRow = `| 1 | app artifact | unknown | ${'t'.repeat(CONTINUE_ROW_LINE_BYTES)} |  | message 1 | recovered from the chat |`;
    expect(code(() => feed(lines(`${head}${longRow}\n## Messages\n`)))).toBe(
      'history_archive_changed',
    );
    const longNote = `- 1: ${'n'.repeat(CONTINUE_NOTES_BYTES)}`;
    expect(
      code(() =>
        feed(lines(`${head}${recovered(1)}\nRecovered contents:\n\n${longNote}\n## Messages\n`)),
      ),
    ).toBe('history_archive_changed');
  });
});

describe('recoveredArtifactState', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const other = `sha256:${'b'.repeat(64)}`;
  it.each([
    [{ source_digest: digest, puddle_archive: 2, artifact_files: 1 }, digest, true, 'current'],
    [{ source_digest: digest, puddle_archive: 2, artifact_files: 1 }, digest, false, 'missing'],
    [{ source_digest: digest, puddle_archive: 2, artifact_files: 1 }, other, true, 'held'],
    [{ source_digest: digest, puddle_archive: 2, artifact_files: 1 }, null, false, 'held'],
    [{ source_digest: digest, puddle_archive: 2 }, null, true, 'missing'],
    [{ source_digest: digest, puddle_archive: 1 }, null, true, 'held'],
    [{ source_digest: digest, puddle_archive: 1 }, null, false, 'missing'],
  ] as const)('%j with mark %s, named %s, is %s', (front, mark, named, state) => {
    expect(recoveredArtifactState(front, mark, named)).toBe(state);
  });
});
