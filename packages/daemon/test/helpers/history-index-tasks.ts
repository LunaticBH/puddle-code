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
  indexLookupContract,
  indexSearchContract,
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

/**
 * A fault injected into one call of one file layer, for paths ending in
 * `suffix`: the archive layer (`lstat`, `open`, `unlink`, `mkdir`), the
 * transcript guard's (`source-lstat`, `source-realpath`, `source-stat`), the
 * archive reader's (`text-lstat`, `text-realpath`, `text-open`) or the
 * adapter's transcript lookup (`locate`, any path).
 */
export const faultSchema = z
  .object({
    call: z.enum([
      'lstat',
      'open',
      'unlink',
      'mkdir',
      'source-lstat',
      'source-realpath',
      'source-stat',
      'text-lstat',
      'text-realpath',
      'text-open',
      'locate',
    ]),
    suffix: z.string().max(4096),
    code: z.string().regex(/^E[A-Z]+$/),
  })
  .strict();
type Fault = z.infer<typeof faultSchema>;

function failing(faults: readonly Fault[], call: Fault['call'], target: unknown): void {
  const hit = faults.find((f) => f.call === call && String(target).endsWith(f.suffix));
  if (hit) throw fault(hit.code);
}

/** Wraps each named method of `layer` so a matching fault throws before the call. */
function wrapLayer<T extends object>(
  layer: T,
  prefix: string,
  names: readonly string[],
  faults: readonly Fault[],
): T {
  const wrapped = { ...layer } as Record<string, unknown>;
  for (const name of names) {
    const original = (layer as Record<string, unknown>)[name] as (...a: unknown[]) => unknown;
    wrapped[name] = async (target: unknown, ...rest: unknown[]) => {
      failing(faults, `${prefix}${name}` as Fault['call'], target);
      return original.call(layer, target, ...rest);
    };
  }
  return wrapped as T;
}

/** The catch-up dependencies `faults` change, each layer wrapped only when a fault names it. */
async function faultDeps(faults: readonly Fault[]): Promise<Record<string, unknown>> {
  if (faults.length === 0) return {};
  const named = (prefix: string) => faults.some((f) => f.call.startsWith(prefix));
  const deps: Record<string, unknown> = {};
  const archiveCalls = ['lstat', 'open', 'unlink', 'mkdir'];
  if (faults.some((f) => archiveCalls.includes(f.call))) {
    const { nodeArchiveFs } = await import('../../src/history/files.js');
    deps.fs = wrapLayer(nodeArchiveFs, '', archiveCalls, faults);
  }
  if (named('source-')) {
    const { nodeSourceFs } = await import('../../src/history/index/sources.js');
    deps.sourceFs = wrapLayer(nodeSourceFs, 'source-', ['lstat', 'realpath', 'stat'], faults);
  }
  if (named('text-')) {
    const { nodeTextReaderFs } = await import('../../src/history/archive/text-reader.js');
    deps.text = { fs: wrapLayer(nodeTextReaderFs, 'text-', ['lstat', 'realpath', 'open'], faults) };
  }
  if (named('locate')) {
    const { loadChatTranscript } = await import('../../src/agents/chat-transcripts.js');
    deps.hooks = async (agent: string) => {
      const hooks = await loadChatTranscript(agent);
      if (!hooks) return hooks;
      return {
        ...hooks,
        locate: async (ref: string, account: { config_dir: string }) => {
          failing(faults, 'locate', account.config_dir);
          return hooks.locate(ref, account);
        },
      };
    };
  }
  return deps;
}

/** Transcript reads that count the bytes they return and the files they open. */
async function countingFiles(count: { bytes: number; opened: number }): Promise<LineFiles> {
  const { open } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  return {
    open: async (target) => {
      count.opened += 1;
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
      /** Archive layer faults (`lstat`, `open`, `unlink`, `mkdir`) during the open. */
      faults: z.array(faultSchema).max(8).optional(),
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
    /** Faults injected into the file layers the catch-up uses. */
    faults: z.array(faultSchema).max(8).optional(),
    /** Reports progress at this line or message and waits for the cancel. */
    holdAt: z.number().int().nonnegative().optional(),
  }),
  output: indexCatchUpOutputSchema.extend({
    readBytes: z.number().int().nonnegative(),
    /** Transcript files opened: one or more for each source checked. */
    opened: z.number().int().nonnegative(),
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
            tries: z.number(),
          })
          .strict(),
      ),
      ftsSql: z.string(),
    })
    .strict(),
  progress: z.never(),
});

