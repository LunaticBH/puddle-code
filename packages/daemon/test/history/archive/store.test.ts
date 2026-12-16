/**
 * The archive store's outcomes (memory and history M4, roadmap D10): new,
 * unchanged, re-rendered, replaced and superseded, adoption and missing files,
 * the manifest, `INDEX.md` and the report. Every import runs in-process
 * through the product's `runImport`, on synthetic exports in a temporary
 * profiles folder. Failures and limits are in `store-faults.test.ts`, names in
 * `store-names.test.ts`.
 */
import { readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ARCHIVE_FORMAT_VERSION } from '../../../src/history/archive/format.js';
import { readManifest } from '../../../src/history/archive/manifest.js';
import { readChatOffsets } from '../../../src/history/archive/offsets.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import { importReportSchema } from '../../../src/history/archive/report.js';
import {
  artifactToolUse,
  assistant,
  human,
  textBlock,
  uuidFor,
} from '../../helpers/claude-export.js';
import {
  ACCOUNT,
  archiveWorld,
  chat,
  DAY,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';

let world: ArchiveWorld;
afterEach(() => world?.dispose());

const manifestOf = async (w: ArchiveWorld) => {
  const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, 'manifest.jsonl'));
  if (read.state !== 'ok') throw new Error(`manifest ${read.state}`);
  return read.entries;
};

describe('the first import', () => {
  it('writes chat files, offsets files, the manifest, INDEX.md and a report', async () => {
    world = archiveWorld();
    const { summary, progress } = await world.importExport(
      { conversations: [chat(1), chat(2, { messages: 5 })] },
      { id: 'a000000000000001' },
    );
    expect(summary.status).toBe('completed');
    expect(summary.counts).toEqual({
      new: 2,
      unchanged: 0,
      rerendered: 0,
      replaced: 0,
      superseded: 0,
      skipped: 0,
    });
    expect(summary.chats).toBe(2);
    expect(world.list(world.paths.conversations)).toEqual(
      [
        `${uuidFor(1)}.md`,
        `${uuidFor(1)}.offsets`,
        `${uuidFor(2)}.md`,
        `${uuidFor(2)}.offsets`,
      ].sort(),
    );
    expect(world.list(world.paths.claudeApp)).toEqual([
      'INDEX.md',
      'artifacts',
      'conversations',
      'manifest.jsonl',
      'reports',
    ]);
    const entries = await manifestOf(world);
    expect([...entries.keys()].sort()).toEqual([uuidFor(1), uuidFor(2)]);
    const second = entries.get(uuidFor(2))!;
    expect(second).toMatchObject({
      messages: 5,
      account: ACCOUNT,
      file: `conversations/${uuidFor(2)}.md`,
      archive_format: ARCHIVE_FORMAT_VERSION,
      continued: [],
    });
    // The offsets file locates each message in the chat file.
    const text = readFileSync(world.chatPath(2));
    const offsets = await readChatOffsets(
      nodeArchiveFs,
      world.paths.conversations,
      uuidFor(2),
      text.length,
      { from: 1, to: 5 },
    );
    expect(offsets.state).toBe('ok');
    if (offsets.state === 'ok') {
      expect(offsets.total).toBe(5);
      expect(offsets.messages).toHaveLength(5);
      for (const [i, m] of offsets.messages.entries()) {
        expect(text.subarray(m.offset, m.offset + m.length).toString('utf8')).toContain(
          `chat 2 message ${i}`,
        );
      }
    }
    const index = world.read(join(world.paths.claudeApp, 'INDEX.md'));
    expect(index).toContain(`conversations/${uuidFor(1)}.md`);
    const report = importReportSchema.parse(world.report('a000000000000001'));
    expect(report).toMatchObject({ status: 'completed', error: null, index_written: true });
    expect(report.manifest).toMatchObject({ chats: 2, written: true, rebuilt: null });
    expect(progress.at(0)?.phase).toBe('reading');
    expect(progress.at(-1)).toMatchObject({ phase: 'finishing', done: 2, total: 2 });
  });
});

