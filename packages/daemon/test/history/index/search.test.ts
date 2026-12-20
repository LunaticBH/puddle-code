/**
 * History search in the worker (memory and history M9a), through the real
 * worker and a real index built from synthetic transcripts and a synthetic
 * Claude app export: the expression the index's own tokenizer builds, the
 * probe's bounds, the read-back of every hit and its snippet.
 */
import { readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_SEARCH_LIMITS, HISTORY_SEARCH_ROLES, HISTORY_SEARCH_SCOPES } from '@puddle/shared';
import { decodeCursor, verifyCursor } from '../../../src/sessions/transcript/cursor.js';
import {
  INDEX_SEARCH_WIRE,
  indexArchiveSourcesContract,
} from '../../../src/history/worker/tasks/index-contracts.js';
import { SEARCH_LOCATES, SEARCH_READS } from '../../../src/history/index/search/read-back.js';
import { cutSnippet, parseMarks } from '../../../src/history/index/search/snippet.js';
import { INDEX_DEFER_TRIES } from '../../../src/history/index/slice.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';
import { archiveWorld, chat, NOW } from '../../helpers/history-archive.js';
import { indexWorld, type IndexWorld } from '../../helpers/history-index.js';
import {
  testIndexExecContract,
  testIndexFillContract,
  testIndexSearchContract,
} from '../../helpers/history-index-tasks.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';
import {
  artifactToolUse,
  assistant,
  human,
  textBlock as exportText,
  uuidFor,
} from '../../helpers/claude-export.js';

const harness = historyWorkerHarness();
const worlds: Array<{ dispose(): void | Promise<void> }> = [];
afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.dispose();
});

const refFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(profilesDir?: string): IndexWorld {
  const made = indexWorld(harness.pool(), profilesDir ? { profilesDir } : {});
  worlds.push(made);
  return made;
}

type Content = string | Array<Record<string, unknown>>;

/** One transcript for each entry, one user message each, all indexed. Conversation n has catalogue id n. */
async function corpus(entries: Content[], w = world()): Promise<IndexWorld> {
  const sources = [];
  for (const [at, content] of entries.entries()) {
    const n = at + 1;
    const builder = new ClaudeTranscriptBuilder(refFor(n));
    builder.user(content);
    await w.write(refFor(n), builder);
    sources.push({
      id: n,
      ref: refFor(n),
      title: `title ${n}`,
      updated: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
    });
  }
  await w.sources(sources);
  await w.catchUpAll(entries.length + 8);
  return w;
}

function search(w: IndexWorld, q: string, extra: Record<string, unknown> = {}) {
  return w.run(testIndexSearchContract, {
    profilesDir: w.profilesDir,
    profile: w.profile,
    q,
    scope: 'all',
    conversations: null,
    limit: 20,
    hits: 3,
    ...extra,
  });
}

/** The catalogue ids of the conversations found, as numbers, sorted. */
const found = (reply: Awaited<ReturnType<typeof search>>) =>
  reply.conversations.map((conversation) => Number(conversation.source.key)).sort((a, b) => a - b);

const marked = (hit: { snippet: string; marks: Array<[number, number]> }) =>
  hit.marks.map(([start, length]) => hit.snippet.slice(start, start + length));

describe('the wire constants the worker writes out', () => {
  it('equal the protocol package', () => {
    expect(INDEX_SEARCH_WIRE.roles).toEqual(HISTORY_SEARCH_ROLES);
    expect(INDEX_SEARCH_WIRE.scopes).toEqual(HISTORY_SEARCH_SCOPES);
    for (const [key, value] of Object.entries(INDEX_SEARCH_WIRE.limits))
      expect(HISTORY_SEARCH_LIMITS[key as keyof typeof HISTORY_SEARCH_LIMITS], key).toBe(value);
  });
});