/** Where the `sources` table's root page sits in the index file, so a test can spoil it. */
export const testIndexLayoutContract = defineContract({
  name: 'test-index-layout',
  input: z.object(profileInput).strict(),
  output: z
    .object({ pageSize: z.number().int().positive(), sourcesRoot: z.number().int().positive() })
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
      : ((await faultDeps(input.faults ?? [])).fs as ArchiveFs | undefined);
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
    const count = { bytes: 0, opened: 0 };
    const fs = input.emfile
      ? await faultyFs((p) => /[0-9a-f-]{36}\.md$/.test(p), 'EMFILE')
      : undefined;
    const reply = await catchUp(
      {
        profilesDir: input.profilesDir,
        profile: input.profile,
        source: input.source,
        ...(input.chat === undefined ? {} : { chat: input.chat }),
      },
      context,
      {
        files: await countingFiles(count),
        ...(await faultDeps(input.faults ?? [])),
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
    return {
      ...reply,
      readBytes: count.bytes,
      opened: count.opened,
      heapUsed: memory.heapUsed,
      rss: memory.rss,
    };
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
        `SELECT id, kind, key, title, updated, state, dirty, position, tries FROM sources ORDER BY id`,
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

const testIndexLayoutTask = defineTask({
  contract: testIndexLayoutContract,
  run: async (input) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const { closeOpenIndex } = await import('../../src/history/index/handle.js');
    const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
    if (opened.state !== 'ready') throw new Error(`index ${opened.state}`);
    const db = opened.index.db;
    const pageSize = Number(db.pragma('page_size', { simple: true }));
    const root = db
      .prepare(`SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'sources'`)
      .get() as { rootpage: number };
    // Closed, so the test may change the file's bytes.
    closeOpenIndex();
    return { pageSize, sourcesRoot: root.rootpage };
  },
});

/**
 * The product's search (M9a) with injected faults: the file layers' faults,
 * every transcript open failing with `failOpens`, a clock that jumps
 * `stepMs` at each look, or a wait before the search starts. The reply adds
 * every statement the search ran, by name, and the transcripts it opened.
 */
export const testIndexSearchContract = defineContract({
  name: 'test-index-search',
  input: indexSearchContract.input.extend({
    faults: z.array(faultSchema).max(8).optional(),
    failOpens: z
      .string()
      .regex(/^E[A-Z]+$/)
      .optional(),
    stepMs: z.number().int().positive().optional(),
    /**
     * Holds the worker's thread this long before searching, as one long SQLite
     * statement would: the daemon's thread must stay free meanwhile.
     */
    spinMs: z.number().int().positive().max(2_000).optional(),
    /** Reports progress, then waits for the cancel before searching. */
    hold: z.boolean().optional(),
  }),
  output: indexSearchContract.output.extend({
    statements: z.array(z.object({ name: z.string(), ms: z.number() }).strict()),
    opened: z.number().int().nonnegative(),
  }),
  progress: z.object({ at: z.number().int().nonnegative() }).strict(),
});

/**
 * Writes `rows` synthetic rows straight into the index, spread over `sources`
 * chat sources whose transcripts do not exist: each row's text is `common`,
 * then a word of its own (`w<n>`). For the probe's bounds only.
 */
export const testIndexFillContract = defineContract({
  name: 'test-index-fill',
  input: z
    .object({
      ...profileInput,
      rows: z.number().int().positive().max(1_000_000),
      sources: z.number().int().positive().max(10_000),
      common: z.string().regex(/^[a-z]{2,32}$/),
      /** Odd rows hold this word instead of `common`: the two never share a row. */
      alternate: z
        .string()
        .regex(/^[a-z]{2,32}$/)
        .optional(),
    })
    .strict(),
  output: z.object({ rows: z.number().int() }).strict(),
  progress: z.never(),
});

/** Runs one SQL statement on the held index: a test changes a row the way a fault would. */
export const testIndexExecContract = defineContract({
  name: 'test-index-exec',
  input: z.object({ ...profileInput, sql: z.string().max(1000) }).strict(),
  output: z.object({ changes: z.number().int() }).strict(),
  progress: z.never(),
});

const testIndexExecTask = defineTask({
  contract: testIndexExecContract,
  run: async (input) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
    if (opened.state !== 'ready') throw new Error(`index ${opened.state}`);
    return { changes: opened.index.db.prepare(input.sql).run().changes };
  },
});

const testIndexSearchTask = defineTask({
  contract: testIndexSearchContract,
  run: async (input, context) => {
    const { searchIndex } = await import('../../src/history/index/search.js');
    const count = { bytes: 0, opened: 0 };
    const statements: Array<{ name: string; ms: number }> = [];
    const counting = await countingFiles(count);
    const files = input.failOpens
      ? {
          open: async (): Promise<never> => {
            count.opened += 1;
            throw fault(input.failOpens!);
          },
        }
      : counting;
    if (input.hold) {
      context.progress({ at: 0 });
      while (!context.cancelled) await new Promise((resolve) => setTimeout(resolve, 5));
      context.throwIfCancelled();
    }
    if (input.spinMs) {
      const until = performance.now() + input.spinMs;
      while (performance.now() < until) {
        // Busy on purpose: the thread runs nothing else meanwhile.
      }
    }
    let jumps = 0;
    const base = performance.now();
    const found = await searchIndex(
      {
        profilesDir: input.profilesDir,
        profile: input.profile,
        q: input.q,
        scope: input.scope,
        conversations: input.conversations,
        limit: input.limit,
        hits: input.hits,
        ...(input.exclude ? { exclude: input.exclude } : {}),
      },
      context,
      {
        files,
        ...(await faultDeps(input.faults ?? [])),
        observe: (name, ms) => statements.push({ name, ms }),
        ...(input.stepMs ? { now: () => base + ++jumps * input.stepMs! } : {}),
      },
    );
    return {
      conversations: found.conversations.map(({ source, hits }) => ({
        source: {
          kind: source.kind,
          key: source.key,
          agent: source.agent,
          ref: source.ref,
          title: source.title,
          updated: source.updated,
        },
        hits: hits.map((hit) => ({
          role: hit.role,
          at: hit.at,
          snippet: hit.text,
          marks: hit.marks,
          target: hit.target,
        })),
      })),
      counts: found.counts,
      cut: found.cut,
      partial: found.partial,
      reset: found.reset,
      statements,
      opened: count.opened,
    };
  },
});

const testIndexFillTask = defineTask({
  contract: testIndexFillContract,
  run: async (input) => {
    const { holdIndex } = await import('../../src/history/index/hold.js');
    const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
    if (opened.state !== 'ready') throw new Error(`index ${opened.state}`);
    const db = opened.index.db;
    const source = db.prepare(
      `INSERT INTO sources (kind, key, agent, ref, title, updated, state, dirty)
       VALUES ('chat', ?, 'claude-code', ?, NULL, ?, 'live', 0) RETURNING id`,
    );
    const message = db.prepare(
      `INSERT INTO messages (source, offset, length, number, record_uuid, role, at)
       VALUES (?, 0, 10, NULL, NULL, 'user', ?) RETURNING id`,
    );
    const text = db.prepare(`INSERT INTO message_text (rowid, text) VALUES (?, ?)`);
    db.transaction(() => {
      const ids: number[] = [];
      for (let i = 0; i < input.sources; i++) {
        const ref = `00000000-0000-4000-8000-${String(900_000_000_000 + i).padStart(12, '0')}`;
        ids.push(
          (
            source.get(
              String(1_000_000 + i),
              ref,
              new Date(Date.UTC(2026, 0, 1) + i).toISOString(),
            ) as {
              id: number;
            }
          ).id,
        );
      }
      for (let i = 0; i < input.rows; i++) {
        const at = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
        const made = message.get(ids[i % ids.length], at) as { id: number };
        const word = input.alternate !== undefined && i % 2 === 1 ? input.alternate : input.common;
        text.run(made.id, `${word} w${i.toString(36)}`);
      }
    })();
    return { rows: input.rows };
  },
});

/**
 * The product's link lookup (M9b) with injected faults: the file layers' and
 * every transcript open failing with `failOpens`. The reply adds the
 * transcripts it opened.
 */
export const testIndexLookupContract = defineContract({
  name: 'test-index-lookup',
  input: indexLookupContract.input.extend({
    faults: z.array(faultSchema).max(8).optional(),
    failOpens: z
      .string()
      .regex(/^E[A-Z]+$/)
      .optional(),
  }),
  output: z
    .object({
      result: z.enum(['hit', 'absent', 'unavailable']),
      cursor: z.string().nullable(),
      opened: z.number().int().nonnegative(),
    })
    .strict(),
  progress: z.never(),
});

const testIndexLookupTask = defineTask({
  contract: testIndexLookupContract,
  run: async (input) => {
    const { lookupRecord } = await import('../../src/history/index/lookup.js');
    const count = { bytes: 0, opened: 0 };
    const counting = await countingFiles(count);
    const files = input.failOpens
      ? {
          open: async (): Promise<never> => {
            count.opened += 1;
            throw fault(input.failOpens!);
          },
        }
      : counting;
    const reply = await lookupRecord(
      {
        profilesDir: input.profilesDir,
        profile: input.profile,
        conversation: input.conversation,
        agent: input.agent,
        ref: input.ref,
        record: input.record,
      },
      { cancelled: false, throwIfCancelled: () => {} },
      { files, ...(await faultDeps(input.faults ?? [])) },
    );
    return {
      result: reply.result,
      cursor: reply.result === 'hit' ? reply.cursor : null,
      opened: count.opened,
    };
  },
});

export const INDEX_TEST_TASKS: readonly HistoryTask[] = [
  testIndexLookupTask as HistoryTask,
  testIndexLayoutTask as HistoryTask,
  testIndexOpenTask as HistoryTask,
  testIndexCatchUpTask as HistoryTask,
  testIndexQueryTask as HistoryTask,
  testIndexHoldWriteTask as HistoryTask,
  testIndexSearchTask as HistoryTask,
  testIndexFillTask as HistoryTask,
  testIndexExecTask as HistoryTask,
];
