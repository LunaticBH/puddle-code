/**
 * The archive store under failure (memory and history M4, roadmap D10 and
 * section 4.2): a failure at each superseding step, a newer or corrupt
 * manifest, a storage stop from the probe or from ENOSPC, linked folders,
 * crash temporaries, busy renames on win32, and the render cap. In every case
 * nothing the owner had is lost and no temp file stays.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../../../src/history/archive/manifest.js';
import { HistoryError } from '../../../src/history/errors.js';
import { nodeArchiveFs, RENAME_RETRY_DELAYS_MS } from '../../../src/history/files.js';
import {
  artifactToolUse,
  assistant,
  human,
  textBlock,
  uuidFor,
} from '../../helpers/claude-export.js';
import {
  archiveWorld,
  chat,
  codeError,
  DAY,
  hookedFs,
  noWaitRetry,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';

let world: ArchiveWorld | undefined;
const extra: string[] = [];
afterEach(() => {
  world?.dispose();
  world = undefined;
  for (const dir of extra.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temps = (w: ArchiveWorld) => w.tree().filter((path) => /\.puddle-(tmp|aside)-/.test(path));

/** A rename onto a chat file, not onto `INDEX.md`. */
const isChat = (path: unknown) =>
  String(path).includes('conversations') && String(path).endsWith('.md');

const edited = (n: number, tag: string) => chat(n, { text: (i) => `TEXT-MARKER ${tag} ${i}` });

/** A chat file's temp, opened for writing. */
const isChatsTemp = (path: unknown) =>
  String(path).includes('conversations') && String(path).includes('.puddle-tmp-');

/** Chat 1 with one recovered artifact whose body is `body`. */
const withArtifact = (body: string) => ({
  uuid: uuidFor(1),
  name: 'TITLE-MARKER',
  created_at: '2026-03-03T10:00:00.000Z',
  updated_at: '2026-03-03T10:01:00.000Z',
  chat_messages: [
    human(1000, [textBlock('TEXT-MARKER ask')]),
    assistant(1001, [
      artifactToolUse('create', { id: 'a1', title: 'notes', type: 'text/plain', content: body }),
    ]),
  ],
});

const manifestOf = async (w: ArchiveWorld) => {
  const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, 'manifest.jsonl'));
  if (read.state !== 'ok') throw new Error(`manifest ${read.state}`);
  return read.entries;
};

describe('a failure at each superseding step', () => {
  // Each step names the call that fails, and which path it fails on.
  const steps: Array<{ name: string; fails: (call: string, args: unknown[]) => boolean }> = [
    {
      name: 'the temp file is opened',
      fails: (call, args) => call === 'open' && String(args[1]) === 'wx' && isChatsTemp(args[0]),
    },
    {
      name: 'the old file is kept beside (link and copy)',
      fails: (call) => call === 'link' || call === 'copyFile',
    },
    {
      name: 'the new file is renamed over the old',
      fails: (call, args) => call === 'rename' && isChat(args[1]),
    },
    {
      name: 'the offsets file is renamed in',
      fails: (call, args) => call === 'rename' && String(args[1]).endsWith('.offsets'),
    },
  ];

  for (const step of steps) {
    it(`loses nothing when ${step.name}`, async () => {
      world = archiveWorld();
      await world.importExport({ conversations: [chat(1)] });
      const original = world.read(world.chatPath(1));
      let armed = true;
      const fs = hookedFs((call, args) => {
        if (armed && step.fails(call, args)) throw codeError('EIO');
      });
      await world.importExport({ conversations: [edited(1, 'new')] }, { deps: { fs } });
      armed = false;
      const now = world.read(world.chatPath(1));
      const kept = join(world.paths.conversations, `${uuidFor(1)}.superseded-${DAY}-1.md`);
      if (now === original) {
        expect(world.list(world.paths.conversations).some((n) => n.includes('superseded'))).toBe(
          false,
        );
      } else {
        expect(now).toContain('TEXT-MARKER new');
        expect(world.read(kept)).toBe(original);
      }
      expect(temps(world)).toEqual([]);
      // The next import completes, and the original is still there.
      await world.importExport({ conversations: [edited(1, 'new')] });
      expect(world.read(world.chatPath(1))).toContain('TEXT-MARKER new');
      expect(world.read(kept)).toBe(original);
      expect(temps(world)).toEqual([]);
    });
  }
});