describe('the expression', () => {
  it('reads every character typed as text, never as query syntax', async () => {
    const w = await corpus([
      'hello world', // 1
      'hello and goodbye', // 2
      'hello or not here', // 3
      'near hello there', // 4
      'a b', // 5
      'a bee', // 6
      'unrelated text', // 7
    ]);
    const cases: Array<[string, number[]]> = [
      ['hello "', [1, 2, 3, 4]],
      ['hello *', [1, 2, 3, 4]],
      ['hello -', [1, 2, 3, 4]],
      ['^hello', [1, 2, 3, 4]],
      ['hello:', [1, 2, 3, 4]],
      ['(hello)', [1, 2, 3, 4]],
      ['"hello', [1, 2, 3, 4]],
      ['hello ---', [1, 2, 3, 4]],
      ['hello \u{1F600}', [1, 2, 3, 4]],
      ['hello AND', [2]],
      ['OR hello', [3]],
      ['NOT hello', [3]],
      ['NEAR(hello', [4]],
      // The last word `a-b` ends in a one-character token: matched whole, never as a prefix.
      ['a-b', [5]],
      ['x'.repeat(200), []],
    ];
    for (const [q, expected] of cases) {
      const reply = await search(w, q);
      expect(found(reply), q).toEqual(expected);
    }
    await expect(search(w, '---')).rejects.toMatchObject({ code: 'history_query_empty' });
    await expect(search(w, '\u{1F600}\u{1F600}')).rejects.toMatchObject({
      code: 'history_query_empty',
    });
  });

  it('matches a short last word as a prefix and a long one as the start of words, with no vocabulary read', async () => {
    const w = await corpus(['pineapple tart', 'pine cone', 'spine', 'pinwheel', 'p q']);
    expect(found(await search(w, 'pi'))).toEqual([1, 2, 4]);
    expect(found(await search(w, 'pin'))).toEqual([1, 2, 4]);
    // Four characters or more: the whole word first, then the words it starts.
    // `pinwheel` is a candidate of the wide probe (`pin`) that the read-back
    // leaves out without marking its source: it never matched `pine`.
    const long = await search(w, 'pine');
    expect(found(long)).toEqual([1, 2]);
    expect(long.conversations[0]!.source.key).toBe('2');
    expect(marked(long.conversations[1]!.hits[0]!)).toEqual(['pineapple']);
    expect(long).toMatchObject({ cut: false, partial: false, reset: false });
    expect(long.statements.map((s) => s.name)).not.toContain('expand');
    // A word of the one character `p` is matched whole.
    expect(found(await search(w, 'q p'))).toEqual([5]);
    // It starts no word the index holds: no match, with true coverage.
    const none = await search(w, 'qqqq');
    expect(none.conversations).toEqual([]);
    expect(none).toMatchObject({ cut: false, partial: false, reset: false });
    expect(none.counts).toEqual({ waiting: 0, parked: 0, known: 5 });
    // Nothing was reset: every source is still found.
    expect(found(await search(w, 'pinwheel'))).toEqual([4]);
  });

  it('folds case and diacritics as the tokenizer does, in the match and the marks', async () => {
    const w = await corpus(['Un Café CRÈME ici', '我们今天讨论中文分词 end']);
    const reply = await search(w, 'cafe creme');
    expect(found(reply)).toEqual([1]);
    expect(marked(reply.conversations[0]!.hits[0]!)).toEqual(['Café', 'CRÈME']);
    // A run of Chinese text is one token to unicode61: a word inside it does
    // not match, the run as a whole (or its start, as a prefix) does.
    expect(found(await search(w, '中文'))).toEqual([]);
    const run = await search(w, '我们今天讨论中文分词');
    expect(found(run)).toEqual([2]);
    expect(marked(run.conversations[0]!.hits[0]!)).toEqual(['我们今天讨论中文分词']);
    expect(found(await search(w, '我们'))).toEqual([2]);
  });
});

