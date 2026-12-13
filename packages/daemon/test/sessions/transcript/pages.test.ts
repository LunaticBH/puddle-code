import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, mkdtemp, open, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { transcriptEntrySchema, transcriptTailSchema, type TranscriptEntry } from '@puddle/shared';
import { claudeChatTranscript } from '../../../src/agents/claude-code/transcript/hooks.js';
import {
  CURSOR_LIMITS,
  TranscriptPageError,
  decodeCursor,
} from '../../../src/sessions/transcript/cursor.js';
import type { LineFiles } from '../../../src/sessions/transcript/lines.js';
import {
  PAGE_LIMITS,
  buildTranscriptPage,
  type TranscriptPage,
  type TranscriptPageRequest,
} from '../../../src/sessions/transcript/pages.js';
import {
  ClaudeTranscriptBuilder,
  imageBlock,
  textBlock,
  toolResultBlock,
  toolUseBlock,
} from '../../helpers/claude-transcript.js';

const MiB = 1024 * 1024;
const REF = '00000000-0000-4000-8000-000000000001';
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'puddle-pages-'));
  file = join(dir, `${REF}.jsonl`);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const page = (request: Partial<TranscriptPageRequest> = {}) =>
  buildTranscriptPage(claudeChatTranscript, { path: file, ref: REF, ...request });

/** A real file opener that counts every byte it is asked to read. */
function countingFiles() {
  let total = 0;
  const files: LineFiles = {
    open: async (path) => {
      const handle = await open(path, 'r');
      return {
        stat: () => handle.stat(),
        close: () => handle.close(),
        read: async (buffer, offset, length, position) => {
          total += length;
          return handle.read(buffer, offset, length, position);
        },
      };
    },
  };
  return { files, total: () => total };
}

/** A plain conversation of `turns` question and answer pairs. */
function conversation(turns: number, t = new ClaudeTranscriptBuilder()) {
  for (let index = 0; index < turns; index += 1) {
    t.user(`question ${index}`);
    t.assistant([textBlock(`answer ${index}`)]);
  }
  return t;
}

const texts = (entries: TranscriptEntry[]) =>
  entries.map((entry) =>
    entry.kind === 'message' && entry.parts[0]?.type === 'text' ? entry.parts[0].text : entry.kind,
  );

const branchOf = (result: TranscriptPage, uuid: string) =>
  result.entries.find((entry) => entry.uuid === uuid)?.branch;

async function expectStale(promise: Promise<unknown>) {
  await expect(promise).rejects.toBeInstanceOf(TranscriptPageError);
  await expect(promise).rejects.toMatchObject({ code: 'cursor_stale' });
}

