/**
 * Test tasks for the history index (memory and history M8a), run in the real
 * worker beside the product's tasks. They drive the product's catch-up with
 * injected faults and read the index back. Only tests see their replies,
 * which may hold indexed text: the product's tasks never do.
 */
import { z } from 'zod';
import { defineContract, defineTask, type HistoryTask } from '../../src/history/worker/contract.js';
import {
  indexCatchUpInputSchema,
  indexCatchUpOutputSchema,
} from '../../src/history/worker/tasks/index-contracts.js';
import type { ArchiveFs } from '../../src/history/files.js';
import type { LineFiles } from '../../src/sessions/transcript/lines.js';

const path = z.string().min(1).max(4096);
const profileInput = { profilesDir: path, profile: z.string().regex(/^[0-9a-f]{10}$/) };

function fault(code: string): NodeJS.ErrnoException {
  const error = new Error(`injected ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/** The node file system, with `lstat` of matching paths failing with `code`. */
async function faultyFs(match: (path: string) => boolean, code: string): Promise<ArchiveFs> {
  const { nodeArchiveFs } = await import('../../src/history/files.js');
  return {
    ...nodeArchiveFs,
    lstat: (async (target: string, ...rest: unknown[]) => {
      if (match(String(target))) throw fault(code);
      return (nodeArchiveFs.lstat as (...a: unknown[]) => unknown)(target, ...rest);
    }) as ArchiveFs['lstat'],
  };
}

/** Transcript reads that count the bytes they return. */
async function countingFiles(count: { bytes: number }): Promise<LineFiles> {
  const { open } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  return {
    open: async (target) => {
      const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      return {
        read: async (buffer, offset, length, position) => {
          const result = await handle.read(buffer, offset, length, position);
          count.bytes += result.bytesRead;
          return { bytesRead: result.bytesRead };
        },
        stat: () => handle.stat(),
        close: () => handle.close(),
      };
    },
  };
}

export const testIndexOpenContract = defineContract({
  name: 'test-index-open',
  input: z
    .object({
      ...profileInput,
      maxBytes: z.number().int().positive().optional(),
      /** `lstat` of the index file fails with EMFILE. */
      emfile: z.boolean().optional(),
    })
    .strict(),
  output: z.object({ state: z.string(), rebuilt: z.string().nullable() }).strict(),
  progress: z.never(),
});

export const testIndexCatchUpContract = defineContract({
  name: 'test-index-catch-up',
  input: indexCatchUpInputSchema.extend({
    probe: z.enum(['ok', 'critical']).optional(),
    /** `lstat` of archive chat files fails with EMFILE. */
    emfile: z.boolean().optional(),
    /** Reports progress at this line or message and waits for the cancel. */
    holdAt: z.number().int().nonnegative().optional(),
  }),
  output: indexCatchUpOutputSchema.extend({
    readBytes: z.number().int().nonnegative(),
    heapUsed: z.number().int().nonnegative(),
    rss: z.number().int().nonnegative(),
  }),
  progress: z.object({ at: z.number().int().nonnegative() }).strict(),
});

const rowSchema = z
  .object({
    kind: z.string(),
    key: z.string(),
    number: z.number().nullable(),
    offset: z.number().nullable(),
    length: z.number().nullable(),
    role: z.string(),
    uuid: z.string().nullable(),
  })
  .strict();

export const testIndexQueryContract = defineContract({
  name: 'test-index-query',
  input: z
    .object({
      ...profileInput,
      /** An FTS5 MATCH expression, or null for every row. */
      match: z.string().max(200).nullable(),
      /** A record uuid to find in chat source `key`. */
      record: z.object({ key: z.string(), uuid: z.string() }).strict().optional(),
    })
    .strict(),
  output: z
    .object({
      rows: z.array(rowSchema),
      record: z.object({ offset: z.number(), length: z.number() }).strict().nullable(),
      sources: z.array(
        z
          .object({
            id: z.number(),
            kind: z.string(),
            key: z.string(),
            title: z.string().nullable(),
            updated: z.string().nullable(),
            state: z.string(),
            dirty: z.number(),
            position: z.number(),
          })
          .strict(),
      ),
      ftsSql: z.string(),
    })
    .strict(),
  progress: z.never(),
});

/** Writes uncommitted rows in a transaction and spins until the thread is terminated. */
export const testIndexHoldWriteContract = defineContract({
  name: 'test-index-hold-write',
  input: z.object({ ...profileInput, text: z.string().max(200) }).strict(),
  output: z.never(),
  progress: z.object({ at: z.number().int().nonnegative() }).strict(),
});

const testIndexOpenTask = defineTask({
  contract: testIndexOpenContract,
  run: async (input) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const fs = input.emfile
      ? await faultyFs((p) => p.endsWith('index.sqlite'), 'EMFILE')
      : undefined;
    const opened = await holdIndex(
      { profilesDir: input.profilesDir, profile: input.profile, maxBytes: input.maxBytes },
      fs ? { fs } : {},
    );
    return { state: opened.state, rebuilt: opened.state === 'ready' ? opened.rebuilt : null };
  },
});

const testIndexCatchUpTask = defineTask({
  contract: testIndexCatchUpContract,
  run: async (input, context) => {
    const { catchUp } = await import('../../src/history/index/catch-up.js');
    const count = { bytes: 0 };
    const fs = input.emfile
      ? await faultyFs((p) => /[0-9a-f-]{36}\.md$/.test(p), 'EMFILE')
      : undefined;
    const reply = await catchUp(
      { profilesDir: input.profilesDir, profile: input.profile, source: input.source },
      context,
      {
        files: await countingFiles(count),
        ...(fs ? { fs } : {}),
        ...(input.probe
          ? {
              probe: async () =>
                input.probe === 'critical'
                  ? { level: 'critical' as const }
                  : { level: 'ok' as const, available_bytes: 1024 ** 4 },
            }
          : {}),
        ...(input.holdAt !== undefined
          ? {
              onItem: async (at: number) => {
                if (at !== input.holdAt) return;
                context.progress({ at });
                while (!context.cancelled) await new Promise((resolve) => setImmediate(resolve));
              },
            }
          : {}),
      },
    );
    const memory = process.memoryUsage();
    return { ...reply, readBytes: count.bytes, heapUsed: memory.heapUsed, rss: memory.rss };
  },
});

const testIndexQueryTask = defineTask({
  contract: testIndexQueryContract,
  run: async (input) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
    if (opened.state !== 'ready') throw new Error(`index ${opened.state}`);
    const db = opened.index.db;
    const select = `SELECT s.kind, s.key, m.number, m.offset, m.length, m.role, m.record_uuid AS uuid
      FROM messages m JOIN sources s ON s.id = m.source`;
    const rows = (
      input.match === null
        ? db.prepare(`${select} ORDER BY m.id`).all()
        : db
            .prepare(
              `${select} WHERE m.id IN (SELECT rowid FROM message_text WHERE message_text MATCH ?) ORDER BY m.id`,
            )
            .all(input.match)
    ) as z.infer<typeof rowSchema>[];
    const record = input.record
      ? ((db
          .prepare(
            `SELECT m.offset, m.length FROM messages m JOIN sources s ON s.id = m.source
             WHERE s.kind = 'chat' AND s.key = ? AND m.record_uuid = ? ORDER BY m.id LIMIT 1`,
          )
          .get(input.record.key, input.record.uuid) as { offset: number; length: number }) ?? null)
      : null;
    const sources = db
      .prepare(
        `SELECT id, kind, key, title, updated, state, dirty, position FROM sources ORDER BY id`,
      )
      .all() as z.infer<typeof testIndexQueryContract.output>['sources'];
    const fts = db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'message_text'`).get() as {
      sql: string;
    };
    return { rows, record, sources, ftsSql: fts.sql };
  },
});

const testIndexHoldWriteTask = defineTask({
  contract: testIndexHoldWriteContract,
  run: async (input, context) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
    if (opened.state !== 'ready') throw new Error(`index ${opened.state}`);
    const db = opened.index.db;
    db.exec('BEGIN IMMEDIATE');
    const source = db
      .prepare(`INSERT INTO sources (kind, key) VALUES ('chat', 'held') RETURNING id`)
      .get() as { id: number };
    const row = db
      .prepare(`INSERT INTO messages (source, role) VALUES (?, 'user') RETURNING id`)
      .get(source.id) as { id: number };
    db.prepare(`INSERT INTO message_text (rowid, text) VALUES (?, ?)`).run(row.id, input.text);
    context.progress({ at: 1 });
    // The progress is already queued on the port. Never return: the host must terminate the thread.
    for (;;) {
      // A busy loop: a thread stuck mid-slice, as a crash or a hang would leave it.
    }
  },
});

export const INDEX_TEST_TASKS: readonly HistoryTask[] = [
  testIndexOpenTask as HistoryTask,
  testIndexCatchUpTask as HistoryTask,
  testIndexQueryTask as HistoryTask,
  testIndexHoldWriteTask as HistoryTask,
];