describe('snippets', () => {
  const check = (hit: { snippet: string; marks: Array<[number, number]> }) => {
    expect(hit.snippet.length).toBeLessThanOrEqual(HISTORY_SEARCH_LIMITS.snippetChars);
    // eslint-disable-next-line no-control-regex
    expect(hit.snippet).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    for (let i = 0; i < hit.snippet.length; i++) {
      const code = hit.snippet.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = hit.snippet.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff, `pair at ${i}`).toBe(true);
        i += 1;
      } else {
        expect(code >= 0xdc00 && code <= 0xdfff, `lone low at ${i}`).toBe(false);
      }
    }
    for (const [start, length] of hit.marks) {
      expect(start).toBeGreaterThanOrEqual(0);
      expect(length).toBeGreaterThan(0);
      expect(start + length).toBeLessThanOrEqual(hit.snippet.length);
    }
  };

  it('stays within 300 characters, whole surrogate pairs and its own marks', async () => {
    const chinese = '中'.repeat(5_000);
    const token = 'k'.repeat(5_000);
    const astral = '\u{1D400}'.repeat(2_500);
    const w = await corpus([
      `start ${chinese} end`,
      `start ${token} end`,
      `start ${astral} end`,
      `${'filler '.repeat(200)}needle ${'more '.repeat(200)}`,
    ]);
    for (const [q, n] of [
      ['中中中中', 1],
      ['kkkk', 2],
      ['\u{1D400}\u{1D400}\u{1D400}\u{1D400}', 3],
      ['needle', 4],
    ] as const) {
      const reply = await search(w, q);
      expect(found(reply), q).toEqual([n]);
      const hit = reply.conversations[0]!.hits[0]!;
      check(hit);
      expect(hit.marks.length, q).toBeGreaterThan(0);
    }
    const needle = (await search(w, 'needle')).conversations[0]!.hits[0]!;
    expect(marked(needle)).toEqual(['needle']);
  });

  it('gives true marks for text holding marker characters and a NUL, and loses nothing after it', async () => {
    const w = await corpus(['alpha\u0001beta\u0002gamma\u0000delta tail']);
    for (const q of ['beta', 'gamma', 'tail']) {
      const reply = await search(w, q);
      expect(found(reply), q).toEqual([1]);
      const hit = reply.conversations[0]!.hits[0]!;
      check(hit);
      expect(marked(hit), q).toEqual([q]);
      expect(hit.snippet).toContain('tail');
    }
  });

  it('cuts around the first mark and clips the marks', () => {
    const text = `${'a '.repeat(400)}\u{1D400}hit${' b'.repeat(400)}`;
    const at = text.indexOf('\u{1D400}hit');
    const cut = cutSnippet({ text, marks: [[at, 5]] });
    expect(cut.text.length).toBeLessThanOrEqual(300);
    expect(cut.text.slice(cut.marks[0]![0], cut.marks[0]![0] + cut.marks[0]![1])).toBe(
      '\u{1D400}hit',
    );
    expect(parseMarks('x\u0001y\u0002z')).toEqual({ text: 'xyz', marks: [[1, 1]] });
  });

  it('gives two hits with two snippets for a line of three rows, two matching', async () => {
    const w = await corpus([
      [
        textBlock('orchard apple one'),
        textBlock('<command-name>/orchard</command-name>'),
        textBlock('orchard apple two'),
      ],
    ]);
    const reply = await search(w, 'apple');
    expect(found(reply)).toEqual([1]);
    const hits = reply.conversations[0]!.hits;
    expect(hits.map((hit) => hit.snippet).sort()).toEqual([
      'orchard apple one',
      'orchard apple two',
    ]);
    // The command row was never a candidate for this word.
    expect(hits.every((hit) => hit.role === 'user')).toBe(true);
  });

  it('never shows thinking, a tool call or a tool result', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    builder.user('question about lanterns');
    builder.assistant([
      { type: 'thinking', thinking: 'secretthought lanterns', signature: 'x' },
      { type: 'tool_use', id: 'tool-1', name: 'Read', input: { path: 'secrettool lanterns' } },
      textBlock('answer about lanterns'),
    ]);
    builder.toolResult(
      { type: 'tool_result', tool_use_id: 'tool-1', content: 'secretresult lanterns' },
      builder.lastUuid,
    );
    await w.write(refFor(1), builder);
    await w.sources([{ id: 1, ref: refFor(1), title: null, updated: null }]);
    await w.catchUpAll();
    for (const q of ['secretthought', 'secrettool', 'secretresult'])
      expect((await search(w, q)).conversations, q).toEqual([]);
    const reply = await search(w, 'lanterns');
    const snippets = reply.conversations.flatMap((c) => c.hits.map((hit) => hit.snippet));
    expect(snippets.sort()).toEqual(['answer about lanterns', 'question about lanterns']);
  });
});

