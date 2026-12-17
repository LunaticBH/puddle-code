/**
 * The link lookup in the worker (memory and history M9b), through the real
 * worker and a real index built from synthetic transcripts: which line a
 * record uuid names, and when the answer is `absent` (positively not there)
 * or `unavailable` (could not look).
 */
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeCursor, verifyCursor } from '../../../src/sessions/transcript/cursor.js';
import { indexLookupContract } from '../../../src/history/worker/tasks/index-contracts.js';
import { ClaudeTranscriptBuilder, thinkingBlock } from '../../helpers/claude-transcript.js';
import { AGENT, indexWorld, type IndexWorld } from '../../helpers/history-index.js';
import {
  testIndexExecContract,
  testIndexLookupContract,
} from '../../helpers/history-index-tasks.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';

const harness = historyWorkerHarness();
const worlds: IndexWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.dispose();
});

const refFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const recordFor = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(): IndexWorld {
  const made = indexWorld(harness.pool());
  worlds.push(made);
  return made;
}

/** Writes and indexes one transcript per builder; conversation n has catalogue id n. */
async function indexed(w: IndexWorld, builders: ClaudeTranscriptBuilder[]): Promise<void> {
  const sources = [];
  for (const [at, builder] of builders.entries()) {
    await w.write(refFor(at + 1), builder);
    sources.push({ id: at + 1, ref: refFor(at + 1), title: null, updated: null });
  }
  await w.sources(sources);
  await w.catchUpAll(builders.length + 8);
}

function lookup(w: IndexWorld, n: number, record: string, extra: Record<string, unknown> = {}) {
  return w.run(indexLookupContract, {
    profilesDir: w.profilesDir,
    profile: w.profile,
    conversation: String(n),
    agent: AGENT,
    ref: refFor(n),
    record,
    ...extra,
  });
}

function lookupWith(w: IndexWorld, n: number, record: string, extra: Record<string, unknown>) {
  return w.run(testIndexLookupContract, {
    profilesDir: w.profilesDir,
    profile: w.profile,
    conversation: String(n),
    agent: AGENT,
    ref: refFor(n),
    record,
    ...extra,
  });
}

async function sourceOf(w: IndexWorld, n: number) {
  const { sources } = await w.query(null);
  return sources.find((source) => source.key === String(n))!;
}

function threeRecords(): ClaudeTranscriptBuilder {
  const builder = new ClaudeTranscriptBuilder(refFor(1));
  builder.user('first question', { uuid: recordFor(1) });
  builder.user('second question', { uuid: recordFor(2) });
  builder.user('third question', { uuid: recordFor(3) });
  return builder;
}

