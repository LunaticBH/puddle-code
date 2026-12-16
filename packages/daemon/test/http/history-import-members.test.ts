/**
 * What the export reader met, in the public report (X2, F2), through the
 * import route and a real history worker built from source: a member cut
 * inside its data, a `conversations.json` of the wrong shape, an entry failing
 * its checksum and a valid ZIP with no `conversations.json`. An import that
 * read no conversation at all ends `failed` with `history_import_unreadable`,
 * while a whole, empty `conversations.json` still completes. Every export here
 * is synthetic.
 */
import { createWriteStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { historyImportResponseSchema, historyImportSchema } from '@puddle/shared';
import { chat } from '../helpers/history-archive.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import { importWorld, multipart, P1, type ImportWorld } from '../helpers/history-imports.js';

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

/** A ZIP of `members`, each stored uncompressed so a test can change its bytes. */
async function zipOf(members: Record<string, string>): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-history-members-'));
  scratch.push(dir);
  const path = join(dir, 'export.zip');
  const zip = new ZipFile();
  for (const [name, text] of Object.entries(members)) {
    zip.addBuffer(Buffer.from(text, 'utf8'), name, { compress: false });
  }
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(path);
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.outputStream.on('error', reject).pipe(out);
  });
  return readFileSync(path);
}

async function imported(body: Buffer) {
  const w = importWorld(harness.pool(), { product: true });
  worlds.push(w);
  const response = await w.post(multipart('3', [['a.zip', body]]));
  expect(response.status).toBe(202);
  const started = historyImportSchema.parse(await response.json());
  const final = await w.final(started.id);
  const one = historyImportResponseSchema.parse(
    await (await w.app.request(`/api/profiles/${P1}/history/imports/${started.id}`)).json(),
  );
  expect(w.staging()).toEqual([]);
  return { final: final.import, report: one.report };
}

const three = JSON.stringify([chat(1), chat(2), chat(3)]);

describe('what the reader met (X2, F2)', () => {
  it('reports a member cut inside its data, with the conversations read before the cut', async () => {
    // Cut inside the second conversation's data.
    const cut = three.slice(0, three.indexOf(JSON.stringify(chat(2))) + 40);
    const { final, report } = await imported(await zipOf({ 'conversations.json': cut }));
    expect(final).toMatchObject({ state: 'completed', error: null });
    expect(report?.counts.new).toBe(1);
    expect(report?.members).toEqual({
      conversations_read: 1,
      ended_early: [{ part: 1, member: 'conversations.json', items: 1 }],
      wrong_shape: [],
      unopened: 0,
      omitted: 0,
    });
  });

  it('fails an import whose conversations.json is an object, naming the member', async () => {
    const { final, report } = await imported(
      await zipOf({ 'conversations.json': JSON.stringify({ conversations: [chat(1)] }) }),
    );
    expect(final).toMatchObject({ state: 'failed', error: 'history_import_unreadable' });
    expect(report).toMatchObject({ state: 'failed', error: 'history_import_unreadable' });
    expect(report?.members).toEqual({
      conversations_read: 0,
      ended_early: [],
      wrong_shape: [{ part: 1, member: 'conversations.json' }],
      unopened: 0,
      omitted: 0,
    });
  });

  it('reports an entry failing its checksum as ended early', async () => {
    const body = await zipOf({ 'conversations.json': three });
    // One byte of a title, inside the stored data: the JSON still parses and only the CRC fails.
    const at = body.indexOf(Buffer.from('"name"'));
    expect(at).toBeGreaterThan(0);
    body[at + 9] = body[at + 9]! ^ 0x01;
    const { final, report } = await imported(body);
    // The check ends at the member's end, after its conversations were read:
    // they are kept, as a cut member's are, and the report names the member.
    expect(final).toMatchObject({ state: 'completed', error: null });
    expect(report?.members).toEqual({
      conversations_read: 3,
      ended_early: [{ part: 1, member: 'conversations.json', items: 3 }],
      wrong_shape: [],
      unopened: 0,
      omitted: 0,
    });
  });

  it('fails a valid ZIP with no conversations.json', async () => {
    const { final, report } = await imported(await zipOf({ 'projects.json': '[]' }));
    expect(final).toMatchObject({ state: 'failed', error: 'history_import_unreadable' });
    expect(report?.members).toEqual({
      conversations_read: 0,
      ended_early: [],
      wrong_shape: [],
      unopened: 0,
      omitted: 0,
    });
  });

  it('completes an export whose conversations.json is whole and empty', async () => {
    const { final, report } = await imported(await zipOf({ 'conversations.json': '[]' }));
    expect(final).toMatchObject({ state: 'completed', error: null });
    expect(report?.members.conversations_read).toBe(0);
    expect(report?.counts.new).toBe(0);
  });
});