describe('a failure after the chat file is committed', () => {
  it('in the artifacts step still records the superseded chat', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [withArtifact('TEXT-MARKER one')] });
    const before = (await manifestOf(world)).get(uuidFor(1))!;
    const home = join(world.paths.artifacts, uuidFor(1));
    const fs = hookedFs((call, args) => {
      if (call === 'lstat' && String(args[0]) === home) throw codeError('EIO');
    });
    const run = await world.importExport(
      { conversations: [withArtifact('TEXT-MARKER two')] },
      { deps: { fs }, id: '6000000000000001' },
    );
    expect(run.summary.counts).toMatchObject({ superseded: 1, skipped: 0 });
    expect(world.read(world.chatPath(1))).toContain('TEXT-MARKER two');
    const after = (await manifestOf(world)).get(uuidFor(1))!;
    expect(after.source_digest).not.toBe(before.source_digest);
    expect(world.report('6000000000000001')['artifacts']).toMatchObject({
      written: 0,
      not_written: 1,
    });
    // The older artifacts are where they were, and nothing is half moved.
    expect(world.read(join(home, '1-notes.txt'))).toContain('one');
    expect(temps(world)).toEqual([]);
  });

  it('from ENOSPC in the offsets step records the chat, then stops for storage', async () => {
    world = archiveWorld();
    let opens = 0;
    const fs = hookedFs((call, args) => {
      if (call === 'open' && String(args[1]) === 'wx' && isChatsTemp(args[0])) {
        // The first is the chat file's temp, the second its offsets file's.
        if (++opens === 2) throw codeError('ENOSPC');
      }
    });
    const run = await world.importExport(
      { conversations: [chat(1), chat(2)] },
      { deps: { fs }, id: '6000000000000002' },
    );
    expect(run.summary.status).toBe('storage_full');
    expect(run.summary.counts).toMatchObject({ new: 1, skipped: 0 });
    expect([...(await manifestOf(world)).keys()]).toEqual([uuidFor(1)]);
    expect(world.report('6000000000000002')).toMatchObject({
      status: 'storage_full',
      offsets_not_written: 1,
    });
    expect(temps(world)).toEqual([]);
  });
});

describe('the manifest', () => {
  it('refuses the import when it is newer, and leaves it as it is', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const manifest = join(world.paths.claudeApp, 'manifest.jsonl');
    writeFileSync(manifest, '{"version":2,"chats":0}\n');
    const before = world.tree();
    await expect(world.importExport({ conversations: [chat(1), chat(2)] })).rejects.toMatchObject({
      code: 'history_archive_newer',
    });
    expect(readFileSync(manifest, 'utf8')).toBe('{"version":2,"chats":0}\n');
    expect(world.tree()).toEqual(before);
  });

  it('when newer, refuses before any temp or aside entry is cleaned', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    writeFileSync(join(world.paths.claudeApp, 'manifest.jsonl'), '{"version":2,"chats":0}\n');
    // What a newer Puddle may have in progress, in names this one would clean.
    const temp = join(world.paths.conversations, '.puddle-tmp-0123456789abcdef');
    writeFileSync(temp, 'newer work');
    const aside = join(world.paths.artifacts, `.puddle-aside-0011223344556677.${uuidFor(5)}`);
    mkdirSync(aside);
    writeFileSync(join(aside, '1-a.txt'), 'newer aside');
    const before = world.tree();
    await expect(world.importExport({ conversations: [chat(1)] })).rejects.toMatchObject({
      code: 'history_archive_newer',
    });
    expect(world.tree()).toEqual(before);
    expect(readFileSync(temp, 'utf8')).toBe('newer work');
  });

  it('keeps a corrupt one beside and rebuilds, saying what was lost', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const manifest = join(world.paths.claudeApp, 'manifest.jsonl');
    writeFileSync(manifest, '{"version":1,"chats":2}\nnot json\n');
    const { summary } = await world.importExport(
      { conversations: [chat(1), chat(2)] },
      { id: '1000000000000001' },
    );
    expect(summary.manifestRebuilt).toBe(true);
    expect(summary.counts.unchanged).toBe(2);
    const kept = join(world.paths.claudeApp, `manifest.corrupt-${DAY}-1.jsonl`);
    expect(readFileSync(kept, 'utf8')).toBe('{"version":1,"chats":2}\nnot json\n');
    const report = world.report('1000000000000001') as {
      manifest: { rebuilt: { reason: string; lost: string[]; kept_as: string } };
    };
    expect(report.manifest.rebuilt).toMatchObject({
      reason: 'corrupt',
      kept_as: `manifest.corrupt-${DAY}-1.jsonl`,
    });
    expect(report.manifest.rebuilt.lost).toContain('continued_projects');
    expect(readFileSync(manifest, 'utf8').split('\n')[0]).toBe('{"version":1,"chats":2}');
  });
});