describe('a second import of the same export', () => {
  it('changes no mtime and reports every chat unchanged', async () => {
    world = archiveWorld();
    const contents = { conversations: [chat(1), chat(2), chat(3, { messages: 7 })] };
    await world.importExport(contents);
    const before = world.mtimes();
    const { summary } = await world.importExport(contents, { id: 'b000000000000002' });
    expect(summary.counts).toMatchObject({ unchanged: 3, new: 0, rerendered: 0, superseded: 0 });
    const after = world.mtimes();
    // Only the new report appeared. Every other file kept its mtime.
    after.delete('reports/b000000000000002.json');
    expect(after).toEqual(before);
  });
});

describe('re-rendering in place', () => {
  it('re-renders an older format, a title change and an account change', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    // An older archive format on chat 1.
    const one = world.read(world.chatPath(1));
    const current = `puddle_archive: ${ARCHIVE_FORMAT_VERSION}`;
    writeFileSync(world.chatPath(1), one.replace(current, 'puddle_archive: 1'));
    const { summary } = await world.importExport({
      conversations: [chat(1), chat(2, { title: 'TITLE-MARKER renamed' }), chat(3)],
    });
    expect(summary.counts).toMatchObject({ rerendered: 2, unchanged: 1, superseded: 0 });
    expect(world.read(world.chatPath(1))).toContain(current);
    expect(world.read(world.chatPath(2))).toContain('TITLE-MARKER renamed');
    const other = { id: 9, label: 'Account nine' };
    const third = await world.importExport(
      { conversations: [chat(1), chat(2, { title: 'TITLE-MARKER renamed' }), chat(3)] },
      { account: other },
    );
    // The latest import's account wins.
    expect(third.summary.counts).toMatchObject({ rerendered: 3 });
    expect(world.read(world.chatPath(3))).toContain('account: "Account nine"');
    expect((await manifestOf(world)).get(uuidFor(3))!.account).toEqual(other);
    expect(world.list(world.paths.conversations).some((n) => n.includes('superseded'))).toBe(false);
  });
});

describe('a chat that only grew', () => {
  it('replaces the file', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 3 })] });
    const { summary } = await world.importExport({ conversations: [chat(1, { messages: 6 })] });
    expect(summary.counts).toMatchObject({ replaced: 1, superseded: 0 });
    expect(world.read(world.chatPath(1))).toContain('chat 1 message 5');
    expect(world.list(world.paths.conversations)).toEqual([
      `${uuidFor(1)}.md`,
      `${uuidFor(1)}.offsets`,
    ]);
    expect((await manifestOf(world)).get(uuidFor(1))!.messages).toBe(6);
  });
});

describe('a chat whose old message changed', () => {
  it('keeps the old file as superseded-<date>-1, then -2', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const first = world.read(world.chatPath(1));
    const edited = (tag: string) => chat(1, { text: (i) => `TEXT-MARKER ${tag} ${i}` });
    const { summary } = await world.importExport({ conversations: [edited('edit one')] });
    expect(summary.counts).toMatchObject({ superseded: 1 });
    const kept1 = join(world.paths.conversations, `${uuidFor(1)}.superseded-${DAY}-1.md`);
    expect(world.read(kept1)).toBe(first);
    const second = world.read(world.chatPath(1));
    expect(second).toContain('edit one');
    await world.importExport({ conversations: [edited('edit two')] });
    const kept2 = join(world.paths.conversations, `${uuidFor(1)}.superseded-${DAY}-2.md`);
    expect(world.read(kept1)).toBe(first);
    expect(world.read(kept2)).toBe(second);
    expect(world.read(world.chatPath(1))).toContain('edit two');
  });

  it('keeps an older artifact folder beside when superseded', async () => {
    world = archiveWorld();
    const withArtifact = (body: string) => ({
      uuid: uuidFor(1),
      name: 'TITLE-MARKER',
      created_at: '2026-03-03T10:00:00.000Z',
      updated_at: '2026-03-03T10:01:00.000Z',
      chat_messages: [
        human(1000, [textBlock('TEXT-MARKER ask')]),
        assistant(1001, [
          artifactToolUse('create', {
            id: 'a1',
            title: 'notes',
            type: 'text/plain',
            content: body,
          }),
        ]),
      ],
    });
    await world.importExport({ conversations: [withArtifact('TEXT-MARKER one')] });
    expect(world.list(join(world.paths.artifacts, uuidFor(1)))).toEqual([
      '.puddle-source',
      '1-notes.txt',
    ]);
    await world.importExport({ conversations: [withArtifact('TEXT-MARKER two')] });
    expect(world.list(world.paths.artifacts)).toEqual(
      [uuidFor(1), `${uuidFor(1)}.superseded-${DAY}-1`].sort(),
    );
    expect(world.read(join(world.paths.artifacts, uuidFor(1), '1-notes.txt'))).toContain('two');
    expect(
      world.read(join(world.paths.artifacts, `${uuidFor(1)}.superseded-${DAY}-1`, '1-notes.txt')),
    ).toContain('one');
  });
});