describe('backward pages', () => {
  it('covers every entry exactly once from the newest page back to the start', async () => {
    const t = conversation(60);
    t.housekeeping('custom-title', { customTitle: 'synthetic title' });
    await t.write(file);
    const seen: string[] = [];
    let result = await page({ limit: 7 });
    expect(result.older).not.toBeNull();
    expect(result.entries).toHaveLength(7);
    for (const entry of result.entries) transcriptEntrySchema.parse(entry);
    seen.unshift(...result.entries.map((entry) => entry.id));
    let pages = 1;
    while (result.older) {
      result = await page({ limit: 7, before: result.older });
      seen.unshift(...result.entries.map((entry) => entry.id));
      pages += 1;
    }
    expect(pages).toBeGreaterThan(10);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(
      t.records.filter((record) => record.uuid).map((record) => record.uuid as string),
    );
  });

  it('keeps entries oldest first with each cursor at its own line', async () => {
    const t = conversation(3);
    await t.write(file);
    const result = await page();
    expect(texts(result.entries)).toEqual([
      'question 0',
      'answer 0',
      'question 1',
      'answer 1',
      'question 2',
      'answer 2',
    ]);
    const offsets = result.entries.map(
      (entry) => decodeCursor(entry.cursor, { ref: REF, agent: null }).offset,
    );
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    expect(new Set(offsets).size).toBe(6);
    expect(result.older).toBeNull();
    expect(result.agent_session_ref).toBe(REF);
  });

  it('counts hidden records by label', async () => {
    const t = conversation(1);
    t.housekeeping('custom-title', { customTitle: 'synthetic' });
    t.housekeeping('file-history-snapshot', {});
    t.user('<system-reminder>synthetic</system-reminder>');
    t.user('meta synthetic', { extra: { isMeta: true } });
    await t.write(file);
    const result = await page();
    expect(result.hidden).toBe(4);
    expect(result.hidden_types).toEqual({
      'custom-title': 1,
      'file-history-snapshot': 1,
      'system-reminder': 1,
      meta: 1,
    });
  });

  // K17: the per-turn bookkeeping is counted once at the top, never as rows,
  // and a record Puddle does not know still shows wherever it sits.
  it('counts per-turn bookkeeping as hidden and keeps unknown records between it', async () => {
    const t = new ClaudeTranscriptBuilder();
    const bookkeeping = () => {
      t.housekeeping('permission-mode', { permissionMode: 'auto' });
      t.system('turn_duration', { durationMs: 1200 });
    };
    t.user('question 0');
    t.assistant([textBlock('answer 0')]);
    bookkeeping();
    t.housekeeping('poll-result', { votes: 1 });
    bookkeeping();
    t.housekeeping('poll-result', { votes: 2 });
    t.user('question 1');
    t.assistant([textBlock('answer 1')]);
    bookkeeping();
    await t.write(file);
    const result = await page();
    expect(texts(result.entries)).toEqual([
      'question 0',
      'answer 0',
      'unknown',
      'unknown',
      'question 1',
      'answer 1',
    ]);
    expect(result.entries.filter((entry) => entry.kind === 'unknown')).toEqual([
      expect.objectContaining({ type: 'poll-result' }),
      expect.objectContaining({ type: 'poll-result' }),
    ]);
    expect(result.hidden).toBe(6);
    expect(result.hidden_types).toEqual({ 'permission-mode': 3, 'system:turn_duration': 3 });
    // The reply is the newest entry, so the chat reads the turn as answered.
    expect(result.tail?.last_kind).toBe('assistant_text');
    // An older page and the forward page after it count the same records once.
    const newest = await page({ limit: 2 });
    const older = await page({ before: newest.older!, limit: 4 });
    expect(newest.hidden + older.hidden).toBe(6);
  });

  it('leaves an unfinished last line out until it is complete', async () => {
    const t = conversation(1);
    await t.write(file);
    const next = new ClaudeTranscriptBuilder();
    const partial = JSON.stringify(next.user('still being written'));
    await appendFile(file, partial.slice(0, 20));
    const first = await page();
    expect(texts(first.entries)).toEqual(['question 0', 'answer 0']);
    const empty = await page({ after: first.newer! });
    expect(empty.entries).toEqual([]);
    await appendFile(file, `${partial.slice(20)}\n`);
    const later = await page({ after: first.newer! });
    expect(texts(later.entries)).toEqual(['still being written']);
  });

  it('reports a line over 8 MiB as oversized and reads past it both ways', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('before the big one');
    t.assistant([textBlock('x'.repeat(9 * MiB))]);
    t.user('after the big one');
    await t.write(file);
    const newest = await page({ limit: 1 });
    expect(texts(newest.entries)).toEqual(['after the big one']);
    // Backwards: a scan that runs out inside the big line resumes where it stopped.
    const older: TranscriptEntry[] = [];
    let empty = 0;
    let oldest = newest;
    for (let step = 0; step < 8 && oldest.older; step += 1) {
      oldest = await page({ limit: 1, before: oldest.older });
      if (!oldest.entries.length) empty += 1;
      older.unshift(...oldest.entries);
    }
    expect(oldest.older).toBeNull();
    expect(empty).toBeGreaterThan(0);
    expect(older.map((entry) => entry.kind)).toEqual(['message', 'oversized']);
    expect(texts(older)[0]).toBe('before the big one');
    const big = older[1] as Extract<TranscriptEntry, { kind: 'oversized' }>;
    expect(big.bytes).toBe(Buffer.byteLength(JSON.stringify(t.records[1])));

    // Forwards from the start crosses the big line through a mid-line cursor.
    const start = await page({ limit: 1, before: older[1]!.cursor });
    expect(texts(start.entries)).toEqual(['before the big one']);
    const all: TranscriptEntry[] = [...start.entries];
    let cursor = start.newer!;
    let inside = false;
    for (let step = 0; step < 6; step += 1) {
      const next = await page({ after: cursor });
      all.push(...next.entries);
      if (decodeCursor(next.newer!, { ref: REF, agent: null }).inside !== null) inside = true;
      if (next.tail) break;
      cursor = next.newer!;
    }
    expect(inside).toBe(true);
    expect(all.map((entry) => entry.kind)).toEqual(['message', 'oversized', 'message']);
  });
});

