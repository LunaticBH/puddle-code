/**
 * Test-only history worker tasks (memory and history M3). They are registered
 * in `history-worker-entry.ts` beside the product's tasks, exactly as a later
 * package registers its own, so the host is tested unchanged. Each misbehaves
 * in one way the host must survive, or drives the export reader with a hook a
 * test needs.
 */
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as yieldNow, setTimeout as sleep } from 'node:timers/promises';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { digestMessages } from '../../src/history/archive/digest.js';
import { HistoryError } from '../../src/history/errors.js';
import { readExport } from '../../src/history/import/reader.js';
import { importReadReportSchema } from '../../src/history/import/report.js';
import { openEntry, rawName } from '../../src/history/import/zip.js';
import { defineContract, defineTask, type HistoryTask } from '../../src/history/worker/contract.js';
import { historyWorkerId } from '../../src/history/worker/port.js';
import { HISTORY_PROGRESS_INTERVAL_MS } from '../../src/history/worker/protocol.js';
import { importContract, importInputSchema } from '../../src/history/worker/tasks/contracts.js';
import {
  continueBuildContract,
  continueBuildInputSchema,
} from '../../src/history/worker/tasks/continue-contracts.js';

const none = z.object({}).strict();

/** The worker's id, given by the host when it started the worker. */
export const threadIdContract = defineContract({
  name: 'test-thread-id',
  input: none,
  output: z.number().int(),
  progress: z.never(),
});

export const echoContract = defineContract({
  name: 'test-echo',
  input: z.object({ text: z.string() }).strict(),
  output: z.string(),
  progress: z.never(),
});

export const throwContract = defineContract({
  name: 'test-throw',
  input: none,
  output: z.never(),
  progress: z.never(),
});

/** Throws while a ref'd timer keeps the thread alive after its port closes. */
export const throwHoldingTimerContract = defineContract({
  name: 'test-throw-holding-timer',
  input: none,
  output: z.never(),
  progress: z.never(),
});

export const exitContract = defineContract({
  name: 'test-exit',
  input: none,
  output: z.never(),
  progress: z.never(),
});

export const outOfMemoryContract = defineContract({
  name: 'test-out-of-memory',
  input: none,
  output: z.never(),
  progress: z.never(),
});

export const spinContract = defineContract({
  name: 'test-spin',
  input: z.object({ ms: z.number().int().positive().max(10_000) }).strict(),
  output: z.number(),
  progress: z.never(),
});

export const bigReplyContract = defineContract({
  name: 'test-big-reply',
  input: z.object({ bytes: z.number().int().positive() }).strict(),
  output: z.string(),
  progress: z.never(),
});

/** Reports progress, then runs one long SQLite statement: native code no message reaches. */
export const sqliteSpinContract = defineContract({
  name: 'test-sqlite-spin',
  input: z.object({ rows: z.number().int().positive().max(200_000_000) }).strict(),
  output: z.number(),
  progress: z.object({ stage: z.literal('started') }).strict(),
});

/** The worker's heap limit, how deep a plain recursion goes, and its process id. */
export const limitsContract = defineContract({
  name: 'test-limits',
  input: none,
  output: z.object({ heapLimit: z.number(), depth: z.number(), pid: z.number() }).strict(),
  progress: z.never(),
});

/**
 * Reports progress, ignores cancellation for `waitMs`, then returns `bytes`
 * characters: a reply that is posted just before a draining worker ends.
 */
export const lateBigReplyContract = defineContract({
  name: 'test-late-big-reply',
  input: z
    .object({
      bytes: z.number().int().positive(),
      waitMs: z.number().int().nonnegative().max(10_000),
    })
    .strict(),
  output: z.string(),
  progress: z.object({ stage: z.literal('started') }).strict(),
});

/** Reports `started`, then waits at safe boundaries until it is cancelled. */
export const untilCancelledContract = defineContract({
  name: 'test-until-cancelled',
  input: none,
  output: z.string(),
  progress: z.object({ stage: z.literal('started') }).strict(),
});

const listed = z
  .object({
    part: z.number(),
    index: z.number(),
    uuid: z.string(),
    messages: z.number(),
    digest: z.string(),
    header: z.array(z.string()),
  })
  .strict();

