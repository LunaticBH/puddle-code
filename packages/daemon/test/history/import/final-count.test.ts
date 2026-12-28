/**
 * The final count of an import (memory and history M5). The worker's progress
 * is coalesced and its last event may be dropped (worker contract), so a
 * finished import takes its `done` from the worker's summary, as a report read
 * after a restart already does. A stand-in worker drops the final progress
 * event here. No worker process starts and nothing touches the real home.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArchiveCounts } from '../../../src/history/archive/report.js';
import type { ImportProgress, ImportSummary } from '../../../src/history/import/run.js';
import type { HistoryWorkers } from '../../../src/history/worker/pool.js';
import { exportZip } from '../../helpers/claude-export.js';
import { chat } from '../../helpers/history-archive.js';
import { importWorld, multipart, P1, type ImportWorld } from '../../helpers/history-imports.js';

const worlds: ImportWorld[] = [];
const scratch: string[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) {
    await world.imports.close();
    world.dispose();
  }
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A worker that reports `reported` chats written and then ends with `summary`. */
function standIn(reported: number, total: number, summary: ImportSummary): HistoryWorkers {
  const workers = {
    run: async (
      _profile: string,
      _contract: unknown,
      _input: unknown,
      options: { onProgress?: (progress: ImportProgress) => void } = {},
    ) => {
      options.onProgress?.({ phase: 'reading', done: 0, total: null, bytes: 0 });
      for (let done = 1; done <= reported; done++) {
        options.onProgress?.({ phase: 'writing', done, total, bytes: done * 100 });
      }
      // The 'finishing' event with the final count is the one dropped here.
      return summary;
    },
    drainProfile: async () => {},
    drain: async () => {},
  };
  return workers as unknown as HistoryWorkers;
}

function summaryOf(status: ImportSummary['status'], counts: ArchiveCounts): ImportSummary {
  return { status, counts, chats: 0, bytes: 1234, manifestRebuilt: false, reportWritten: true };
}

/** A small real export, since the upload checks its parts before the worker runs. */
async function body(): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-history-final-'));
  scratch.push(dir);
  const file = join(dir, 'export.zip');
  await exportZip(file, { conversations: [chat(1)] });
  return multipart('3', [['export.zip', readFileSync(file)]]);
}

describe('a finished import', () => {
  it("takes done from the worker's summary when the last progress event was dropped", async () => {
    const counts = { new: 4, unchanged: 1, rerendered: 1, replaced: 1, superseded: 1, skipped: 2 };
    const world = importWorld(standIn(7, 10, summaryOf('completed', counts)));
    worlds.push(world);
    const response = await world.post(await body());
    expect(response.status).toBe(202);
    const { id } = (await response.json()) as { id: string };
    const final = await world.final(id);
    expect(final.import).toMatchObject({ state: 'completed', done: 10, total: 10, bytes: 1234 });
    expect(world.imports.list(P1).last).toMatchObject({ id, done: 10 });
    expect((await world.imports.get(P1, id)).import.done).toBe(10);
  });

  it('counts a cancelled import by what its summary says it handled', async () => {
    const counts = { new: 3, unchanged: 0, rerendered: 0, replaced: 0, superseded: 0, skipped: 0 };
    const world = importWorld(standIn(2, 10, summaryOf('cancelled', counts)));
    worlds.push(world);
    const response = await world.post(await body());
    const { id } = (await response.json()) as { id: string };
    const final = await world.final(id);
    expect(final.import).toMatchObject({ state: 'cancelled', done: 3 });
  });
});