describe('forward pages and cursors', () => {
  it('returns only appended lines after the newer cursor', async () => {
    const t = conversation(2);
    await t.write(file);
    const first = await page();
    const more = new ClaudeTranscriptBuilder(t.sessionId);
    conversation(1, more);
    await appendFile(file, more.jsonl().replaceAll('uuid-0000', 'uuid-1000'));
    const next = await page({ after: first.newer! });
    expect(texts(next.entries)).toEqual(['question 0', 'answer 0']);
    expect(next.entries.map((entry) => entry.uuid)).toEqual(['uuid-100001', 'uuid-100002']);
    const none = await page({ after: next.newer! });
    expect(none.entries).toEqual([]);
  });

  it('refuses a cursor after the file is truncated', async () => {
    await conversation(4).write(file);
    const first = await page();
    await truncate(file, 40);
    await expectStale(page({ after: first.newer! }));
    await expectStale(page({ before: first.older ?? first.newer! }));
  });

  it('refuses a cursor after the bytes before it are rewritten', async () => {
    await conversation(4).write(file);
    const first = await page();
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('answer 3', 'answer X'));
    await expectStale(page({ after: first.newer! }));
  });

  it('takes a cursor when only bytes outside its window changed', async () => {
    await conversation(4).write(file);
    const first = await page();
    const { readFile } = await import('node:fs/promises');
    const bytes = Buffer.from(await readFile(file, 'utf8'));
    const offset = decodeCursor(first.newer!, { ref: REF, agent: null }).offset;
    expect(offset).toBeGreaterThan(300);
    bytes[offset - 300] = bytes[offset - 300] === 0x41 ? 0x42 : 0x41;
    await writeFile(file, bytes);
    await expect(page({ after: first.newer! })).resolves.toMatchObject({ entries: [] });
  });

  it('refuses a cursor made for another conversation or a malformed one', async () => {
    await conversation(1).write(file);
    const first = await page();
    const other = buildTranscriptPage(claudeChatTranscript, {
      path: file,
      ref: '00000000-0000-4000-8000-000000000002',
      after: first.newer!,
    });
    await expect(other).rejects.toMatchObject({ code: 'cursor_invalid' });
    await expect(page({ after: 'not!base64' })).rejects.toMatchObject({ code: 'cursor_invalid' });
    await expect(
      page({ after: Buffer.from('{"v":2}').toString('base64url') }),
    ).rejects.toMatchObject({ code: 'cursor_invalid' });
    await expect(page({ before: first.newer!, after: first.newer! })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('survives the prefix rename that replaces the file with a longer copy', async () => {
    const t = conversation(3);
    await t.write(file);
    const first = await page();
    // The shared store's merge replaces the file with a copy that extends it byte for byte.
    const longer = join(dir, 'longer.jsonl');
    t.user('appended in the other copy');
    await t.write(longer);
    await rename(longer, file);
    const next = await page({ after: first.newer! });
    expect(texts(next.entries)).toEqual(['appended in the other copy']);
    // Another path to the same bytes (another account's link) takes the same cursor.
    const copy = join(dir, 'copy.jsonl');
    await t.write(copy);
    const viaCopy = await buildTranscriptPage(claudeChatTranscript, {
      path: copy,
      ref: REF,
      after: first.newer!,
    });
    expect(texts(viaCopy.entries)).toEqual(['appended in the other copy']);
  });

  it('never mints cursors for bytes other than the ones its entries came from', async () => {
    await conversation(3).write(file);
    const { readFile } = await import('node:fs/promises');
    const { writeFileSync } = await import('node:fs');
    const original = await readFile(file, 'utf8');
    const size = Buffer.byteLength(original);
    let rewritten = false;
    // The file is rewritten in place, same length, right after the page read its lines.
    const files: LineFiles = {
      open: async (path) => {
        const handle = await open(path, 'r');
        return {
          stat: () => handle.stat(),
          close: () => handle.close(),
          read: async (buffer, offset, length, position) => {
            const result = await handle.read(buffer, offset, length, position);
            if (!rewritten && position === 0 && length === size) {
              rewritten = true;
              writeFileSync(path, original.replace('answer 1', 'answer X'));
            }
            return result;
          },
        };
      },
    };
    const result = await page({ files });
    expect(rewritten).toBe(true);
    // Either the page agrees with the bytes its cursors hash, or it refuses.
    expect(texts(result.entries)).toContain('answer X');
    const next = await page({ after: result.entries.at(-1)!.cursor });
    expect(texts(next.entries)).toEqual(['answer 2']);
  });

  it('marks a newest page pending while a line too long to scan is still being written', async () => {
    await conversation(2).write(file);
    await appendFile(file, `{"type":"user","message":{"content":"${'z'.repeat(9 * MiB)}`);
    const result = await page();
    expect(result.entries).toEqual([]);
    expect(result.pending).toBe(true);
    expect(result.newer).toBeNull();
    await appendFile(file, '"}}\n');
    // Once written, the line is an ordinary long line: an empty page that resumes the scan.
    const done = await page({ limit: 1 });
    expect(done.pending).toBe(false);
    expect(done.older).not.toBeNull();
    expect(done.newer).not.toBeNull();
  });

  it('keeps every cursor within 1 KiB with 32 known chain records', async () => {
    await conversation(40).write(file);
    const result = await page({ limit: 200 });
    expect(result.newer!.length).toBeLessThanOrEqual(CURSOR_LIMITS.maxChars);
    const decoded = decodeCursor(result.newer!, { ref: REF, agent: null });
    expect(decoded.wanted).toHaveLength(32);
  });
});

describe('active chain', () => {
  it('keeps older history on the chain across a compaction', async () => {
    const t = conversation(2);
    const before = t.lastUuid!;
    t.system(
      'compact_boundary',
      { compactMetadata: { trigger: 'auto' }, logicalParentUuid: before },
      { parent: null },
    );
    t.user('synthetic summary', { extra: { isCompactSummary: true } });
    t.user('after compaction');
    t.assistant([textBlock('still here')]);
    await t.write(file);
    const result = await page();
    expect(result.entries.every((entry) => entry.branch === false)).toBe(true);
    expect(result.chain).toContain('uuid-000001');

    // Older pages carry the chain across the boundary too.
    const newest = await page({ limit: 3 });
    const older = await page({ limit: 50, before: newest.older! });
    expect(older.entries.length).toBeGreaterThan(0);
    expect(older.entries.every((entry) => entry.branch === false)).toBe(true);
  });

  it('marks the abandoned branch after a rewind', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('first');
    const a1 = t.assistant([textBlock('first answer')]);
    const old1 = t.user('original question');
    const old2 = t.assistant([textBlock('original answer')]);
    const new1 = t.user('edited question', { parent: a1.uuid as string });
    const new2 = t.assistant([textBlock('edited answer')]);
    t.housekeeping('last-prompt', { leafUuid: new2.uuid, lastPrompt: 'synthetic' });
    await t.write(file);
    const result = await page();
    expect(result.leaf).toBe(new2.uuid);
    expect(branchOf(result, 'uuid-000001')).toBe(false);
    expect(branchOf(result, a1.uuid as string)).toBe(false);
    expect(branchOf(result, old1.uuid as string)).toBe(true);
    expect(branchOf(result, old2.uuid as string)).toBe(true);
    expect(branchOf(result, new1.uuid as string)).toBe(false);
    expect(branchOf(result, new2.uuid as string)).toBe(false);
  });

  it('keeps every result of interleaved parallel calls on the chain', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('run three things');
    const a1 = t.assistant([toolUseBlock('toolu_1', 'Bash', { command: 'ls' })], {
      messageId: 'msg_p',
    });
    t.attachment({ type: 'date', date: 'synthetic' });
    const a2 = t.assistant([toolUseBlock('toolu_2', 'Read', { file_path: '/a' })], {
      messageId: 'msg_p',
    });
    const a3 = t.assistant([toolUseBlock('toolu_3', 'Grep', { pattern: 'x' })], {
      messageId: 'msg_p',
    });
    t.toolResult(toolResultBlock('toolu_1', 'one'), a1.uuid as string);
    t.toolResult(toolResultBlock('toolu_2', 'two'), a2.uuid as string);
    t.toolResult(toolResultBlock('toolu_3', 'three'), a3.uuid as string);
    t.assistant([textBlock('all done')]);
    await t.write(file);
    const result = await page();
    expect(result.entries.map((entry) => [entry.kind, entry.branch])).toEqual([
      ['message', false],
      ['tool_call', false],
      ['tool_call', false],
      ['tool_call', false],
      ['tool_result', false],
      ['tool_result', false],
      ['tool_result', false],
      ['message', false],
    ]);
    expect(result.tail?.open_tools).toEqual([]);
  });

  it('uses last-prompt.leafUuid only when it names a record in the file', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('first');
    const a1 = t.assistant([textBlock('first answer')]);
    const side = t.user('side question');
    t.user('main question', { parent: a1.uuid as string });
    t.housekeeping('last-prompt', { leafUuid: side.uuid });
    await t.write(file);
    const named = await page();
    expect(named.leaf).toBe(side.uuid);
    expect(branchOf(named, side.uuid as string)).toBe(false);
    expect(branchOf(named, 'uuid-000004')).toBe(true);

    t.housekeeping('last-prompt', { leafUuid: 'uuid-missing' });
    await t.write(file);
    const missing = await page();
    expect(missing.leaf).toBe('uuid-000004');
    expect(branchOf(missing, side.uuid as string)).toBe(true);
  });

  it('gives a page restored from an entry cursor no branch and no rebranch', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('first');
    const a1 = t.assistant([textBlock('first answer')]);
    t.user('original question');
    t.user('edited question', { parent: a1.uuid as string });
    await t.write(file);
    const newest = await page();
    const restored = await page({ after: newest.entries[0]!.cursor });
    expect(restored.entries).toHaveLength(4);
    expect(restored.entries.every((entry) => entry.branch === null)).toBe(true);
    expect(restored.rebranch).toBe(false);
  });

  it('sets rebranch when an appended message takes the rewind shape', async () => {
    const t = conversation(2);
    await t.write(file);
    const first = await page();
    t.user('edited question', { parent: 'uuid-000002' });
    await t.write(file);
    const next = await page({ after: first.newer! });
    expect(next.rebranch).toBe(true);
    expect(next.entries[0]!.branch).toBeNull();
  });

  it('keeps history on the chain past a heavy result whose uuid follows its message', async () => {
    const t = conversation(3);
    const call = t.assistant([toolUseBlock('toolu_shot', 'Screenshot', {})]);
    const heavy = t.toolResult(
      toolResultBlock(
        'toolu_shot',
        Array.from({ length: 20 }, () => imageBlock('A'.repeat(15_000))),
      ),
      call.uuid as string,
    );
    // Claude writes `uuid` and `timestamp` after `message`, so a heavy message comes first.
    for (const key of ['uuid', 'timestamp', 'sessionId']) {
      const value = heavy[key];
      delete heavy[key];
      heavy[key] = value;
    }
    t.assistant([textBlock('looked at them')]);
    conversation(2, t);
    await t.write(file);
    const newest = await page({ limit: 200 });
    expect(newest.entries.map((entry) => entry.branch).every((branch) => branch === false)).toBe(
      true,
    );
    // An older page taken below the heavy record keeps the chain as well.
    const top = await page({ limit: 5 });
    let older = top;
    const branches: (boolean | null)[] = [];
    while (older.older) {
      older = await page({ limit: 5, before: older.older });
      branches.push(...older.entries.map((entry) => entry.branch));
    }
    expect(branches.length).toBeGreaterThan(5);
    expect(branches.every((branch) => branch === false)).toBe(true);
  });

  it('reports history before a chain record over 8 MiB as unknown, never abandoned', async () => {
    const t = conversation(3);
    const call = t.assistant([toolUseBlock('toolu_big', 'Read', { file_path: '/big' })]);
    t.toolResult(toolResultBlock('toolu_big', 'x'.repeat(9 * MiB)), call.uuid as string);
    t.assistant([textBlock('read it')]);
    conversation(2, t);
    await t.write(file);
    for (const limit of [200, 3]) {
      const all: TranscriptEntry[] = [];
      let result = await page({ limit });
      all.unshift(...result.entries);
      for (let step = 0; step < 30 && result.older; step += 1) {
        result = await page({ limit, before: result.older });
        all.unshift(...result.entries);
      }
      expect(result.older).toBeNull();
      expect(all.map((entry) => entry.kind)).toContain('oversized');
      expect(all.length).toBe(13);
      // Records after the big one are on the chain, and nothing before it is called abandoned.
      expect(all.find((entry) => entry.uuid === 'uuid-000010')?.branch).toBe(false);
      expect(all.some((entry) => entry.branch === true)).toBe(false);
    }
  });

  it('never sets rebranch for parallel results appended to a known chain', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('go');
    const a1 = t.assistant([toolUseBlock('toolu_1', 'Bash', { command: 'a' })], {
      messageId: 'msg_q',
    });
    const a2 = t.assistant([toolUseBlock('toolu_2', 'Bash', { command: 'b' })], {
      messageId: 'msg_q',
    });
    await t.write(file);
    const first = await page();
    expect(first.tail?.open_tools.map((tool) => tool.tool_id)).toEqual(['toolu_1', 'toolu_2']);
    t.toolResult(toolResultBlock('toolu_1', 'one'), a1.uuid as string);
    t.toolResult(toolResultBlock('toolu_2', 'two'), a2.uuid as string);
    t.assistant([textBlock('done')]);
    await t.write(file);
    const next = await page({ after: first.newer! });
    expect(next.rebranch).toBe(false);
    expect(next.entries.map((entry) => entry.branch)).toEqual([false, false, false]);
    expect(next.tail?.open_tools).toEqual([]);
  });
});