describe('the read-back', () => {
  it('drops a hit whose transcript was rewritten, resets the source, and finds the truth after the pass', async () => {
    const w = await corpus(['kiwi alpha']);
    const path = w.transcriptPath(refFor(1));
    // Same length, another word: the bytes moved under the index.
    writeFileSync(path, readFileSync(path, 'utf8').replace('kiwi alpha', 'pear alpha'));
    const first = await search(w, 'kiwi');
    expect(first.conversations).toEqual([]);
    expect(first.reset).toBe(true);
    expect((await w.query(null)).sources[0]).toMatchObject({ state: 'reset', dirty: 1 });
    await w.catchUpAll();
    const again = await search(w, 'kiwi');
    expect(again.conversations).toEqual([]);
    expect(again.reset).toBe(false);
    expect(found(await search(w, 'pear'))).toEqual([1]);
    expect((await w.query(null)).sources[0]).toMatchObject({ state: 'live', dirty: 0 });
  });

  it('drops the hits of a missing transcript, marks nothing and locates it once', async () => {
    const w = await corpus([
      [
        textBlock('melon one'),
        textBlock('<command-name>/x</command-name>'),
        textBlock('melon two'),
      ],
    ]);
    rmSync(w.transcriptPath(refFor(1)));
    const reply = await search(w, 'melon');
    expect(reply.conversations).toEqual([]);
    expect(reply.partial).toBe(false);
    expect(reply.reset).toBe(false);
    expect(reply.statements.filter((s) => s.name === 'locate')).toHaveLength(1);
    expect((await w.query(null)).sources[0]).toMatchObject({ state: 'live', dirty: 0 });
  });

  it('marks a source gone when its transcript is a link', async (context) => {
    const w = await corpus(['plum alpha']);
    const path = w.transcriptPath(refFor(1));
    const elsewhere = join(w.top, 'elsewhere.jsonl');
    renameSync(path, elsewhere);
    try {
      symlinkSync(elsewhere, path, 'file');
    } catch (error) {
      // Windows without the symlink privilege cannot make this case: the
      // guard's link refusal is the same code catch-up's tests prove there.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip();
      throw error;
    }
    const reply = await search(w, 'plum');
    expect(reply.conversations).toEqual([]);
    expect((await w.query(null)).sources[0]).toMatchObject({ state: 'gone', dirty: 1 });
  });

  it('drops a hit on a passing fault, sets partial and marks nothing', async () => {
    const w = await corpus(['grape alpha', 'grape beta']);
    for (const code of ['EMFILE', 'EACCES', 'EBUSY']) {
      const reply = await search(w, 'grape', { failOpens: code });
      expect(reply.conversations, code).toEqual([]);
      expect(reply.partial, code).toBe(true);
      expect(reply.reset, code).toBe(false);
    }
    const thrown = await search(w, 'grape', {
      faults: [{ call: 'locate', suffix: '', code: 'EMFILE' }],
    });
    expect(thrown.conversations).toEqual([]);
    expect(thrown.partial).toBe(true);
    const sources = (await w.query(null)).sources;
    expect(sources.every((s) => s.state === 'live' && s.dirty === 0)).toBe(true);
    expect(found(await search(w, 'grape'))).toEqual([1, 2]);
  });

  it('stops at the read bound with partial set', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    for (let i = 0; i < SEARCH_READS + 10; i++) builder.user(`berry line ${i}`);
    await w.write(refFor(1), builder);
    await w.sources([{ id: 1, ref: refFor(1), title: null, updated: null }]);
    await w.catchUpAll();
    const reply = await search(w, 'berry', { failOpens: 'EMFILE' });
    expect(reply.partial).toBe(true);
    expect(reply.opened).toBe(SEARCH_READS);
  });

  it('keeps the hits already checked when a bound runs out inside their conversation (M9a review)', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    // The shortest line ranks first. The others are rewritten below, each read
    // back to no match, until the read bound runs out inside this conversation.
    builder.user('berry');
    for (let i = 0; i < SEARCH_READS + 10; i++) builder.user(`berry line ${i}`);
    await w.write(refFor(1), builder);
    await w.sources([{ id: 1, ref: refFor(1), title: null, updated: null }]);
    await w.catchUpAll();
    const path = w.transcriptPath(refFor(1));
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll('berry line', 'xxxxx line'));
    const reply = await search(w, 'berry');
    expect(reply.partial).toBe(true);
    expect(found(reply)).toEqual([1]);
    expect(reply.conversations[0]!.hits.map((hit) => hit.snippet)).toEqual(['berry']);
  });

  it('spends no more than a few reads on a conversation whose rows only start the last word (M9a review)', async () => {
    const w = world();
    // The newer conversation: lines that start `pin` but never `pine`.
    const wheels = new ClaudeTranscriptBuilder(refFor(1));
    for (let i = 0; i < 200; i++) wheels.user(`pinwheel ${i}`);
    await w.write(refFor(1), wheels);
    // The older one holds the true hit, in a long line that ranks after them.
    const fruit = new ClaudeTranscriptBuilder(refFor(2));
    fruit.user(`pineapple ${'filler '.repeat(40)}`);
    await w.write(refFor(2), fruit);
    await w.sources([
      { id: 1, ref: refFor(1), title: null, updated: '2026-02-01T00:00:00.000Z' },
      { id: 2, ref: refFor(2), title: null, updated: '2026-01-01T00:00:00.000Z' },
    ]);
    await w.catchUpAll();
    const reply = await search(w, 'pine');
    expect(found(reply)).toEqual([2]);
    expect(marked(reply.conversations[0]!.hits[0]!)).toEqual(['pineapple']);
    // Rows of `pin…` were left unread: not every match was looked at.
    expect(reply.cut).toBe(true);
    expect(reply.partial).toBe(false);
    expect(reply.reset).toBe(false);
    expect(reply.opened).toBeLessThan(20);
  });

  it('stops at the locate bound with partial set', async () => {
    const texts = Array.from({ length: SEARCH_LOCATES + 5 }, (_, i) => `cherry ${i}`);
    const w = await corpus(texts);
    for (let n = 1; n <= texts.length; n++) rmSync(w.transcriptPath(refFor(n)));
    const reply = await search(w, 'cherry');
    expect(reply.conversations).toEqual([]);
    expect(reply.partial).toBe(true);
    expect(reply.statements.filter((s) => s.name === 'locate')).toHaveLength(SEARCH_LOCATES);
  });

  it('stops at the byte bound with partial set', async () => {
    const big = (n: number) => `damson ${n} ${'x'.repeat(6 * 1024 * 1024)}`;
    const w = await corpus([big(1), big(2), big(3)]);
    const reply = await search(w, 'damson');
    expect(reply.conversations).toHaveLength(2);
    expect(reply.partial).toBe(true);
  });

  it("mints a cursor the transcript's own checks accept", async () => {
    const w = await corpus(['fig one', 'fig two']);
    const reply = await search(w, 'fig');
    expect(found(reply)).toEqual([1, 2]);
    for (const conversation of reply.conversations) {
      const target = conversation.hits[0]!.target;
      expect(target.kind).toBe('chat');
      if (target.kind !== 'chat') continue;
      const ref = conversation.source.ref!;
      const state = decodeCursor(target.cursor, { ref, agent: null });
      expect(state).toMatchObject({ inside: null, scan: null, wanted: null });
      await expect(verifyCursor(w.transcriptPath(ref), state)).resolves.toBeGreaterThan(0);
    }
  });

  it('gives no hit from a gone or reset source', async () => {
    const w = await corpus(['lime one', 'lime two', 'lime three']);
    await w.run(testIndexExecContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      sql: `UPDATE sources SET state = CASE key WHEN '1' THEN 'gone' WHEN '2' THEN 'reset' ELSE state END`,
    });
    expect(found(await search(w, 'lime'))).toEqual([3]);
  });
});

