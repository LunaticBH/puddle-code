/**
 * The streaming export reader (memory and history M3), run through the history
 * worker as the daemon will run it. Every export here is synthetic
 * (`test/helpers/claude-export.ts`): the owner's export is not available.
 */
import {
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { digestMessages } from '../../../src/history/archive/digest.js';
import type { JsonObject, JsonValue } from '../../../src/history/archive/model.js';
import { HistoryError } from '../../../src/history/errors.js';
import { readExport } from '../../../src/history/import/reader.js';
import { SPOOL_THRESHOLD_BYTES } from '../../../src/history/archive/model.js';
import {
  importReadContract,
  selfTestContract,
} from '../../../src/history/worker/tasks/contracts.js';
import {
  assistant,
  conversation,
  exportZip,
  human,
  memories,
  project,
  textBlock,
  thinkingBlock,
  timeAt,
  uuidFor,
  type ExportZipContents,
} from '../../helpers/claude-export.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { readExportContract } from '../../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const PROFILE = 'a1b2c3d4e5';
let root: string;
let spool: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-reader-'));
  spool = join(root, 'spool');
  mkdirSync(spool, { mode: 0o700 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function rejection(promise: Promise<unknown>): Promise<HistoryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HistoryError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

let zips = 0;
async function zipOf(contents: ExportZipContents): Promise<string> {
  const path = join(root, `part-${++zips}.zip`);
  await exportZip(path, contents);
  return path;
}

/** A ZIP of raw members, optionally in ZIP64 form. */
async function rawZip(
  members: Array<{ name: string; data: Buffer | Readable }>,
  options: { zip64?: boolean } = {},
): Promise<string> {
  const path = join(root, `part-${++zips}.zip`);
  const zip = new ZipFile();
  for (const member of members) {
    const opts = { forceZip64Format: options.zip64 ?? false };
    if (Buffer.isBuffer(member.data)) zip.addBuffer(member.data, member.name, opts);
    else zip.addReadStream(member.data, member.name, opts);
  }
  zip.end({ forceZip64Format: options.zip64 ?? false });
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(path);
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.outputStream.on('error', reject).pipe(out);
  });
  return path;
}

const json = (value: JsonValue) => Buffer.from(JSON.stringify(value), 'utf8');

function read(
  parts: string[],
  extra: Partial<{ limits: Record<string, number>; throwAfter: number; waitAfter: number }> = {},
  signal?: AbortSignal,
  onProgress?: () => void,
) {
  return harness.pool().run(
    PROFILE,
    readExportContract,
    { parts, spool, ...extra },
    {
      ...(signal ? { signal } : {}),
      ...(onProgress ? { onProgress } : {}),
    },
  );
}

async function digestOf(value: JsonObject): Promise<string> {
  const messages = (value['chat_messages'] ?? []) as JsonValue[];
  return (await digestMessages(messages)).digest();
}

/** A small valid conversation. */
function chat(
  n: number,
  messages: number,
  updated = timeAt(n),
  extra: JsonObject = {},
): JsonObject {
  const list: JsonValue[] = [];
  for (let i = 0; i < messages; i++) {
    list.push(
      i % 2 === 0
        ? human(n * 100 + i, [textBlock(`question ${n}.${i}`)])
        : assistant(n * 100 + i, [textBlock(`answer ${n}.${i}`)]),
    );
  }
  return conversation({
    uuid: uuidFor(n),
    name: `chat ${n}`,
    created_at: timeAt(n),
    updated_at: updated,
    chat_messages: list,
    ...extra,
  });
}

/** Streams one conversation of about `mib` MiB, never holding more than one piece. */
function largeConversation(mib: number, messageMib = 2): { stream: Readable; messages: number } {
  const messages = Math.max(1, Math.round(mib / messageMib));
  const piece = 'thinking about the problem `step` and "quotes" \\ and a\nnewline. '.repeat(1024);
  const pieceJson = JSON.stringify(piece).slice(1, -1);
  const piecesPerMessage = Math.ceil((messageMib * 1024 * 1024) / Buffer.byteLength(piece));
  async function* generate(): AsyncGenerator<Buffer> {
    yield Buffer.from(
      `[{"uuid":"${uuidFor(1)}","name":"large","created_at":"${timeAt(0)}","updated_at":"${timeAt(1)}","chat_messages":[`,
    );
    for (let m = 0; m < messages; m++) {
      yield Buffer.from(
        `${m === 0 ? '' : ','}{"uuid":"${uuidFor(1000 + m)}","sender":"assistant","created_at":"${timeAt(m)}","content":[{"type":"thinking","thinking":"`,
      );
      for (let p = 0; p < piecesPerMessage; p++) yield Buffer.from(pieceJson);
      yield Buffer.from(`"},{"type":"text","text":"answer ${m}"}]}`);
    }
    yield Buffer.from(']}]');
  }
  return { stream: Readable.from(generate()), messages };
}

/**
 * The size used for the loop-delay gate. The roadmap asks for 200 MiB, and it
 * finishes in well under a minute on both test machines (see the acceptance
 * record), so the full size runs here.
 */
const LARGE_MIB = 200;

describe('export reader', () => {
  it(`keeps the daemon thread within the loop-delay gate while a ${LARGE_MIB} MiB conversation is read`, async (context) => {
    const large = largeConversation(LARGE_MIB);
    const part = await rawZip([{ name: 'conversations.json', data: large.stream }]);
    const pool = harness.pool();
    await pool.run(PROFILE, selfTestContract, {}); // start the thread outside the measurement
    const started = performance.now();
    const { result, verdict } = await gateLoopDelay(() =>
      pool.run(PROFILE, importReadContract, { parts: [part], spool }),
    );
    const seconds = (performance.now() - started) / 1000;
    console.log(`${LARGE_MIB} MiB read in ${seconds.toFixed(1)} s: ${verdict.summary}`);
    expect(result.conversations).toHaveLength(1);
    expect(result.conversations[0]!.messages).toBe(large.messages);
    expect(result.report.inflatedBytes).toBeGreaterThan(LARGE_MIB * 1024 * 1024);
    expect(readdirSync(spool)).toEqual([]);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  }, 240_000);

  it('merges a conversation repeated across parts by uuid: later updated_at, then more messages, then the first read', async () => {
    const a1 = chat(1, 2, timeAt(10));
    const a2 = chat(1, 1, timeAt(20));
    const b1 = chat(2, 1, timeAt(50));
    const b2 = chat(2, 3, timeAt(50));
    const c1 = chat(3, 2, timeAt(50), { name: 'first copy' });
    const c2 = chat(3, 2, timeAt(50), { name: 'second copy' });
    (c2['chat_messages'] as JsonObject[])[0]!['text'] = 'differs';
    const part1 = await zipOf({ conversations: [a1, b1, c1] });
    const part2 = await zipOf({ conversations: [b2, a2, c2] });
    const result = await read([part1, part2]);
    expect(result.conversations.map((c) => [c.uuid, c.part, c.index, c.messages])).toEqual([
      [uuidFor(1), 2, 1, 1],
      [uuidFor(2), 2, 0, 3],
      [uuidFor(3), 1, 2, 2],
    ]);
    expect(result.conversations.map((c) => c.digest)).toEqual([
      await digestOf(a2),
      await digestOf(b2),
      await digestOf(c1),
    ]);
    expect(result.report.conversations).toEqual({ read: 6, duplicates: 3, offered: 3, skipped: 0 });
  });

  it('never holds more than 1 MiB of a 5 MiB string, and reads it back exactly', async () => {
    const big = 'é5 `MiB` '.repeat(Math.ceil((5 * 1024 * 1024) / 9));
    const value = chat(1, 0, timeAt(1), {
      summary: big,
      chat_messages: [
        assistant(1, [thinkingBlock(big), textBlock(`${big}\ud83d`)]),
        human(2, [textBlock('short')]),
      ],
    });
    const part = await zipOf({
      conversations: [value],
      projects: [
        project({ uuid: uuidFor(9), name: 'p', docs: [{ filename: 'd.md', content: big }] }),
      ],
    });
    const result = await read([part]);
    expect(Buffer.byteLength(big)).toBeGreaterThan(5 * 1024 * 1024);
    expect(result.maxHeld).toBeGreaterThan(0);
    expect(result.maxHeld).toBeLessThanOrEqual(SPOOL_THRESHOLD_BYTES);
    expect(result.conversations[0]!.digest).toBe(await digestOf(value));
    expect(result.conversations[0]!.header).toEqual([
      'created_at',
      'name',
      'summary',
      'updated_at',
      'uuid',
    ]);
    expect(result.projects).toBe(1);
  });

  it('skips a malformed conversation by index and uuid and imports the rest', async () => {
    const part = await zipOf({
      conversations: [
        chat(1, 2),
        { uuid: uuidFor(2), chat_messages: 'not an array' },
        chat(3, 1),
        { uuid: uuidFor(4), chat_messages: ['a message that is a string'] },
        'a conversation that is a string',
        { name: 'no uuid at all', chat_messages: [] },
        [1, 2, { uuid: uuidFor(7) }],
        { chat_messages: 5, uuid: uuidFor(8) },
        { uuid: 'not-a-uuid', chat_messages: [] },
        chat(10, 1),
      ],
    });
    const result = await read([part]);
    expect(result.conversations.map((c) => c.uuid)).toEqual([uuidFor(1), uuidFor(3), uuidFor(10)]);
    expect(result.report.skipped).toEqual([
      { part: 1, index: 1, uuid: uuidFor(2), reason: 'messages_not_an_array' },
      { part: 1, index: 3, uuid: uuidFor(4), reason: 'message_not_an_object' },
      { part: 1, index: 4, uuid: null, reason: 'not_an_object' },
      { part: 1, index: 5, uuid: null, reason: 'missing_uuid' },
      { part: 1, index: 6, uuid: null, reason: 'not_an_object' },
      { part: 1, index: 7, uuid: uuidFor(8), reason: 'messages_not_an_array' },
      { part: 1, index: 8, uuid: null, reason: 'missing_uuid' },
    ]);
    expect(result.report.conversations).toEqual({ read: 3, duplicates: 0, offered: 3, skipped: 7 });
  });

  it('keeps every conversation complete before a member is cut off or turns invalid', async () => {
    const parts: string[] = [];
    // The second list puts the fault past the first 64 KiB parsing piece, in the piece where
    // the second conversation closes.
    for (const first of [2, 800]) {
      const whole = JSON.stringify([chat(1, first), chat(2, 2), chat(3, 2)]);
      const third = whole.indexOf(uuidFor(3));
      if (first > 2) expect(third).toBeGreaterThan(80 * 1024);
      const cut = Buffer.from(whole.slice(0, third + 60));
      const invalid = Buffer.from(`${whole.slice(0, third - 10)}}}}garbage${whole.slice(third)}`);
      for (const data of [cut, invalid]) {
        parts.push(await rawZip([{ name: 'conversations.json', data }]));
      }
    }
    for (const part of parts) {
      const result = await read([part]);
      expect(result.conversations.map((c) => c.uuid)).toEqual([uuidFor(1), uuidFor(2)]);
      expect(result.report.endedEarly).toEqual([
        { part: 1, member: 'conversations.json', items: 2 },
      ]);
      expect(readdirSync(spool)).toEqual([]);
    }
  });

  it('refuses a member of the wrong shape and reads the others', async () => {
    const part = await rawZip([
      { name: 'conversations.json', data: json({ not: 'an array' }) },
      { name: 'projects.json', data: json([project({ uuid: uuidFor(1), name: 'p' })]) },
    ]);
    const result = await read([part]);
    expect(result.report.badMembers).toEqual([{ part: 1, member: 'conversations.json' }]);
    expect(result.projects).toBe(1);
  });

  it('parses conversations and messages with optional fields missing', async () => {
    const part = await zipOf({
      conversations: [
        { uuid: uuidFor(1) },
        { uuid: uuidFor(2), chat_messages: [{}, { content: [{ type: 'text', text: 'x' }] }] },
      ],
    });
    const result = await read([part]);
    expect(result.conversations.map((c) => [c.uuid, c.messages, c.header])).toEqual([
      [uuidFor(1), 0, ['uuid']],
      [uuidFor(2), 2, ['uuid']],
    ]);
  });

  it('never uses an entry name as a path, and counts a name past the cap', async () => {
    const long = `${'n'.repeat(1_995)}.json`;
    // yazl refuses these names, so placeholders of the same length are patched afterwards.
    const names = {
      'zz/x': '../x',
      'Zz/x': 'C:\\x',
      'projects/z.json': 'projects\\a.json',
      'projects/zz/conversations.json': 'projects/../conversations.json',
    };
    const part = await rawZip([
      { name: 'zz/x', data: Buffer.from('outside') },
      { name: 'Zz/x', data: Buffer.from('drive') },
      { name: 'projects/z.json', data: json(project({ uuid: uuidFor(1), name: 'p' })) },
      { name: 'projects/zz/conversations.json', data: json([chat(5, 1)]) },
      { name: long, data: json([chat(6, 1)]) },
      { name: 'conversations.json', data: json([chat(1, 1)]) },
    ]);
    renameEntries(part, names);
    const before = readdirSync(root).sort();
    const result = await read([part]);
    expect(result.opened).toEqual(['conversations.json']);
    expect(result.conversations.map((c) => c.uuid)).toEqual([uuidFor(1)]);
    expect(result.report.parts[0]).toMatchObject({ entries: 6, other: 4, longNames: 1 });
    expect(readdirSync(root).sort()).toEqual(before);
    expect(readdirSync(spool)).toEqual([]);
  });

  it('stops past the uncompressed cap with history_import_too_large, also when the header understates the size', async () => {
    const data = json([chat(1, 40)]);
    expect(data.length).toBeGreaterThan(4_000);
    const honest = await rawZip([{ name: 'conversations.json', data }]);
    const lying = await rawZip([{ name: 'conversations.json', data }]);
    understate(lying, 10);
    for (const part of [honest, lying]) {
      const error = await rejection(read([part], { limits: { uncompressedBytes: 1_000 } }));
      expect(error.code).toBe('history_import_too_large');
      expect(error.details.limit).toBe('uncompressedBytes');
      expect(readdirSync(spool)).toEqual([]);
    }
    // The claimed size is not trusted either way: with the default cap the lying ZIP reads whole.
    const result = await read([lying]);
    expect(result.conversations[0]!.messages).toBe(40);
  });

  it('refuses more parts than the cap, and a part that is not a ZIP by its number', async () => {
    const good = await zipOf({ conversations: [chat(1, 1)] });
    const notZip = join(root, 'not-a-zip.zip');
    writeFileSync(notZip, 'this is not a ZIP file at all');
    const error = await rejection(read([good, notZip]));
    expect(error.code).toBe('history_import_not_zip');
    expect(error.details.part).toBe(2);
    const many = await rejection(read(new Array<string>(9).fill(good)));
    expect(many.code).toBe('history_import_too_large');
    expect(many.details.limit).toBe('parts');
  });

  it('reads a ZIP64 file', async () => {
    const part = await rawZip(
      [{ name: 'conversations.json', data: json([chat(1, 3), chat(2, 1)]) }],
      {
        zip64: true,
      },
    );
    const bytes = readFileSync(part);
    expect(bytes.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true); // ZIP64 end record
    const result = await read([part]);
    expect(result.conversations.map((c) => c.messages)).toEqual([3, 1]);
  });

  it('never opens users.json, in any letter case or folder', async () => {
    const part = await rawZip([
      {
        name: 'users.json',
        data: json([{ full_name: 'zqxname', email_address: 'zqx@example.invalid' }]),
      },
      { name: 'USERS.JSON', data: json([]) },
      { name: 'Users.json', data: json([]) },
      { name: 'Users.JSON', data: json([]) },
      { name: 'nested/USERS.json', data: json([]) },
      // Patched to `nested\users.json` below: yazl turns a backslash into a slash.
      { name: 'nestedzusers.json', data: json([]) },
      { name: 'conversations.json', data: json([chat(1, 1)]) },
    ]);
    renameEntries(part, { 'nestedzusers.json': 'nested\\users.json' });
    const result = await read([part]);
    expect(result.opened).toEqual(['conversations.json']);
    expect(result.report.parts[0]!.users).toBe(6);
    expect(JSON.stringify(result)).not.toContain('zqx');
  });

  it('reads projects.json and a projects folder, and memories.json only when present', async () => {
    const withMemories = await zipOf({
      conversations: [chat(1, 1)],
      projects: [
        project({ uuid: uuidFor(1), name: 'a' }),
        project({ uuid: uuidFor(2), name: 'b' }),
      ],
      projectFiles: {
        c: project({ uuid: uuidFor(3), name: 'c' }),
        d: [project({ uuid: uuidFor(4), name: 'd' }), 'not a project'],
      },
      memories: memories({ conversations_memory: 'remembered', project_memories: { x: 'y' } }),
    });
    const without = await zipOf({ conversations: [chat(2, 1)] });
    const first = await read([withMemories]);
    expect(first.projects).toBe(4);
    expect(first.memories).toBe(1);
    expect(first.report.projects).toEqual({ offered: 4, skipped: 1 });
    expect(first.report.parts[0]!.read).toEqual({
      conversations: 1,
      projects: 1,
      projectFiles: 2,
      memories: 1,
    });
    const second = await read([without]);
    expect(second.memories).toBe(0);
    expect(second.report.memories).toEqual({ offered: 0, skipped: 0 });
  });

  it('leaves no spool file after success, a thrown error or cancellation, and keeps spool files private', async () => {
    const part = await zipOf({ conversations: [chat(1, 2), chat(2, 2), chat(3, 2)] });
    const ok = await read([part]);
    expect(ok.spoolDuringFirst).toBe(3);
    if (process.platform !== 'win32') {
      // Windows has no permission bits: the spool sits in the private staging folder.
      expect(ok.spoolModes).toEqual([0o600, 0o600, 0o600]);
    }
    expect(readdirSync(spool)).toEqual([]);

    const thrown = await rejection(read([part], { throwAfter: 1 }));
    expect(thrown.code).toBe('history_import_unreadable');
    expect(readdirSync(spool)).toEqual([]);

    const controller = new AbortController();
    const cancelled = await rejection(
      read([part], { waitAfter: 1 }, controller.signal, () => controller.abort()),
    );
    expect(cancelled.code).toBe('history_import_cancelled');
    expect(readdirSync(spool)).toEqual([]);
  });

  it('reads past spool files an ended earlier read left behind, and leaves them alone', async () => {
    // A worker terminated mid-read runs no cleanup. Its files belong to the folder's owner.
    const part = await zipOf({ conversations: [chat(1, 2), chat(2, 1)] });
    const stale = ['s1.spool', 's2.spool', '0000000000000000-1.spool'];
    for (const name of stale) writeFileSync(join(spool, name), 'left by an earlier read');
    const report = await readExport({ parts: [part], spool }, { conversation: async () => {} });
    expect(report.conversations.offered).toBe(2);
    expect(readdirSync(spool).sort()).toEqual([...stale].sort());
    for (const name of stale) {
      expect(readFileSync(join(spool, name), 'utf8')).toBe('left by an earlier read');
    }
  });

  it('keeps the result when a spool file cannot be removed, and still removes the others', async () => {
    const part = await zipOf({ conversations: [chat(1, 2), chat(2, 1), chat(3, 1)] });
    let blocked: string | undefined;
    const report = await readExport(
      { parts: [part], spool },
      {
        conversation: async () => {
          if (blocked) return;
          // The first conversation's file, by the counter in its name: a directory in its place
          // makes its removal fail on every OS.
          const first = readdirSync(spool).sort(
            (a, b) => Number(/(\d+)\.spool$/.exec(a)![1]) - Number(/(\d+)\.spool$/.exec(b)![1]),
          )[0]!;
          blocked = join(spool, first);
          rmSync(blocked);
          mkdirSync(blocked);
        },
      },
    );
    expect(report.conversations.offered).toBe(3);
    expect(report.spoolNotRemoved).toBe(1);
    expect(readdirSync(spool).map((name) => join(spool, name))).toEqual([blocked]);
  });

  it('stops at a conversation boundary in a later part, with kept conversations and the member open, and leaves nothing behind', async () => {
    const pendingCloses = () =>
      process.getActiveResourcesInfo().filter((type) => type === 'FSReqCallback').length;
    const first = await zipOf({ conversations: [chat(1, 2)] });
    const second = await zipOf({ conversations: [chat(2, 2), chat(3, 1), chat(4, 1)] });
    const before = pendingCloses();
    let offered = 0;
    // Two kept conversations: the first part's and the second part's first. Each is checked at
    // the boundary after it, so the read stops there, inside the second part's member.
    const cancelled = await rejection(
      readExport(
        { parts: [first, second], spool, cancelled: () => readdirSync(spool).length >= 2 },
        {
          conversation: async () => {
            offered++;
          },
        },
      ),
    );
    expect(cancelled.code).toBe('history_import_cancelled');
    expect(offered).toBe(0);
    expect(readdirSync(spool)).toEqual([]);
    expect(pendingCloses()).toBe(before);
  });

  it('stops inside one large conversation, not only after it, and leaves nothing behind', async () => {
    // About 2 MiB of messages in one conversation: many parsing pieces.
    const piece = 'x'.repeat(5_000);
    const large = await zipOf({
      conversations: [
        conversation({
          uuid: uuidFor(1),
          chat_messages: Array.from({ length: 400 }, (_, i) =>
            human(i, [textBlock(`${i} ${piece}`)]),
          ),
        }),
      ],
    });
    let total = 0;
    await readExport(
      { parts: [large], spool, hold: () => total++ },
      { conversation: async () => {} },
    );
    expect(total).toBeGreaterThan(1_000);

    let holds = 0;
    let flagged = -1;
    const cancelled = await rejection(
      readExport(
        {
          parts: [large],
          spool,
          hold: () => {
            holds++;
            if (flagged < 0) flagged = holds;
          },
          cancelled: () => flagged >= 0,
        },
        { conversation: async () => {} },
      ),
    );
    expect(cancelled.code).toBe('history_import_cancelled');
    // Within the parsing piece the flag was set in, never the rest of the conversation.
    expect(holds - flagged).toBeLessThan(total / 4);
    expect(readdirSync(spool)).toEqual([]);
  });

  it('has closed every part when it returns, after success, a refusal and a failure', async () => {
    // In this thread, so a close still pending when the read resolves shows as an fs request.
    const pendingCloses = () =>
      process.getActiveResourcesInfo().filter((type) => type === 'FSReqCallback').length;
    const good = await zipOf({ conversations: [chat(1, 2), chat(2, 1)] });
    const second = await zipOf({ conversations: [chat(3, 1)] });
    const before = pendingCloses();
    const report = await readExport(
      { parts: [good, second], spool },
      { conversation: async () => {} },
    );
    expect(report.conversations.offered).toBe(3);
    expect(pendingCloses()).toBe(before);

    const tooMany = await rejection(
      readExport(
        { parts: [good], spool, limits: { entries: 0 } },
        { conversation: async () => {} },
      ),
    );
    expect(tooMany.details.limit).toBe('entries');
    expect(pendingCloses()).toBe(before);

    // Cancelled at the first member, with the part open and nothing spooled yet.
    let checks = 0;
    const cancelled = await rejection(
      readExport(
        { parts: [good], spool, cancelled: () => checks++ > 0 },
        { conversation: async () => {} },
      ),
    );
    expect(cancelled.code).toBe('history_import_cancelled');
    expect(pendingCloses()).toBe(before);

    const thrown = await rejection(
      readExport(
        { parts: [good, second], spool },
        {
          conversation: async () => {
            throw new HistoryError('history_import_unreadable');
          },
        },
      ),
    );
    expect(thrown.code).toBe('history_import_unreadable');
    expect(pendingCloses()).toBe(before);
    expect(readdirSync(spool)).toEqual([]);
  });

  it('reports counts and reasons only, never a title or any text', async () => {
    const marker = (n: number) => `zqxmarker${n}`;
    const part = await zipOf({
      conversations: [
        chat(1, 2, timeAt(1), { name: marker(1) }),
        { uuid: uuidFor(2), name: marker(2), chat_messages: [marker(3)] },
        conversation({
          uuid: uuidFor(3),
          name: marker(4),
          chat_messages: [human(1, [textBlock(marker(5)), thinkingBlock(marker(6))])],
        }),
      ],
      projects: [project({ uuid: uuidFor(9), name: marker(7), prompt_template: marker(8) })],
      memories: memories({ conversations_memory: marker(9) }),
      extra: { [`${marker(10)}.json`]: '{}' },
    });
    const pool = harness.pool();
    const result = await pool.run(PROFILE, importReadContract, { parts: [part], spool });
    const text = JSON.stringify(result);
    expect(text).not.toMatch(/zqxmarker/);
    expect(result.report.skipped).toEqual([
      { part: 1, index: 1, uuid: uuidFor(2), reason: 'message_not_an_object' },
    ]);
  });
});

/** Replaces placeholder entry names with names of the same length, wherever they occur. */
function renameEntries(path: string, names: Record<string, string>): void {
  const bytes = readFileSync(path);
  for (const [from, to] of Object.entries(names)) {
    const a = Buffer.from(from);
    const b = Buffer.from(to);
    if (a.length !== b.length) throw new Error('placeholder length');
    let found = 0;
    for (let at = bytes.indexOf(a); at >= 0; at = bytes.indexOf(a, at + 1)) {
      b.copy(bytes, at);
      found++;
    }
    if (found !== 2) throw new Error('placeholder not found in both headers');
  }
  writeFileSync(path, bytes);
}

/** Rewrites every size field of a one-entry ZIP to claim `size` bytes. */
function understate(path: string, size: number): void {
  const bytes = readFileSync(path);
  for (let at = 0; at + 4 <= bytes.length; at++) {
    const signature = bytes.readUInt32LE(at);
    if (signature === 0x04034b50) bytes.writeUInt32LE(size, at + 22);
    if (signature === 0x02014b50) bytes.writeUInt32LE(size, at + 24);
  }
  writeFileSync(path, bytes);
}