describe('bounds', () => {
  // The page leaves the service room for its events and conflict copies.
  const pageBytes = PAGE_LIMITS.replyBytes - PAGE_LIMITS.serviceBytes;

  it('leaves room for fifty events and eight conflict copies escaped at worst', () => {
    const label = '\u0001'.repeat(64);
    const event = {
      id: Number.MAX_SAFE_INTEGER,
      at: '\u0001'.repeat(64),
      marker: 'account_switch',
      from: label,
      to: label,
    };
    const extra = {
      events: Array.from({ length: 50 }, () => event),
      conflict_copies: Array.from({ length: 8 }, () => '\ud800'.repeat(71)),
      conflict_copies_truncated: false,
    };
    expect(Buffer.byteLength(JSON.stringify(extra))).toBeLessThanOrEqual(PAGE_LIMITS.serviceBytes);
  });

  it('holds a reply under 256 KiB', async () => {
    const t = new ClaudeTranscriptBuilder();
    for (let index = 0; index < 30; index += 1) t.user(`${index} ${'y'.repeat(60 * 1024)}`);
    await t.write(file);
    const ids: string[] = [];
    let result = await page({ limit: 200 });
    for (;;) {
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(pageBytes);
      ids.unshift(...result.entries.map((entry) => entry.id));
      if (!result.older) break;
      result = await page({ limit: 200, before: result.older });
    }
    expect(ids).toHaveLength(30);
  });

  it('holds a reply under 256 KiB with the longest refs, cursors and chain uuids', async () => {
    const ref = 'r'.repeat(128);
    const agent = 'a'.repeat(64);
    const t = new ClaudeTranscriptBuilder();
    // 128-character uuids fill `chain`, and entries sit just under the entry budget per line.
    for (let index = 0; index < 400; index += 1) {
      const uuid = `${String(index).padStart(6, '0')}${'u'.repeat(122)}`;
      t.user(`${index} ${'y'.repeat(400)}`, { uuid });
    }
    await t.write(file);
    let result = await buildTranscriptPage(claudeChatTranscript, {
      path: file,
      ref,
      agent,
      limit: 200,
    });
    expect(result.entries.length).toBeGreaterThan(100);
    for (let step = 0; step < 3; step += 1) {
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(pageBytes);
      if (!result.older) break;
      result = await buildTranscriptPage(claudeChatTranscript, {
        path: file,
        ref,
        agent,
        limit: 200,
        before: result.older,
      });
    }
  });

  it('holds 200 entries and refuses a larger limit', async () => {
    await conversation(150).write(file);
    const result = await page({ limit: 200 });
    expect(result.entries).toHaveLength(200);
    await expect(page({ limit: 201 })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(page({ limit: 0 })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('reads little of a 64 MiB file for its newest page', async () => {
    const filler = conversation(500).jsonl();
    const stream = createWriteStream(file);
    let written = 0;
    while (written < 64 * MiB) {
      if (!stream.write(filler)) await once(stream, 'drain');
      written += Buffer.byteLength(filler);
    }
    stream.end();
    await once(stream, 'finish');
    const counter = countingFiles();
    const result = await page({ files: counter.files });
    expect(result.entries).toHaveLength(PAGE_LIMITS.defaultLimit);
    expect(counter.total()).toBeLessThan(2 * MiB);
    expect(counter.total()).toBeLessThanOrEqual(
      PAGE_LIMITS.scanBytes + PAGE_LIMITS.readBytes + PAGE_LIMITS.tailScanBytes,
    );
  }, 60_000);
});

describe('tail', () => {
  it('lists an open tool call and the newest kind', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('run it');
    const call = t.assistant([toolUseBlock('toolu_open', 'Bash', { command: 'sleep 60' })]);
    await t.write(file);
    const result = await page();
    const tail = transcriptTailSchema.parse(result.tail);
    expect(tail.open_tools).toEqual([{ tool_id: 'toolu_open', name: 'Bash', at: call.timestamp }]);
    expect(tail.last_kind).toBe('tool_call');
    expect(tail.last_at).toBe(call.timestamp);

    // A forward page reaching the end reports the tail too, and an older page does not.
    t.toolResult(toolResultBlock('toolu_open', 'done'), call.uuid as string);
    await t.write(file);
    const next = await page({ after: result.newer! });
    expect(next.tail?.open_tools).toEqual([]);
    expect(next.tail?.last_kind).toBe('tool_result');
    const limited = await page({ limit: 1 });
    const older = await page({ before: limited.older! });
    expect(older.tail).toBeNull();
  });

  it('reports a usage limit error until a reply follows it', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('hello');
    t.assistant([textBlock('synthetic limit text')], {
      extra: {
        isApiErrorMessage: true,
        error: 'rate_limit',
        quotaLimits: { resetsAt: 1_800_000_000 },
      },
    });
    await t.write(file);
    const limited = await page();
    expect(limited.tail?.last_error).toMatchObject({ error: 'rate_limit' });
    expect(limited.tail?.last_error?.resets_at).not.toBeNull();
    t.user('again');
    t.assistant([textBlock('a real reply')]);
    await t.write(file);
    expect((await page()).tail?.last_error).toBeNull();
  });

  it('names the model of a usage limit in the tail when the agent named it (K19)', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('hello');
    t.assistant([textBlock("You've reached your Fable limit. /model to switch models.")], {
      extra: { isApiErrorMessage: true, error: 'rate_limit' },
    });
    await t.write(file);
    const tail = (await page()).tail;
    expect(tail?.last_error).toMatchObject({ error: 'rate_limit', limit_model: 'Fable' });
    expect(transcriptTailSchema.parse(tail).last_error?.limit_model).toBe('Fable');
    t.user('again');
    t.assistant([textBlock('Usage limit reached')], {
      extra: { isApiErrorMessage: true, error: 'rate_limit' },
    });
    await t.write(file);
    expect((await page()).tail?.last_error).not.toHaveProperty('limit_model');
  });
});

describe('versions', () => {
  it('lists unchecked record versions, at most eight', async () => {
    const t = new ClaudeTranscriptBuilder();
    for (let minor = 300; minor < 312; minor += 1) t.user('x', { version: `2.1.${minor}` });
    await t.write(file);
    const result = await page({ limit: 200 });
    expect(result.checked_version).toBeNull();
    expect(result.newer_versions).toHaveLength(8);
    expect(result.newer_versions[0]).toBe('2.1.311');
  });
});