describe('the record and exclude an agent search needs (M12b)', () => {
  const RECORD = (n: number) => `2000abcd-0000-4000-8000-${String(n).padStart(12, '0')}`;

  /** Conversation n holds one user line `kiwi <n>` with record uuid `uuids[n - 1]`. */
  async function recorded(uuids: Array<string | undefined>): Promise<IndexWorld> {
    const w = world();
    const sources = [];
    for (const [at, uuid] of uuids.entries()) {
      const n = at + 1;
      const builder = new ClaudeTranscriptBuilder(refFor(n));
      builder.user(`kiwi ${n}`, uuid === undefined ? {} : { uuid });
      await w.write(refFor(n), builder);
      sources.push({
        id: n,
        ref: refFor(n),
        title: `title ${n}`,
        updated: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
      });
    }
    await w.sources(sources);
    await w.catchUpAll(uuids.length + 8);
    return w;
  }

  const records = (reply: Awaited<ReturnType<typeof search>>) =>
    Object.fromEntries(
      reply.conversations.map((conversation) => {
        const target = conversation.hits[0]!.target;
        return [conversation.source.key, target.kind === 'chat' ? target.record : 'archive'];
      }),
    );

  it("carries a chat hit's lower-case record uuid, and null for a null, upper-case or malformed one", async () => {
    const w = await recorded([RECORD(1), RECORD(2).toUpperCase(), undefined, RECORD(4)]);
    // A row whose record uuid the index never got.
    await w.run(testIndexExecContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      sql: `UPDATE messages SET record_uuid = NULL WHERE source = (SELECT id FROM sources WHERE key = '4')`,
    });
    const reply = await search(w, 'kiwi');
    expect(found(reply)).toEqual([1, 2, 3, 4]);
    // Conversation 3 has the builder's own `uuid-…` record, which is no uuid.
    expect(records(reply)).toEqual({ '1': RECORD(1), '2': null, '3': null, '4': null });
  });

  it('leaves the excluded conversation out and keeps the others, and changes nothing without exclude', async () => {
    const w = await recorded([RECORD(1), RECORD(2), RECORD(3)]);
    const before = await search(w, 'kiwi');
    expect(found(before)).toEqual([1, 2, 3]);
    expect(found(await search(w, 'kiwi', { exclude: ['2'] }))).toEqual([1, 3]);
    expect(found(await search(w, 'kiwi', { exclude: [] }))).toEqual([1, 2, 3]);
    const again = await search(w, 'kiwi');
    expect(again.conversations).toEqual(before.conversations);
  });

  it('leaves the excluded conversation out of the counts too (F1)', async () => {
    const w = await recorded([RECORD(1), RECORD(2), RECORD(3)]);
    const set = (sql: string) =>
      w.run(testIndexExecContract, { profilesDir: w.profilesDir, profile: w.profile, sql });
    await set(`UPDATE sources SET dirty = 1 WHERE kind = 'chat' AND key = '2'`);
    expect((await search(w, 'kiwi')).counts).toEqual({ waiting: 1, parked: 0, known: 3 });
    expect((await search(w, 'kiwi', { exclude: ['2'] })).counts).toEqual({
      waiting: 0,
      parked: 0,
      known: 2,
    });
    await set(
      `UPDATE sources SET dirty = 0, tries = ${String(INDEX_DEFER_TRIES)} WHERE kind = 'chat' AND key = '2'`,
    );
    expect((await search(w, 'kiwi')).counts).toEqual({ waiting: 0, parked: 1, known: 3 });
    expect((await search(w, 'kiwi', { exclude: ['2'] })).counts).toEqual({
      waiting: 0,
      parked: 0,
      known: 2,
    });
  });

  it('changes no count for an excluded id with no source', async () => {
    const w = await recorded([RECORD(1), RECORD(2), RECORD(3)]);
    const plain = (await search(w, 'kiwi')).counts;
    expect((await search(w, 'kiwi', { exclude: ['9'] })).counts).toEqual(plain);
  });

  it('refuses more than one excluded conversation and one that is not a catalogue id', async () => {
    const w = await recorded([RECORD(1)]);
    for (const exclude of [['1', '2'], ['0'], ['x']])
      await expect(search(w, 'kiwi', { exclude })).rejects.toBeTruthy();
  });
});

