import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HistoryError } from '../../../src/history/errors.js';
import { CONTINUE_BUILD_HEAP_MB } from '../../../src/history/continue/limits.js';
import { readContinueSource } from '../../../src/history/continue/source.js';
import {
  continueBuildContract,
  continueEstimateContract,
} from '../../../src/history/worker/tasks/continue-contracts.js';
import { archiveWorld, PROFILE, type ArchiveWorld } from '../../helpers/history-archive.js';
import { assistant, human, textBlock, uuidFor } from '../../helpers/claude-export.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { startHistoryWorker } from '../../helpers/history-worker-start.js';
import { testContinueBuildContract } from '../../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';
import {
  BUILT_AT,
  buildFolder,
  chatOf,
  GUIDE_SEED,
  INDEX_HEADER,
  mixedMessage,
  readText,
} from '../../helpers/history-continue.js';

const harness = historyWorkerHarness();
const ROWS = 300_000;
/** Old generation for the modules every history task loads, beside the build's own. */
const MODULE_ALLOWANCE_MB = 64;

describe('the continue build in the history worker', () => {
  let world: ArchiveWorld;
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  beforeAll(async () => {
    world = archiveWorld();
    const many = [];
    for (let i = 0; i < 3000; i++) many.push(mixedMessage(40, i));
    const big = `${'Paragraph text '.repeat(6)}\n\n`.repeat(56_000);
    await world.importExport({
      conversations: [
        chatOf(40, many),
        chatOf(41, [
          human(4_100_000, [textBlock('start')]),
          assistant(4_100_001, [textBlock(big)]),
        ]),
        chatOf(42, [human(4_200_000, [textBlock('a small chat')])]),
      ],
    });
    // 300,000 link rows spliced into a chat with no artifacts.
    const path = world.chatPath(42);
    const text = readFileSync(path, 'utf8');
    const rows = [
      '| # | Kind | Type | Title | Link | First mentioned | Local copy |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (let n = 1; n <= ROWS; n++) {
      rows.push(
        `| ${n} | app artifact | unknown |  | https://claude.ai/artifact/r${n} | message 1 |  |`,
      );
    }
    writeFileSync(
      path,
      text
        .replace('No artifacts or claude.ai links were found in this chat.', rows.join('\n'))
        .replace(/^artifacts: 0$/m, `artifacts: ${ROWS}`),
    );
  }, 240_000);
  afterAll(() => {
    for (const folder of folders) folder.dispose();
    world?.dispose();
  });

  const tracked = () => {
    const folder = buildFolder();
    folders.push(folder);
    return folder.folder;
  };
  const input = (n: number, folder: string) => ({
    source: { profilesDir: world.profilesDir, profile: PROFILE, uuid: uuidFor(n) },
    folder,
    seedFiles: [GUIDE_SEED],
    artifactIndexHeader: INDEX_HEADER,
    now: BUILT_AT,
  });

  // The worker's modules alone keep about 59 MiB alive: the shared protocol
  // package's schemas and assets, which every history task loads. So the
  // thread gets `CONTINUE_BUILD_HEAP_MB` for the build on top of a module
  // allowance of the same size, and the build's own live growth, measured
  // after a full collection at every checkpoint, must stay within
  // `CONTINUE_BUILD_HEAP_MB` (a deviation recorded in the roadmap).
  for (const [name, n] of [
    ['a 5 MiB message', 41],
    ['3,000 messages', 40],
    ['a 300,000-row table', 42],
  ] as const) {
    it(`builds ${name} within ${CONTINUE_BUILD_HEAP_MB} MB of its own heap, the loop kept free`, async (context) => {
      const pool = harness.pool({
        resourceLimits: {
          maxOldGenerationSizeMb: CONTINUE_BUILD_HEAP_MB + MODULE_ALLOWANCE_MB,
          maxYoungGenerationSizeMb: 8,
        },
      });
      const folder = buildFolder();
      folders.push(folder);
      // The worker starts before the window: its one-off start is gated by
      // its own case in `worker/stop.test.ts`, not by this build's gate.
      const worker = await startHistoryWorker(pool, PROFILE);
      const started = performance.now();
      const { result, verdict } = await gateLoopDelay(() =>
        pool.run(PROFILE, testContinueBuildContract, input(n, folder.folder)),
      );
      const ms = Math.round(performance.now() - started);
      await worker.expectSameWorker();
      const mib = (bytes: number) => (bytes / 2 ** 20).toFixed(1);
      // Numbers for the acceptance record.
      console.log(
        `continue build ${name}: ${ms} ms, modules ${mib(result.liveBase)} MiB, build growth ${mib(result.liveGrowth)} MiB; ${verdict.summary}`,
      );
      expect(result.liveGrowth).toBeLessThan(CONTINUE_BUILD_HEAP_MB * 2 ** 20);
      expect((await readContinueSource(folder.folder)).state).toBe('whole');
      if (n === 42) {
        expect(readText(folder.folder, 'history/OUTLINE.md')).toContain('Artifacts: not listed.');
        expect(readText(folder.folder, 'history/OUTLINE.md')).toContain(
          'because the chat has more than 262144 of them',
        );
      }
      expectLoopDelayGate(verdict, (note) => context.skip(note));
    }, 600_000);
  }

  it('brings the typed errors across the thread whole, and keeps the thread', async () => {
    const pool = harness.pool();
    const folder = buildFolder();
    folders.push(folder);
    const fault = await pool
      .run(PROFILE, testContinueBuildContract, {
        ...input(42, folder.folder),
        faults: { eio: true },
      })
      .catch((error: unknown) => error);
    expect(fault).toBeInstanceOf(HistoryError);
    expect((fault as HistoryError).code).toBe('history_unavailable');
    expect((fault as HistoryError).details).toEqual({ reason: 'io' });
    const again = await pool
      .run(PROFILE, continueBuildContract, input(42, folder.folder))
      .catch((e: unknown) => e);
    expect((again as HistoryError).code).toBe('history_continue_exists');
    const seed = await pool
      .run(PROFILE, continueBuildContract, {
        ...input(42, tracked()),
        seedFiles: [GUIDE_SEED, { path: 'HANDOFF.md', text: 'x' }],
      })
      .catch((e: unknown) => e);
    expect((seed as HistoryError).details).toEqual({ part: 2, reason: 'seed_owned' });
    const controller = new AbortController();
    const cancelled = pool
      .run(PROFILE, continueBuildContract, input(41, tracked()), {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      })
      .catch((e: unknown) => e);
    expect(((await cancelled) as HistoryError).code).toBe('history_continue_cancelled');
    const full = await pool
      .run(PROFILE, testContinueBuildContract, {
        ...input(41, tracked()),
        faults: { probe: 'critical' },
      })
      .catch((e: unknown) => e);
    expect((full as HistoryError).code).toBe('history_continue_storage_full');
    const estimate = await pool.run(PROFILE, continueEstimateContract, input(40, '').source);
    expect(estimate.complete).toBe(true);
  }, 300_000);
});