describe('chats the export no longer holds', () => {
  it('stay in the archive and the manifest', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const { summary } = await world.importExport(
      { conversations: [chat(2)] },
      { id: 'c000000000000003' },
    );
    expect(summary.chats).toBe(2);
    expect(world.read(world.chatPath(1))).toContain('chat 1 message 0');
    expect([...(await manifestOf(world)).keys()].sort()).toEqual([uuidFor(1), uuidFor(2)]);
    expect(world.report('c000000000000003')['kept_from_earlier']).toBe(1);
  });
});

describe('the manifest and the files disagree', () => {
  it('adopts a chat file with no entry, and writes again a file whose entry remains', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    // Crash between the rename and the manifest write: chat 3's file exists, no entry.
    const lonely = archiveWorld();
    try {
      await lonely.importExport({ conversations: [chat(3)] });
      writeFileSync(
        join(world.paths.conversations, `${uuidFor(3)}.md`),
        readFileSync(lonely.chatPath(3)),
      );
    } finally {
      lonely.dispose();
    }
    unlinkSync(world.chatPath(2));
    const { summary } = await world.importExport(
      { conversations: [chat(1), chat(2), chat(3)] },
      { id: 'd000000000000004' },
    );
    expect(summary.counts).toMatchObject({ unchanged: 2, new: 1 });
    const report = world.report('d000000000000004');
    expect(report['adopted']).toBe(1);
    expect(report['missing_files']).toBe(1);
    expect(world.read(world.chatPath(2))).toContain('chat 2 message 0');
    expect([...(await manifestOf(world)).keys()].sort()).toEqual([
      uuidFor(1),
      uuidFor(2),
      uuidFor(3),
    ]);
  });

  it('loses no manifest data when the index folder is deleted', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const before = readFileSync(join(world.paths.claudeApp, 'manifest.jsonl'), 'utf8');
    rmSync(world.paths.index, { recursive: true, force: true });
    const { summary } = await world.importExport({ conversations: [chat(1), chat(2)] });
    expect(summary.counts.unchanged).toBe(2);
    expect(readFileSync(join(world.paths.claudeApp, 'manifest.jsonl'), 'utf8')).toBe(before);
  });
});

describe('INDEX.md', () => {
  it('survives a title holding a pipe, a newline, backticks and a heading mark', async () => {
    world = archiveWorld();
    const title = '# TITLE-MARKER | a\nb `code` ```fence``` [link](x)';
    await world.importExport({ conversations: [chat(1, { title }), chat(2)] });
    const index = world.read(join(world.paths.claudeApp, 'INDEX.md'));
    const rows = index.split('\n').filter((line) => line.includes(uuidFor(1)));
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    // Exactly the table's five column bars: none from the title.
    expect(row.replace(/\\\|/g, '').split('|')).toHaveLength(6);
    expect(row).not.toMatch(/(^|[^\\])`/);
    expect(index.split('\n').some((line) => line.startsWith('# TITLE-MARKER'))).toBe(false);
  });
});

describe('no title or text leaves the store', () => {
  it('keeps markers out of the report, the summary and progress', async () => {
    world = archiveWorld();
    const { summary, progress } = await world.importExport(
      { conversations: [chat(1), chat(2, { messages: 4 })] },
      { id: 'e000000000000005' },
    );
    const report = readFileSync(join(world.paths.reports, 'e000000000000005.json'), 'utf8');
    for (const text of [report, JSON.stringify(summary), JSON.stringify(progress)]) {
      expect(text).not.toContain('MARKER');
    }
  });
});