describe('a storage stop', () => {
  it('from the probe ends at a boundary, counting spool bytes, and keeps every file', async () => {
    world = archiveWorld();
    const contents = { conversations: [chat(1), chat(2), chat(3)] };
    await world.importExport(contents);
    const before = world.mtimes();
    // Every chat is unchanged, so only the reader's spool writes reach the check.
    const run = await world.importExport(contents, {
      id: '2000000000000001',
      deps: { checkBytes: 1, probe: async () => ({ level: 'critical' }) },
    });
    expect(run.summary.status).toBe('storage_full');
    expect(run.summary.bytes).toBeGreaterThan(0);
    expect(run.spoolLeft).toEqual([]);
    expect(temps(world)).toEqual([]);
    const after = world.mtimes();
    after.delete('reports/2000000000000001.json');
    expect(after).toEqual(before);
    expect(world.report('2000000000000001')).toMatchObject({
      status: 'storage_full',
      error: 'history_import_storage_full',
    });
    const again = await world.importExport(contents);
    expect(again.summary).toMatchObject({ status: 'completed', counts: { unchanged: 3 } });
  });

  it('during a render stops that render at once and leaves no chat file or temp', async () => {
    world = archiveWorld();
    let rendering = false;
    const fs = hookedFs((call, args) => {
      if (call === 'open' && String(args[1]) === 'wx' && isChatsTemp(args[0])) rendering = true;
    });
    // About 800 KiB rendered, so the render reaches its sink in a dozen 64 KiB pieces.
    const body = (i: number) => `TEXT-MARKER ${i} ${'lorem ipsum '.repeat(170)}`;
    const contents = { conversations: [chat(1, { messages: 400, text: body })] };
    const run = await world.importExport(contents, {
      id: '2000000000000003',
      deps: {
        fs,
        checkBytes: 1,
        // Room enough while the export is read, critical once the chat is rendered.
        probe: async () => ({ level: rendering ? 'critical' : 'ok' }),
      },
    });
    expect(run.summary.status).toBe('storage_full');
    expect(run.summary.counts).toMatchObject({ new: 0, skipped: 0 });
    expect(world.list(world.paths.conversations)).toEqual([]);
    expect(run.spoolLeft).toEqual([]);
    expect(temps(world)).toEqual([]);
    const again = await world.importExport(contents);
    expect(again.summary).toMatchObject({ status: 'completed', counts: { new: 1 } });
  });

  it('from a probe that fails reads as unknown and stops too', async () => {
    world = archiveWorld();
    const run = await world.importExport(
      { conversations: [chat(1), chat(2)] },
      {
        deps: {
          checkBytes: 1,
          probe: async () => {
            throw new Error('statfs failed');
          },
        },
      },
    );
    expect(run.summary.status).toBe('storage_full');
  });

  it('from ENOSPC ends at a boundary and keeps every file', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const original = world.read(world.chatPath(1));
    let armed = true;
    const fs = hookedFs((call, args) => {
      if (armed && call === 'open' && String(args[0]).includes('conversations')) {
        if (String(args[0]).includes('.puddle-tmp-')) throw codeError('ENOSPC');
      }
    });
    const run = await world.importExport(
      { conversations: [edited(1, 'new'), chat(2), chat(3)] },
      { deps: { fs }, id: '2000000000000002' },
    );
    armed = false;
    expect(run.summary.status).toBe('storage_full');
    expect(run.summary.counts).toMatchObject({ superseded: 0, new: 0 });
    expect(run.spoolLeft).toEqual([]);
    expect(world.read(world.chatPath(1))).toBe(original);
    expect(temps(world)).toEqual([]);
    const again = await world.importExport({ conversations: [edited(1, 'new'), chat(2), chat(3)] });
    expect(again.summary.counts).toMatchObject({ superseded: 1, new: 2 });
  });
});