/** The export reader with every test hook. */
export const readExportContract = defineContract({
  name: 'test-read-export',
  input: z
    .object({
      parts: z.array(z.string()),
      spool: z.string(),
      limits: z.record(z.string(), z.number()).optional(),
      /** Throw from the visitor after this many conversations. */
      throwAfter: z.number().int().optional(),
      /** After this many conversations, wait at a boundary until cancelled. */
      waitAfter: z.number().int().optional(),
    })
    .strict(),
  output: z
    .object({
      report: importReadReportSchema,
      /** Raw names of every entry the reader opened, as latin1. */
      opened: z.array(z.string()),
      /** The most string bytes held at once. */
      maxHeld: z.number(),
      conversations: z.array(listed),
      projects: z.number(),
      memories: z.number(),
      /** Spool files present while the first conversation was offered. */
      spoolDuringFirst: z.number(),
      /** Their permission bits. */
      spoolModes: z.array(z.number()),
    })
    .strict(),
  progress: z.object({ conversations: z.number() }).strict(),
});

/**
 * The import task with injected faults (M4): the product's `runImport` with a
 * fake storage probe, lower caps and hooks after each conversation.
 */
export const testImportContract = defineContract({
  name: 'test-import',
  input: importInputSchema.extend({
    faults: z
      .object({
        /** What every storage probe answers. `throws` reads as unknown. */
        probe: z.enum(['ok', 'critical', 'throws']).optional(),
        checkBytes: z.number().int().positive().optional(),
        renderBytes: z.number().int().positive().optional(),
        /** Ends the thread with `process.exit` after this many conversations. */
        exitAfter: z.number().int().nonnegative().optional(),
        /** Throws a plain error after this many conversations. */
        throwAfter: z.number().int().nonnegative().optional(),
        /** After this many conversations, waits at the boundary until cancelled. */
        waitAfter: z.number().int().nonnegative().optional(),
        /** After this many conversations, holds memory until the thread runs out of it. */
        hoardAfter: z.number().int().nonnegative().optional(),
        /**
         * While a part is open and its first member is being parsed: exits the
         * thread, holds memory until it runs out, or blocks it until it is
         * terminated (X2, F17). `spin` first writes `spinning` in the staging folder.
         */
        whileReading: z.enum(['exit', 'hoard', 'spin']).optional(),
        /** The manifest checkpoint interval (X1, F8). */
        checkpoint: z
          .object({
            conversations: z.number().int().positive(),
            bytes: z.number().int().positive(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  }),
  output: importContract.output,
  progress: importContract.progress,
});

/** Whether the list cache was held before and after the hook, per task (X1, F16). */
export const listCacheLog: Array<{ name: string; held: boolean; after: boolean }> = [];

export const listCacheLogContract = defineContract({
  name: 'test-list-cache-log',
  input: none,
  output: z.array(z.object({ name: z.string(), held: z.boolean(), after: z.boolean() }).strict()),
  progress: z.never(),
});

/**
 * The continue build with injected faults (M15a): an `EIO` on the first
 * outline file or a storage probe that answers critical, and the build's
 * own live heap growth, read after a full collection at every progress call.
 */
export const testContinueBuildContract = defineContract({
  name: 'test-continue-build',
  long: true,
  input: continueBuildInputSchema.extend({
    faults: z
      .object({ eio: z.boolean().optional(), probe: z.enum(['critical']).optional() })
      .strict()
      .optional(),
  }),
  output: z.object({ liveBase: z.number(), liveGrowth: z.number(), messages: z.number() }).strict(),
  progress: continueBuildContract.progress,
});

export const TEST_TASKS: readonly HistoryTask[] = [
  defineTask({
    contract: testContinueBuildContract,
    run: async ({ faults, ...input }, context) => {
      const { buildContinue } = await import('../../src/history/continue/builder.js');
      const { nodeArchiveFs } = await import('../../src/history/files.js');
      // A full collection before each reading, so the numbers are what the
      // thread keeps alive, not garbage waiting for the collector. The
      // baseline is the thread with every module the build uses loaded.
      setFlagsFromString('--expose-gc');
      const collect = runInNewContext('gc') as () => void;
      const live = () => {
        collect();
        return getHeapStatistics().used_heap_size;
      };
      const liveBase = live();
      let livePeak = liveBase;
      const fs = {
        ...nodeArchiveFs,
        open: async (...args: Parameters<typeof nodeArchiveFs.open>) => {
          if (faults?.eio && String(args[0]).endsWith('OUTLINE.md')) {
            const error = new Error('injected EIO') as NodeJS.ErrnoException;
            error.code = 'EIO';
            throw error;
          }
          return nodeArchiveFs.open(...args);
        },
      };
      const result = await buildContinue(input, {
        fs,
        ...(faults?.probe ? { probe: async () => ({ level: 'critical' as const }) } : {}),
        cancelled: () => context.cancelled,
        progress: (value) => {
          livePeak = Math.max(livePeak, live());
          context.progress(value);
        },
      });
      return { liveBase, liveGrowth: livePeak - liveBase, messages: result.messages };
    },
  }),
  defineTask({ contract: listCacheLogContract, run: async () => [...listCacheLog] }),
  defineTask({
    contract: testImportContract,
    run: async ({ faults, ...input }, context) => {
      // Imported when first run, as the product's task does, so other test threads stay small.
      const { defaultImportDeps, runImport } = await import('../../src/history/import/run.js');
      const deps = defaultImportDeps();
      const f = faults ?? {};
      // The reader polls `cancelled` at the part's start, before its member's
      // stream opens and before each parsing piece: the third poll has the ZIP open.
      let polls = 0;
      let reading = true;
      const faulty = {
        get cancelled() {
          if (reading && f.whileReading && ++polls >= 3) {
            if (f.whileReading === 'exit') process.exit(9);
            if (f.whileReading === 'hoard') {
              const hoard: string[][] = [];
              for (;;) hoard.push(new Array<string>(1_000_000).fill(`x${hoard.length}`));
            }
            writeFileSync(join(input.staging, 'spinning'), '');
            for (;;) {
              // Blocks the thread: only a terminate ends it.
            }
          }
          return context.cancelled;
        },
        progress(value: Parameters<typeof context.progress>[0]) {
          if (value.phase !== 'reading') reading = false;
          context.progress(value);
        },
      };
      return runImport(input, faulty, {
        ...deps,
        ...(f.probe
          ? {
              probe: async () => {
                if (f.probe === 'throws') throw new Error('probe failed');
                return { level: f.probe === 'critical' ? ('critical' as const) : ('ok' as const) };
              },
            }
          : {}),
        ...(f.checkBytes !== undefined ? { checkBytes: f.checkBytes } : {}),
        ...(f.renderBytes !== undefined ? { renderBytes: f.renderBytes } : {}),
        ...(f.checkpoint !== undefined ? { checkpoint: f.checkpoint } : {}),
        afterConversation: async (done) => {
          if (f.exitAfter !== undefined && done >= f.exitAfter) process.exit(7);
          if (f.hoardAfter !== undefined && done >= f.hoardAfter) {
            const hoard: string[][] = [];
            for (;;) hoard.push(new Array<string>(1_000_000).fill(`x${hoard.length}`));
          }
          if (f.throwAfter !== undefined && done >= f.throwAfter) {
            throw new Error('a test import failed with text that must not cross the thread');
          }
          if (f.waitAfter !== undefined && done >= f.waitAfter) {
            // The runner drops progress sent within its interval of the last, so
            // the event that tells the test this boundary was reached is sent
            // once, after that interval. Cancellation arrives as a port message,
            // so the wait sleeps between checks rather than spinning a core.
            const since = performance.now();
            let sent = false;
            while (!context.cancelled) {
              if (!sent && performance.now() - since >= HISTORY_PROGRESS_INTERVAL_MS) {
                context.progress({ phase: 'writing', done, total: null, bytes: 0 });
                sent = true;
              }
              await sleep(20);
            }
          }
        },
      });
    },
  }),
  defineTask({ contract: threadIdContract, run: async () => historyWorkerId() }),
  defineTask({
    contract: sqliteSpinContract,
    run: async ({ rows }, context) => {
      const { default: Database } = await import('better-sqlite3');
      const db = new Database(':memory:');
      try {
        context.progress({ stage: 'started' });
        // Let the progress leave before the statement holds the thread.
        await sleep(20);
        const row = db
          .prepare(
            'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT count(*) AS n FROM c',
          )
          .get(rows) as { n: number };
        return row.n;
      } finally {
        db.close();
      }
    },
  }),
  defineTask({
    contract: limitsContract,
    run: async () => {
      let depth = 0;
      const down = (): void => {
        depth++;
        down();
      };
      try {
        down();
      } catch {
        // RangeError: the stack is full.
      }
      return { heapLimit: getHeapStatistics().heap_size_limit, depth, pid: process.pid };
    },
  }),
  defineTask({
    contract: lateBigReplyContract,
    run: async ({ bytes, waitMs }, context) => {
      context.progress({ stage: 'started' });
      await sleep(waitMs);
      return 'x'.repeat(bytes);
    },
  }),
  defineTask({ contract: echoContract, run: async ({ text }) => text }),
  defineTask({
    contract: throwContract,
    run: async () => {
      throw new Error('a task failed with text that must not cross the thread');
    },
  }),
  defineTask({
    contract: throwHoldingTimerContract,
    run: async () => {
      // Never cleared: only a terminate ends this thread.
      setInterval(() => {}, 60_000);
      throw new Error('a task failed while it held a timer');
    },
  }),
  defineTask({
    contract: exitContract,
    run: async () => {
      process.exit(3);
    },
  }),
  defineTask({
    contract: outOfMemoryContract,
    run: async () => {
      const hoard: string[][] = [];
      for (;;) hoard.push(new Array<string>(1_000_000).fill(`x${hoard.length}`));
    },
  }),
  defineTask({
    contract: spinContract,
    run: async ({ ms }) => {
      const end = performance.now() + ms;
      let spins = 0;
      while (performance.now() < end) spins++;
      return spins;
    },
  }),
  defineTask({ contract: bigReplyContract, run: async ({ bytes }) => 'x'.repeat(bytes) }),
  defineTask({
    contract: untilCancelledContract,
    run: async (_input, context) => {
      context.progress({ stage: 'started' });
      for (;;) {
        context.throwIfCancelled();
        await yieldNow();
      }
    },
  }),
  defineTask({
    contract: readExportContract,
    run: async (input, context) => {
      const opened: string[] = [];
      let maxHeld = 0;
      let spoolDuringFirst = -1;
      let spoolModes: number[] = [];
      let projects = 0;
      let memories = 0;
      const conversations: z.infer<typeof listed>[] = [];
      const report = await readExport(
        {
          parts: input.parts,
          spool: input.spool,
          ...(input.limits ? { limits: input.limits } : {}),
          cancelled: () => context.cancelled,
          openEntry: (zip, entry): Promise<Readable> => {
            opened.push(rawName(entry).toString('latin1'));
            return openEntry(zip, entry);
          },
          hold: (bytes) => {
            if (bytes > maxHeld) maxHeld = bytes;
          },
        },
        {
          async conversation(item) {
            if (spoolDuringFirst < 0) {
              const names = readdirSync(input.spool);
              spoolDuringFirst = names.length;
              spoolModes = names.map((name) => statSync(join(input.spool, name)).mode & 0o777);
            }
            if (input.throwAfter !== undefined && conversations.length >= input.throwAfter) {
              throw new HistoryError('history_import_unreadable');
            }
            const digest = await digestMessages(item.conversation.messages());
            conversations.push({
              part: item.part,
              index: item.index,
              uuid: item.uuid,
              messages: digest.count,
              digest: digest.digest(),
              header: Object.keys(item.conversation.header).sort(),
            });
            context.progress({ conversations: conversations.length });
            if (input.waitAfter !== undefined && conversations.length >= input.waitAfter) {
              while (!context.cancelled) await yieldNow();
            }
          },
          async project() {
            projects++;
          },
          async memories() {
            memories++;
          },
        },
      );
      return {
        report,
        opened,
        maxHeld,
        conversations,
        projects,
        memories,
        spoolDuringFirst,
        spoolModes,
      };
    },
  }),
];
