/**
 * Ending an import inside a large conversation (X2, F18 and F19). The store's
 * render and artifact writes poll cancellation, so a pause, a shutdown, a
 * cancel and a profile deletion stop inside a conversation instead of at its
 * end: the temp file goes and the chat is simply not written. Profile
 * deletion starts the worker's drain at once, so the terminate deadline bounds
 * it even when a task ignores cancellation. Every export here is synthetic.
 */
import { createWriteStream, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { historyPaths } from '../../../src/history/paths.js';
import { HistoryImportService } from '../../../src/history/import/service.js';
import { HISTORY_DRAIN_TERMINATE_MS } from '../../../src/history/worker/host.js';
import { chat } from '../../helpers/history-archive.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { importWorld, multipart, P1, type ImportWorld } from '../../helpers/history-imports.js';
import { exportZip, uuidFor } from '../../helpers/claude-export.js';

const harness = historyWorkerHarness();
const PROFILE = 'a1b2c3d4e5';
const MIB = 1024 * 1024;
/** The roadmap's large conversation. */
const LARGE_MIB = 200;

const dirs: string[] = [];
const services: HistoryImportService[] = [];
const worlds: ImportWorld[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.drain();
  for (const world of worlds.splice(0)) {
    await world.imports.close();
    world.dispose();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const timeAt = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();

/** Streams one conversation of about `mib` MiB into a ZIP at `path`, never holding more than a piece. */
async function largeExport(path: string, mib: number): Promise<void> {
  const messageMib = 4;
  const messages = Math.max(1, Math.round(mib / messageMib));
  const piece = 'thinking about the problem `step` and "quotes" \\ and a\nnewline. '.repeat(1024);
  const pieceJson = JSON.stringify(piece).slice(1, -1);
  const piecesPerMessage = Math.ceil((messageMib * MIB) / Buffer.byteLength(piece));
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
  const zip = new ZipFile();
  zip.addReadStream(Readable.from(generate()), 'conversations.json');
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(path);
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.outputStream.on('error', reject).pipe(out);
  });
}

describe('a pause inside a large conversation', () => {
  it(`settles well under the deadline while a ${LARGE_MIB} MiB conversation is written, with nothing half written`, async () => {
    const profilesDir = mkdtempSync(join(tmpdir(), 'puddle-history-drain-'));
    dirs.push(profilesDir);
    const service = new HistoryImportService({
      workers: harness.pool({ entry: harness.product }),
      profilesDir,
      admission: async () => {},
    });
    services.push(service);
    const staged = await service.createStaging(PROFILE);
    const part = join(staged.dir, 'part-1.zip');
    await largeExport(part, LARGE_MIB);
    const done = service.run(PROFILE, staged.id, { parts: [part], account: null });
    const paths = historyPaths(profilesDir, PROFILE);
    const rendering = () => {
      try {
        return readdirSync(paths.conversations).some((name) => name.startsWith('.puddle-tmp-'));
      } catch {
        return false;
      }
    };
    // The chat's temp file appears once its render has started.
    await vi.waitFor(() => expect(rendering()).toBe(true), { timeout: 120_000, interval: 50 });
    const started = performance.now();
    await service.drain();
    const ms = performance.now() - started;
    console.log(`drain inside a ${LARGE_MIB} MiB render took ${ms.toFixed(0)} ms`);
    const end = await done;
    expect(end).toMatchObject({ status: 'cancelled', stagingRemoved: true });
    expect(end.summary?.counts.new).toBe(0);
    expect(ms).toBeLessThan(HISTORY_DRAIN_TERMINATE_MS / 4);
    expect(readdirSync(paths.imports)).toEqual([]);
    // No temp file, and the chat being written is not written: the next import writes it.
    expect(readdirSync(paths.conversations)).toEqual([]);
  }, 240_000);
});

describe('profile deletion during an import that ignores cancellation', () => {
  it(
    'drains the worker at once, so the terminate deadline bounds it',
    { timeout: 20_000 },
    async () => {
      const world = importWorld(harness.pool({ drainMs: 200 }), {
        faults: { whileReading: 'spin' },
      });
      worlds.push(world);
      const dir = mkdtempSync(join(tmpdir(), 'puddle-history-drain-zip-'));
      dirs.push(dir);
      const zipPath = join(dir, 'export.zip');
      await exportZip(zipPath, { conversations: [chat(1), chat(2)] });
      const reply = await world.post(multipart('3', [['a.zip', readFileSync(zipPath)]]));
      expect(reply.status).toBe(202);
      // Only a precondition. A cold worker process start plus reading the zip can take longer
      // than vitest's default second on Windows. The drain bound below stays as strict.
      await vi.waitFor(
        () => {
          const [id] = world.staging();
          expect(
            id && readdirSync(join(historyPaths(world.profilesDir, P1).imports, id)),
          ).toContain('spinning');
        },
        { timeout: 10_000, interval: 10 },
      );
      const steps: string[] = [];
      const release = await world.imports.endProfile(P1, (step) => steps.push(step));
      expect(steps).toEqual(['import-ended', 'worker-drained']);
      expect(world.staging()).toEqual([]);
      expect(world.imports.busy(P1)).toBe(false);
      release();
    },
  );
});