describe('the link lookup', () => {
  it('answers the entry cursor of the line that holds the record', async () => {
    const w = world();
    await indexed(w, [threeRecords()]);
    const { record } = await w.query(null, { key: '1', uuid: recordFor(2) });
    const reply = await lookup(w, 1, recordFor(2));
    expect(reply.result).toBe('hit');
    const cursor = decodeCursor((reply as { cursor: string }).cursor, {
      ref: refFor(1),
      agent: null,
    });
    expect(cursor).toMatchObject({ ref: refFor(1), agent: null, offset: record!.offset });
    // It opens that entry: the bytes before it are as hashed.
    await expect(verifyCursor(w.transcriptPath(refFor(1)), cursor)).resolves.toBeTypeOf('number');
  });

  it('takes the first line by offset when a record uuid is on two lines', async () => {
    const w = world();
    const builder = new ClaudeTranscriptBuilder(refFor(1));
    builder.user('before', { uuid: recordFor(9) });
    builder.user('one line', { uuid: recordFor(1) });
    builder.user('another line', { uuid: recordFor(1) });
    await indexed(w, [builder]);
    const { rows } = await w.query(null);
    const offsets = rows
      .filter((row) => row.uuid === recordFor(1))
      .map((row) => row.offset!)
      .sort((a, b) => a - b);
    expect(offsets).toHaveLength(2);
    const reply = await lookup(w, 1, recordFor(1));
    expect(
      decodeCursor((reply as { cursor: string }).cursor, { ref: refFor(1), agent: null }).offset,
    ).toBe(offsets[0]);
  });

  it('never resolves a record of another conversation, agent or ref', async () => {
    const w = world();
    const second = new ClaudeTranscriptBuilder(refFor(2));
    second.user('in the second chat', { uuid: recordFor(7) });
    await indexed(w, [threeRecords(), second]);
    expect(await lookup(w, 1, recordFor(7))).toEqual({ result: 'absent' });
    expect(await lookup(w, 2, recordFor(1))).toEqual({ result: 'absent' });
    expect(await lookup(w, 1, recordFor(1), { agent: 'codex' })).toEqual({ result: 'absent' });
    expect(await lookup(w, 1, recordFor(1), { ref: refFor(2) })).toEqual({ result: 'absent' });
    expect(await lookup(w, 3, recordFor(1))).toEqual({ result: 'absent' });
    // None of these marked anything.
    expect((await sourceOf(w, 1)).state).toBe('live');
    expect((await sourceOf(w, 2)).state).toBe('live');
  });

  it('answers absent for a source that is not live, and for a record with no indexed text', async () => {
    const w = world();
    const builder = threeRecords();
    builder.assistant([thinkingBlock('only thinking')], { uuid: recordFor(4) });
    await indexed(w, [builder]);
    expect(await lookup(w, 1, recordFor(4))).toEqual({ result: 'absent' });
    expect((await sourceOf(w, 1)).dirty).toBe(0);
    for (const state of ['reset', 'gone']) {
      await w.run(testIndexExecContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        sql: `UPDATE sources SET state = '${state}' WHERE key = '1'`,
      });
      expect(await lookup(w, 1, recordFor(1)), state).toEqual({ result: 'absent' });
    }
  });

  it('marks the source for a fresh read when every line is positively wrong, and finds it after', async () => {
    const w = world();
    await indexed(w, [threeRecords()]);
    // Rewritten so the record's line moved: a longer first line shifts the rest.
    const rewritten = new ClaudeTranscriptBuilder(refFor(1));
    rewritten.user('a much longer first question than before', { uuid: recordFor(1) });
    rewritten.user('second question', { uuid: recordFor(2) });
    rewritten.user('third question', { uuid: recordFor(3) });
    const path = w.transcriptPath(refFor(1));
    writeFileSync(`${path}.new`, rewritten.jsonl());
    renameSync(`${path}.new`, path);
    expect(await lookup(w, 1, recordFor(2))).toEqual({ result: 'absent' });
    const marked = await sourceOf(w, 1);
    expect(marked).toMatchObject({ state: 'reset', dirty: 1 });
    await w.catchUpAll(8);
    const again = await lookup(w, 1, recordFor(2));
    expect(again.result).toBe('hit');
    await expect(
      verifyCursor(
        path,
        decodeCursor((again as { cursor: string }).cursor, { ref: refFor(1), agent: null }),
      ),
    ).resolves.toBeTypeOf('number');
  });

  it('answers unavailable and marks nothing for a missing transcript or a passing fault', async () => {
    const w = world();
    await indexed(w, [threeRecords()]);
    const before = await sourceOf(w, 1);

    const read = await lookupWith(w, 1, recordFor(2), { failOpens: 'EMFILE' });
    expect(read).toMatchObject({ result: 'unavailable', cursor: null });
    expect(read.opened).toBeGreaterThan(0);
    expect(await sourceOf(w, 1)).toEqual(before);

    const located = await lookupWith(w, 1, recordFor(2), {
      faults: [{ call: 'locate', suffix: '', code: 'EMFILE' }],
    });
    expect(located.result).toBe('unavailable');
    expect(await sourceOf(w, 1)).toEqual(before);

    const guarded = await lookupWith(w, 1, recordFor(2), {
      faults: [{ call: 'source-lstat', suffix: '.jsonl', code: 'EIO' }],
    });
    expect(guarded.result).toBe('unavailable');
    expect(await sourceOf(w, 1)).toEqual(before);

    rmSync(w.transcriptPath(refFor(1)));
    expect(await lookup(w, 1, recordFor(2))).toEqual({ result: 'unavailable' });
    expect(await sourceOf(w, 1)).toEqual(before);
  });

  it('answers unavailable with no index to read', async () => {
    const w = world();
    rmSync(w.profilesDir, { recursive: true, force: true });
    expect(await lookup(w, 1, recordFor(1))).toEqual({ result: 'unavailable' });
  });
});
