/**
 * The import routes (memory and history M5, application 28.77) through a real
 * history worker built from source: a synthetic export imports through the
 * route, the staging folder is gone after every ending, a pause during an
 * upload releases admission, and nothing the owner wrote or a host path
 * reaches a reply or an event. Every export here is synthetic.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  historyImportResponseSchema,
  historyImportSchema,
  historyImportsResponseSchema,
} from '@puddle/shared';
import { readManifest } from '../../src/history/archive/manifest.js';
import { nodeArchiveFs } from '../../src/history/files.js';
import { historyPaths } from '../../src/history/paths.js';
import { exportZip, uuidFor, type ExportZipContents } from '../helpers/claude-export.js';
import { chat } from '../helpers/history-archive.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import {
  fieldHead,
  fileHead,
  importWorld,
  multipart,
  P1,
  streamedBody,
  type ImportWorld,
} from '../helpers/history-imports.js';

const harness = historyWorkerHarness();
const worlds: ImportWorld[] = [];
const scratch: string[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) {
    await world.imports.close();
    world.dispose();
  }
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world(options: Parameters<typeof importWorld>[1] = {}): ImportWorld {
  const made = importWorld(harness.pool(), options);
  worlds.push(made);
  return made;
}

async function zip(contents: ExportZipContents): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-history-zip-'));
  scratch.push(dir);
  const path = join(dir, 'export.zip');
  await exportZip(path, contents);
  return readFileSync(path);
}

const chats = (n: number) => ({ conversations: Array.from({ length: n }, (_, i) => chat(i + 1)) });

describe('an import through the route', () => {
  it('stages, answers 202, sends progress, the final state and history-changed, and keeps the report', async () => {
    const w = world({ product: true });
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const response = await w.post(multipart('3', [['TITLE-MARKER.zip', await zip(chats(3))]]));
      expect(response.status).toBe(202);
      const started = historyImportSchema.parse(await response.json());
      expect(started).toMatchObject({ profile_id: P1, account_id: 3, state: 'running' });
      const final = await w.final(started.id);
      expect(final.import).toMatchObject({ state: 'completed', phase: null, error: null });
      expect(w.events.filter((e) => e.t === 'history-changed')).toEqual([
        { t: 'history-changed', profile_id: P1 },
      ]);
      expect(w.events[0]).toMatchObject({ t: 'history-import', import: { id: started.id } });
      expect(w.staging()).toEqual([]);

      const one = historyImportResponseSchema.parse(
        await (await w.app.request(`/api/profiles/${P1}/history/imports/${started.id}`)).json(),
      );
      expect(one.report).toMatchObject({ id: started.id, state: 'completed', chats: 3 });
      expect(one.report?.counts.new).toBe(3);
      const list = historyImportsResponseSchema.parse(
        await (await w.app.request(`/api/profiles/${P1}/history/imports`)).json(),
      );
      expect(list).toEqual({ running: null, last: final.import });

      // The chosen account is stored with the archive.
      const paths = historyPaths(w.profilesDir, P1);
      const manifest = await readManifest(nodeArchiveFs, join(paths.claudeApp, 'manifest.jsonl'));
      expect(manifest.state).toBe('ok');
      if (manifest.state === 'ok') {
        expect(manifest.entries.get(uuidFor(1))?.account).toEqual({
          id: 3,
          label: 'Account three',
        });
      }
      expect(readFileSync(join(paths.conversations, `${uuidFor(2)}.md`), 'utf8')).toContain(
        'TEXT-MARKER',
      );

      // Nothing the owner wrote, nor a host path, in any reply, event or log line.
      const seen = JSON.stringify([started, final, one, list, w.events]);
      for (const marker of ['TITLE-MARKER', 'TEXT-MARKER', w.profilesDir, tmpdir()]) {
        expect(seen).not.toContain(marker);
      }
      const logged = JSON.stringify([...logs.mock.calls, ...warns.mock.calls]);
      for (const marker of ['TITLE-MARKER', 'TEXT-MARKER', w.profilesDir]) {
        expect(logged).not.toContain(marker);
      }
    } finally {
      logs.mockRestore();
      warns.mockRestore();
    }
  });

  it('removes the staging after a failed import and after a cancel, and DELETE is idempotent', async () => {
    const failing = world({ faults: { throwAfter: 1 } });
    const response = await failing.post(multipart('3', [['a.zip', await zip(chats(2))]]));
    const { id } = historyImportSchema.parse(await response.json());
    expect((await failing.final(id)).import).toMatchObject({
      state: 'failed',
      error: 'history_import_failed',
    });
    expect(failing.staging()).toEqual([]);

    const waiting = world({ faults: { waitAfter: 1 } });
    const started = historyImportSchema.parse(
      await (await waiting.post(multipart('3', [['a.zip', await zip(chats(3))]]))).json(),
    );
    // A second import while one runs is refused.
    const second = await waiting.post(multipart('3', [['b.zip', await zip(chats(1))]]));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: { code: 'history_import_running' } });
    const cancel = () =>
      waiting.app.request(`/api/profiles/${P1}/history/imports/${started.id}`, {
        method: 'DELETE',
      });
    expect((await cancel()).status).toBe(204);
    expect((await waiting.final(started.id)).import.state).toBe('cancelled');
    expect((await cancel()).status).toBe(204);
    expect(waiting.staging()).toEqual([]);
    const bad = await waiting.app.request(`/api/profiles/${P1}/history/imports/..%2Fx`);
    expect(bad.status).toBe(400);
    const unknown = await waiting.app.request(
      `/api/profiles/${P1}/history/imports/0123456789abcdef`,
    );
    expect(unknown.status).toBe(404);
  });

  it('removes a staging folder a crash left at the next import start', async () => {
    const w = world({ product: true });
    const left = join(historyPaths(w.profilesDir, P1).imports, 'feedfacefeedface');
    mkdirSync(join(left, 'spool'), { recursive: true });
    writeFileSync(join(left, 'part-1.zip'), 'left');
    const response = await w.post(multipart('3', [['a.zip', await zip(chats(1))]]));
    const { id } = historyImportSchema.parse(await response.json());
    await w.final(id);
    expect(w.staging()).toEqual([]);
  });
});

describe('an upload that ends early', () => {
  it('discards its staging and releases admission when the client disconnects', async () => {
    const w = world();
    const head = fieldHead('account_id', '3') + fileHead('a.zip');
    const { body, length } = streamedBody(head, 64 * 1024 * 1024, {
      first: Buffer.from('PK\u0003\u0004'),
      stall: true,
    });
    const client = new AbortController();
    const pending = w.post(body, { signal: client.signal, length });
    await vi.waitFor(() => expect(w.staging()).toHaveLength(1));
    client.abort();
    await pending.catch(() => undefined);
    await vi.waitFor(() => expect(w.staging()).toEqual([]));
    expect(w.imports.busy(P1)).toBe(false);
    const drained = w.admission.pause();
    await drained.drain(1_000);
    drained.release();
  });

  it('ends at a host pause: 503, staging gone, admission drained, new uploads refused until release', async () => {
    const w = world();
    const head = fieldHead('account_id', '3') + fileHead('a.zip');
    const { body, length } = streamedBody(head, 64 * 1024 * 1024, {
      first: Buffer.from('PK\u0003\u0004'),
      stall: true,
    });
    const pending = w.post(body, { length });
    await vi.waitFor(() => expect(w.staging()).toHaveLength(1));
    // As daemonUpdatePause's first phase: every participant pauses, then all drain.
    const history = w.imports.pause();
    const admission = w.admission.pause();
    const started = performance.now();
    await Promise.all([history.drain(30_000), admission.drain(30_000)]);
    // The drain resolved on its own, long before its deadline.
    expect(performance.now() - started).toBeLessThan(10_000);
    const reply = await pending;
    expect(reply.status).toBe(503);
    expect(await reply.json()).toMatchObject({ error: { code: 'host_maintenance' } });
    expect(w.staging()).toEqual([]);
    admission.release();
    const refused = await w.post(multipart('3', [['a.zip', await zip(chats(1))]]));
    expect(refused.status).toBe(503);
    history.release();
    const accepted = await w.post(multipart('3', [['a.zip', await zip(chats(1))]]));
    expect(accepted.status).toBe(202);
    await w.final(historyImportSchema.parse(await accepted.json()).id);
  });

  it('answers 507 before reading a byte when the declared length does not fit', async () => {
    const w = world({ freeBytes: async () => 1024 * 1024 });
    const { body, pulled } = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), 1024, {
      first: Buffer.from('PK\u0003\u0004'),
    });
    const reply = await w.post(body, { length: 8 * 1024 * 1024 });
    expect(reply.status).toBe(507);
    expect(await reply.json()).toMatchObject({ error: { code: 'storage_full' } });
    // Only the first pull, the form's head, ever left the client.
    expect(pulled.bytes).toBeLessThan(1024);
    expect(w.staging()).toEqual([]);
  });

  it('answers 409 history_continue_running before reading a byte while a continue of the profile runs (M16c)', async () => {
    const asked: string[] = [];
    const w = world({
      coordinator: {
        continueRunning: (profile) => {
          asked.push(profile);
          return true;
        },
      },
    });
    const { body, pulled } = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), 1024, {
      first: Buffer.from('PK\u0003\u0004'),
    });
    const reply = await w.post(body, { length: 1024 * 1024 });
    expect(reply.status).toBe(409);
    expect(await reply.json()).toEqual({
      error: {
        code: 'history_continue_running',
        message: 'A continue of this profile is running',
      },
    });
    expect(asked).toEqual([P1]);
    expect(pulled.bytes).toBeLessThan(1024);
    expect(w.staging()).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
  });

  it('stops a running import at a pause and removes its staging', async () => {
    const w = world({ faults: { waitAfter: 1 } });
    const started = historyImportSchema.parse(
      await (await w.post(multipart('3', [['a.zip', await zip(chats(3))]]))).json(),
    );
    const hold = w.imports.pause();
    await hold.drain(30_000);
    expect((await w.final(started.id)).import.state).toBe('cancelled');
    expect(w.staging()).toEqual([]);
    hold.release();
  });
});

describe('the upload form and its limits', () => {
  const MiB = 1024 * 1024;

  it('refuses a ninth part with 413 and removes the staging', async () => {
    const w = world();
    const part = await zip(chats(1));
    const reply = await w.post(
      multipart(
        '3',
        Array.from({ length: 9 }, (_, i) => [`p${i}.zip`, part] as [string, Buffer]),
      ),
    );
    expect(reply.status).toBe(413);
    expect(await reply.json()).toMatchObject({
      error: { code: 'history_import_too_large', details: { limit: 'parts' } },
    });
    expect(w.staging()).toEqual([]);
    expect(w.imports.busy(P1)).toBe(false);
  });

  it('answers 413 as a part passes its cap, without reading the rest of the body', async () => {
    const w = world({ limits: { partBytes: MiB } });
    const { body, pulled, length } = streamedBody(
      fieldHead('account_id', '3') + fileHead('a.zip'),
      64 * MiB,
      {
        first: Buffer.from('PK\u0003\u0004'),
      },
    );
    const reply = await w.post(body, { length });
    expect(reply.status).toBe(413);
    expect(await reply.json()).toMatchObject({
      error: { code: 'history_import_too_large', details: { limit: 'partBytes' } },
    });
    expect(pulled.bytes).toBeLessThan(8 * MiB);
    expect(w.staging()).toEqual([]);
  });

  it('answers 413 as the body passes the total cap, and at once for a declared length past it', async () => {
    const w = world({ limits: { totalBytes: 2 * MiB } });
    const { body, pulled } = streamedBody(
      fieldHead('account_id', '3') + fileHead('a.zip'),
      64 * MiB,
      {
        first: Buffer.from('PK\u0003\u0004'),
      },
    );
    // In process the declared length can understate the body, as no HTTP framing checks it:
    // the cap still holds as the bytes pass.
    const reply = await w.post(body, { length: MiB });
    expect(reply.status).toBe(413);
    expect(await reply.json()).toMatchObject({ error: { details: { limit: 'totalBytes' } } });
    expect(pulled.bytes).toBeLessThan(8 * MiB);
    expect(w.staging()).toEqual([]);

    const declared = streamedBody(fieldHead('account_id', '3') + fileHead('a.zip'), 1024);
    const early = await w.post(declared.body, { length: 3 * MiB });
    expect(early.status).toBe(413);
    expect(declared.pulled.bytes).toBeLessThan(1024);
  });

  it('answers 400 history_import_not_zip from the first bytes of a part', async () => {
    const w = world();
    const { body, pulled, length } = streamedBody(
      fieldHead('account_id', '3') + fileHead('a.zip'),
      64 * MiB,
      {
        first: Buffer.from('NOTZ'),
      },
    );
    const reply = await w.post(body, { length });
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({ error: { code: 'history_import_not_zip' } });
    expect(pulled.bytes).toBeLessThan(8 * MiB);
    expect(w.staging()).toEqual([]);
  });

  it('names parts part-<n>.zip whatever the browser sent, mode 0600', async () => {
    const w = world({ faults: { waitAfter: 1 } });
    const started = historyImportSchema.parse(
      await (
        await w.post(
          multipart('3', [
            ['..\\x.zip', await zip(chats(2))],
            [`${'n'.repeat(300)}.zip`, await zip(chats(1))],
          ]),
        )
      ).json(),
    );
    const dir = join(historyPaths(w.profilesDir, P1).imports, started.id);
    const names = readdirSync(dir)
      .filter((name) => name.endsWith('.zip'))
      .sort();
    expect(names).toEqual(['part-1.zip', 'part-2.zip']);
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'part-1.zip')).mode & 0o777).toBe(0o600);
    }
    expect(readdirSync(historyPaths(w.profilesDir, P1).imports)).toEqual([started.id]);
    w.imports.cancel(P1, started.id);
    await w.final(started.id);
    expect(w.staging()).toEqual([]);
  });

  it('requires an account of this profile before any part, and writes nothing otherwise', async () => {
    const w = world();
    const part = await zip(chats(1));
    const cases: Array<[string | null, string]> = [
      [null, 'account_required'],
      ['4', 'invalid_account'],
      ['99', 'invalid_account'],
      ['3x', 'invalid_account'],
    ];
    for (const [account, code] of cases) {
      const reply = await w.post(multipart(account, [['a.zip', part]]));
      expect(reply.status).toBe(400);
      expect(await reply.json()).toMatchObject({ error: { code } });
      expect(w.staging()).toEqual([]);
    }
    expect(w.imports.busy(P1)).toBe(false);
  });
});