describe('a superseded artifact folder', () => {
  it('takes the number of the chat copy it belongs to', async () => {
    world = archiveWorld();
    // The first version has no artifact. Superseding it keeps chat copy 1, with no folder.
    await world.importExport({ conversations: [chat(1)] });
    await world.importExport({ conversations: [withArtifact('TEXT-MARKER two')] });
    const second = world.read(world.chatPath(1));
    // Superseding the second keeps chat copy 2, and its artifacts belong to copy 2.
    await world.importExport({ conversations: [withArtifact('TEXT-MARKER three')] });
    const copy2 = join(world.paths.conversations, `${uuidFor(1)}.superseded-${DAY}-2.md`);
    expect(world.read(copy2)).toBe(second);
    expect(world.list(world.paths.artifacts)).toEqual(
      [uuidFor(1), `${uuidFor(1)}.superseded-${DAY}-2`].sort(),
    );
    expect(
      world.read(join(world.paths.artifacts, `${uuidFor(1)}.superseded-${DAY}-2`, '1-notes.txt')),
    ).toContain('two');
  });
});

describe('a linked history folder', () => {
  const levels = ['history', 'history/claude-app', 'history/claude-app/conversations'];
  for (const level of levels) {
    it(`is refused at ${level}`, async () => {
      world = archiveWorld();
      const target = mkdtempSync(join(tmpdir(), 'puddle-history-link-target-'));
      extra.push(target);
      const parts = level.split('/');
      let dir = join(world.profilesDir, '0123456789');
      mkdirSync(dir, { recursive: true });
      for (const part of parts.slice(0, -1)) {
        dir = join(dir, part);
        mkdirSync(dir, { recursive: true });
      }
      // A junction on Windows, which needs no privilege. A directory link elsewhere.
      symlinkSync(target, join(dir, parts.at(-1)!), 'junction');
      await expect(world.importExport({ conversations: [chat(1)] })).rejects.toMatchObject({
        code: 'history_path_unsafe',
      });
      expect(world.list(target)).toEqual([]);
    });
  }
});

describe('temporary files', () => {
  it('none remains after a thrown write', async () => {
    world = archiveWorld();
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && isChat(args[1])) throw codeError('EIO');
    });
    const run = await world.importExport(
      { conversations: [chat(1), chat(2)] },
      { deps: { fs }, id: '3000000000000001' },
    );
    expect(run.summary.counts).toMatchObject({ new: 0, skipped: 2 });
    expect(
      (world.report('3000000000000001')['skipped'] as Array<{ reason: string }>)[0]!.reason,
    ).toBe('write_failed');
    expect(temps(world)).toEqual([]);
  });

  it('crash temps are removed at the next start, other names stay, an aside folder comes back', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const { conversations, artifacts } = world.paths;
    writeFileSync(join(conversations, '.puddle-tmp-0123456789abcdef'), 'crash');
    mkdirSync(join(artifacts, '.puddle-tmp-fedcba9876543210'));
    writeFileSync(join(artifacts, '.puddle-tmp-fedcba9876543210', 'x.txt'), 'crash');
    writeFileSync(join(conversations, '.puddle-tmp-short'), 'not ours');
    writeFileSync(join(conversations, 'notes.txt'), 'the owner wrote this');
    const aside = `.puddle-aside-0011223344556677.${uuidFor(5)}`;
    mkdirSync(join(artifacts, aside));
    writeFileSync(join(artifacts, aside, '1-a.txt'), 'recovered');
    await world.importExport({ conversations: [chat(1)] });
    expect(world.list(conversations)).toEqual(
      ['.puddle-tmp-short', 'notes.txt', `${uuidFor(1)}.md`, `${uuidFor(1)}.offsets`].sort(),
    );
    expect(world.list(artifacts)).toEqual([uuidFor(5)]);
    expect(world.read(join(artifacts, uuidFor(5), '1-a.txt'))).toBe('recovered');
  });
});