describe('archive chats', () => {
  async function archived() {
    const a = archiveWorld();
    worlds.push(a);
    const w = world(a.profilesDir);
    return { a, w };
  }

  it('carries the message number, accepts a row with no uuid by number, and honours the scope', async () => {
    const { a, w } = await archived();
    await a.importExport({
      conversations: [chat(1, { messages: 4, text: (i) => `walnut message ${i}` })],
    });
    await w.run(indexArchiveSourcesContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      now: NOW,
      after: null,
    });
    await w.catchUpAll();
    // And a chat transcript with the same word.
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    builder.user('walnut transcript');
    await w.write(refFor(1), builder);
    await w.sources([{ id: 1, ref: refFor(1), title: null, updated: null }]);
    await w.catchUpAll();

    const all = await search(w, 'walnut');
    const archive = all.conversations.find((c) => c.source.kind === 'archive')!;
    expect(archive.source.key).toBe(uuidFor(1));
    expect(archive.hits.map((hit) => hit.target)).toEqual(
      expect.arrayContaining([{ kind: 'archive', message: expect.any(Number) }]),
    );
    expect(
      (await search(w, 'walnut', { scope: 'archive' })).conversations.map((c) => c.source.kind),
    ).toEqual(['archive']);
    expect(
      (await search(w, 'walnut', { scope: 'chats' })).conversations.map((c) => c.source.kind),
    ).toEqual(['chat']);
    // A project narrows to its conversations and leaves archive chats out.
    expect(
      (await search(w, 'walnut', { conversations: ['1'] })).conversations.map((c) => c.source.key),
    ).toEqual(['1']);
    expect((await search(w, 'walnut', { conversations: ['2'] })).conversations).toEqual([]);

    // A row with no uuid is accepted by its number alone.
    await w.run(testIndexExecContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      sql: `UPDATE messages SET record_uuid = NULL WHERE source IN (SELECT id FROM sources WHERE kind = 'archive')`,
    });
    const byNumber = await search(w, '"walnut message 2"', { scope: 'archive' });
    expect(byNumber.conversations[0]!.hits.map((hit) => hit.target)).toEqual([
      { kind: 'archive', message: 3 },
    ]);
    // Another uuid than the file's is a change: reset.
    await w.run(testIndexExecContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      sql: `UPDATE messages SET record_uuid = '${uuidFor(999)}' WHERE source IN (SELECT id FROM sources WHERE kind = 'archive')`,
    });
    const changed = await search(w, 'walnut', { scope: 'archive' });
    expect(changed.conversations).toEqual([]);
    expect(changed.reset).toBe(true);
  });

  it('gives a hit for each matching artifact title, under different messages (M9a review)', async () => {
    const { a, w } = await archived();
    await a.importExport({
      conversations: [
        chat(1, {
          extra: {
            chat_messages: [
              human(1000, [exportText('first question')]),
              assistant(1001, [
                artifactToolUse('create', { id: 'a1', title: 'almond report', content: 'x' }),
              ]),
              human(1002, [exportText('second question')]),
              assistant(1003, [
                artifactToolUse('create', { id: 'a2', title: 'almond summary', content: 'y' }),
              ]),
            ],
          },
        }),
      ],
    });
    await w.run(indexArchiveSourcesContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      now: NOW,
      after: null,
    });
    await w.catchUpAll();
    const reply = await search(w, 'almond', { scope: 'archive' });
    expect(reply.conversations).toHaveLength(1);
    const hits = reply.conversations[0]!.hits;
    expect(hits.map((hit) => hit.role)).toEqual(['artifact', 'artifact']);
    expect(hits.map((hit) => hit.snippet).sort()).toEqual(['almond report', 'almond summary']);
    expect(new Set(hits.map((hit) => JSON.stringify(hit.target))).size).toBe(2);
    expect(reply).toMatchObject({ partial: false, reset: false });
  });

  it('resets an archive chat whose digest changed', async () => {
    const { a, w } = await archived();
    await a.importExport({ conversations: [chat(1, { text: (i) => `hazel ${i}` })] });
    await w.run(indexArchiveSourcesContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      now: NOW,
      after: null,
    });
    await w.catchUpAll();
    expect((await search(w, 'hazel')).conversations).toHaveLength(1);
    await w.run(testIndexExecContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      sql: `UPDATE sources SET indexed_digest = 'other' WHERE kind = 'archive'`,
    });
    const reply = await search(w, 'hazel');
    expect(reply.conversations).toEqual([]);
    expect(reply.reset).toBe(true);
  });
});

describe('the probe', () => {
  it('ranks a small match with bm25 and never calls it on a large one', async () => {
    const w = await corpus(['quince one', 'quince two']);
    const small = await search(w, 'quince');
    expect(small.statements.map((s) => s.name)).toContain('rank');
    expect(small.cut).toBe(false);

    await w.run(testIndexFillContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      rows: 100_000,
      sources: 200,
      common: 'quince',
    });
    const started = performance.now();
    const large = await search(w, 'quince');
    const took = performance.now() - started;
    expect(large.cut).toBe(true);
    expect(large.statements.map((s) => s.name)).not.toContain('rank');
    expect(took).toBeLessThan(2_000);
    // The probe stopped on its candidate bound, not after the statement.
    const probe = large.statements.find((s) => s.name === 'probe')!;
    expect(probe.ms).toBeLessThan(1_000);
  });

  it('never asks FTS5 for an AND of words that are each common (M9a review)', async () => {
    const w = await corpus(['quince one']);
    await w.run(testIndexFillContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      rows: 30_000,
      sources: 50,
      common: 'quince',
      alternate: 'medlar',
    });
    // Each word is in 15,000 rows and they never share one: FTS5's AND would
    // walk both lists with no row to yield, out of reach of the clock.
    const apart = await search(w, 'quince medlar');
    expect(apart.conversations).toEqual([]);
    const steps = apart.statements.map((s) => s.name);
    expect(steps).toContain('count');
    expect(steps).toContain('window');
    expect(steps).not.toContain('rank');
    // With a rare word, FTS5's AND is bounded by it: one statement, no windows.
    const rare = await search(w, 'quince one');
    expect(found(rare)).toEqual([1]);
    expect(rare.statements.map((s) => s.name)).not.toContain('window');
  });

  it('throws history_slow past its budget', async () => {
    const w = await corpus(['olive one']);
    await expect(search(w, 'olive', { stepMs: 1_000 })).rejects.toMatchObject({
      code: 'history_slow',
    });
  });

  it('gives history_slow while the calling thread stays free (M9a review)', async (context) => {
    const w = await corpus(['olive one']);
    // The worker's thread is held 400 ms, as one long statement would hold
    // it, then the stepped clock passes the budget.
    const { result, verdict } = await gateLoopDelay(() =>
      search(w, 'olive', { stepMs: 1_000, spinMs: 400 }).then(
        () => null,
        (error: unknown) => error,
      ),
    );
    expect(result).toMatchObject({ code: 'history_slow' });
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  });
});