describe('a busy rename', () => {
  it('is retried on win32', async () => {
    world = archiveWorld();
    let refusals = 2;
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && isChat(args[1]) && refusals > 0) {
        refusals--;
        throw codeError('EBUSY');
      }
    });
    const waits: number[] = [];
    const run = await world.importExport(
      { conversations: [chat(1)] },
      { deps: { fs, platform: 'win32', retry: noWaitRetry('win32', waits) } },
    );
    expect(run.summary.counts.new).toBe(1);
    expect(waits).toEqual([100, 200]);
  });

  it('is reported as busy after the last retry, with nothing changed', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const original = world.read(world.chatPath(1));
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && isChat(args[1])) throw codeError('EPERM');
    });
    const waits: number[] = [];
    const run = await world.importExport(
      { conversations: [edited(1, 'new')] },
      {
        deps: { fs, platform: 'win32', retry: noWaitRetry('win32', waits) },
        id: '4000000000000001',
      },
    );
    expect(waits).toEqual(RENAME_RETRY_DELAYS_MS);
    expect(run.summary.counts).toMatchObject({ superseded: 0, skipped: 1 });
    expect(
      (world.report('4000000000000001')['skipped'] as Array<{ reason: string }>)[0]!.reason,
    ).toBe('busy');
    expect(world.read(world.chatPath(1))).toBe(original);
    expect(world.list(world.paths.conversations).some((n) => n.includes('superseded'))).toBe(false);
    expect(temps(world)).toEqual([]);
  });

  it('is not retried off win32', async () => {
    world = archiveWorld();
    const fs = hookedFs((call, args) => {
      if (call === 'rename' && isChat(args[1])) throw codeError('EBUSY');
    });
    const waits: number[] = [];
    const run = await world.importExport(
      { conversations: [chat(1)] },
      { deps: { fs, platform: 'linux', retry: noWaitRetry('linux', waits) } },
    );
    expect(waits).toEqual([]);
    expect(run.summary.counts.skipped).toBe(1);
  });
});

describe('limits', () => {
  it('skips a render over the cap with no temp file', async () => {
    world = archiveWorld();
    const run = await world.importExport(
      { conversations: [chat(1, { messages: 40 }), chat(2)] },
      { deps: { renderBytes: 3000 }, id: '5000000000000001' },
    );
    expect(run.summary.counts).toMatchObject({ new: 1, skipped: 1 });
    expect(world.report('5000000000000001')['skipped']).toEqual([
      { part: 1, index: 0, uuid: uuidFor(1), reason: 'too_large' },
    ]);
    expect(world.list(world.paths.conversations)).toEqual([
      `${uuidFor(2)}.md`,
      `${uuidFor(2)}.offsets`,
    ]);
    expect(temps(world)).toEqual([]);
  });

  it('skips a new chat once the archive is full', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const run = await world.importExport(
      { conversations: [chat(1), chat(2)] },
      { deps: { chats: 1 }, id: '5000000000000002' },
    );
    expect(run.summary.counts).toMatchObject({ unchanged: 1, skipped: 1 });
    expect(world.report('5000000000000002')['skipped']).toEqual([
      { part: 1, index: 1, uuid: uuidFor(2), reason: 'archive_full' },
    ]);
  });

  it('never touches something other than a file where a chat file goes', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(2)] });
    mkdirSync(world.chatPath(1));
    writeFileSync(join(world.chatPath(1), 'inside.txt'), 'kept');
    const run = await world.importExport({ conversations: [chat(1), chat(2)] });
    expect(run.summary.counts).toMatchObject({ skipped: 1, unchanged: 1 });
    expect(world.read(join(world.chatPath(1), 'inside.txt'))).toBe('kept');
  });
});

describe('errors', () => {
  it('are typed and carry no export text', async () => {
    world = archiveWorld();
    writeFileSync(join(world.profilesDir, 'not-a-zip.zip'), 'TEXT-MARKER');
    let caught: unknown;
    try {
      const manifest = join(world.paths.claudeApp, 'manifest.jsonl');
      await world.importExport({ conversations: [chat(1)] });
      writeFileSync(manifest, '{"version":7,"chats":0}\n');
      await world.importExport({ conversations: [chat(1, { title: 'TITLE-MARKER' })] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HistoryError);
    expect(JSON.stringify(caught)).not.toContain('MARKER');
    expect(String((caught as Error).message)).not.toContain('MARKER');
  });
});
