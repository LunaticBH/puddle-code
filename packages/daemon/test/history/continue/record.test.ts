import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listArchive } from '../../../src/history/archive/list.js';
import { MANIFEST_FILE, readManifest } from '../../../src/history/archive/manifest.js';
import { recordContinue, type ContinueRecordInput } from '../../../src/history/continue/record.js';
import { HistoryError } from '../../../src/history/errors.js';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import { continueRecordContract } from '../../../src/history/worker/tasks/continue-contracts.js';
import { uuidFor } from '../../helpers/claude-export.js';
import {
  archiveWorld,
  chat,
  codeError,
  hookedFs,
  noWaitRetry,
  NOW,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';

/**
 * The manifest's `continued` record (memory and history M16c, contract V19),
 * run in process and through the worker. Every archive is written by M4's
 * real import of a synthetic export.
 */
const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  world?.dispose();
  world = undefined;
  expect(logged.filter((line) => /TITLE-MARKER|TEXT-MARKER/.test(line))).toEqual([]);
});

const PROJECT = 'a1b2c3d4e5';
const CREATED = '2026-12-19T12:00:00.000Z';

async function imported(): Promise<{ w: ArchiveWorld; input: ContinueRecordInput }> {
  const w = archiveWorld();
  world = w;
  await w.importExport({ conversations: [chat(1), chat(2), chat(3)] });
  const read = await readManifest(nodeArchiveFs, manifestOf(w));
  if (read.state !== 'ok') throw new Error('no manifest');
  return {
    w,
    input: {
      profilesDir: w.profilesDir,
      profile: PROFILE,
      uuid: uuidFor(2),
      source_digest: read.entries.get(uuidFor(2))!.source_digest,
      project_id: PROJECT,
      created: CREATED,
    },
  };
}

const manifestOf = (w: ArchiveWorld) => join(w.paths.claudeApp, MANIFEST_FILE);
const lines = (w: ArchiveWorld) => readFileSync(manifestOf(w), 'utf8').split('\n');
const deps = { retry: noWaitRetry(process.platform) };

async function failure(work: Promise<unknown>): Promise<HistoryError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(HistoryError);
  return error as HistoryError;
}

/** The node file system, recording each open's flags and each handle's sync. */
function flushingFs(onSync?: (path: string) => void): ArchiveFs & {
  events: Array<{ op: 'open' | 'sync'; path: string; flags?: string }>;
} {
  const events: Array<{ op: 'open' | 'sync'; path: string; flags?: string }> = [];
  const open = (async (path: string, flags?: string, ...rest: unknown[]) => {
    events.push({ op: 'open', path, ...(flags !== undefined ? { flags } : {}) });
    const handle = (await (nodeArchiveFs.open as (...a: unknown[]) => Promise<FileHandle>)(
      path,
      flags,
      ...rest,
    )) as FileHandle;
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      events.push({ op: 'sync', path });
      onSync?.(path);
      return sync();
    };
    return handle;
  }) as ArchiveFs['open'];
  return { ...nodeArchiveFs, open, events };
}

describe('the continued record', () => {
  it('appends one record and leaves every other line byte for byte', async () => {
    const { w, input } = await imported();
    const before = lines(w);
    await expect(recordContinue(input, deps)).resolves.toEqual({ outcome: 'added' });
    const after = lines(w);
    expect(after).toHaveLength(before.length);
    const changed = after
      .map((line, i) => (line === before[i] ? null : i))
      .filter((i) => i !== null);
    expect(changed).toHaveLength(1);
    const entry = JSON.parse(after[changed[0]!]!) as { uuid: string; continued: unknown[] };
    expect(entry.uuid).toBe(uuidFor(2));
    expect(entry.continued).toEqual([{ project_id: PROJECT, created: CREATED }]);
    const mtime = statSync(manifestOf(w)).mtimeMs;
    await expect(recordContinue(input, deps)).resolves.toEqual({ outcome: 'added' });
    expect(statSync(manifestOf(w)).mtimeMs).toBe(mtime);
    expect(lines(w)).toEqual(after);
  });

  it('opens and flushes the archive folder after the rename', async () => {
    const { w, input } = await imported();
    const fs = flushingFs();
    await recordContinue(input, { ...deps, fs });
    const flag = process.platform === 'win32' ? 'r+' : 'r';
    const folderOpen = fs.events.findIndex(
      (event) => event.op === 'open' && event.path === w.paths.claudeApp,
    );
    expect(fs.events[folderOpen]).toEqual({ op: 'open', path: w.paths.claudeApp, flags: flag });
    expect(fs.events.slice(folderOpen)).toContainEqual({ op: 'sync', path: w.paths.claudeApp });
    // The other system's flag too, through the retry's platform.
    const other = process.platform === 'win32' ? 'linux' : 'win32';
    const second = flushingFs();
    await recordContinue(
      { ...input, project_id: 'b1b2c3d4e5' },
      { retry: noWaitRetry(other), fs: second },
    );
    expect(second.events).toContainEqual({
      op: 'open',
      path: w.paths.claudeApp,
      flags: other === 'win32' ? 'r+' : 'r',
    });
  });

  it.each(['EINVAL', 'EPERM', 'EACCES', 'EISDIR'])('skips a flush answering %s', async (code) => {
    const { w, input } = await imported();
    const fs = flushingFs((path) => {
      if (path === w.paths.claudeApp) throw codeError(code);
    });
    await expect(recordContinue(input, { ...deps, fs })).resolves.toEqual({ outcome: 'added' });
    const opens = hookedFs((call, args) => {
      if (call === 'open' && String(args[0]) === w.paths.claudeApp) throw codeError(code);
    });
    await expect(
      recordContinue({ ...input, project_id: 'b1b2c3d4e5' }, { ...deps, fs: opens }),
    ).resolves.toEqual({ outcome: 'added' });
  });

  it('refuses another digest, writing nothing', async () => {
    const { w, input } = await imported();
    const text = readFileSync(manifestOf(w), 'utf8');
    const mtime = statSync(manifestOf(w)).mtimeMs;
    const error = await failure(
      recordContinue({ ...input, source_digest: `sha256:${'0'.repeat(64)}` }, deps),
    );
    expect(error.code).toBe('history_archive_changed');
    expect(readFileSync(manifestOf(w), 'utf8')).toBe(text);
    expect(statSync(manifestOf(w)).mtimeMs).toBe(mtime);
  });

  it('refuses a chat with no manifest entry, no manifest or a corrupt one', async () => {
    const { w, input } = await imported();
    expect((await failure(recordContinue({ ...input, uuid: uuidFor(9) }, deps))).code).toBe(
      'history_continue_unrecorded',
    );
    writeFileSync(manifestOf(w), 'not a manifest\n');
    expect((await failure(recordContinue(input, deps))).code).toBe('history_continue_unrecorded');
    rmSync(manifestOf(w));
    expect((await failure(recordContinue(input, deps))).code).toBe('history_continue_unrecorded');
    const empty = archiveWorld();
    try {
      expect(
        (await failure(recordContinue({ ...input, profilesDir: empty.profilesDir }, deps))).code,
      ).toBe('history_continue_unrecorded');
    } finally {
      empty.dispose();
    }
  });

  it('refuses a manifest of a newer version', async () => {
    const { w, input } = await imported();
    const [, ...rest] = lines(w);
    writeFileSync(manifestOf(w), [JSON.stringify({ version: 2, chats: 3 }), ...rest].join('\n'));
    expect((await failure(recordContinue(input, deps))).code).toBe('history_archive_newer');
  });

  it('answers busy when the rename stays locked on Windows', async () => {
    const { w, input } = await imported();
    const text = readFileSync(manifestOf(w), 'utf8');
    const waits: number[] = [];
    const fs = hookedFs((call) => {
      if (call === 'rename') throw codeError('EPERM');
    });
    const error = await failure(recordContinue(input, { fs, retry: noWaitRetry('win32', waits) }));
    expect(error.code).toBe('history_busy');
    expect(waits).toEqual([100, 200, 400, 800]);
    expect(readFileSync(manifestOf(w), 'utf8')).toBe(text);
  });

  it('turns a raw file error into a typed one', async () => {
    const { input } = await imported();
    const full = hookedFs((call) => {
      if (call === 'rename') throw codeError('ENOSPC');
    });
    expect((await failure(recordContinue(input, { ...deps, fs: full }))).code).toBe(
      'history_continue_storage_full',
    );
    const eio = hookedFs((call, args) => {
      if (call === 'open' && String(args[0]).endsWith(MANIFEST_FILE)) throw codeError('EIO');
    });
    expect((await failure(recordContinue(input, { ...deps, fs: eio }))).code).toBe(
      'history_unavailable',
    );
  });

  it("keeps the record through the list's reconcile", async () => {
    const { w, input } = await imported();
    await recordContinue(input, deps);
    const listed = await listArchive(
      { profilesDir: w.profilesDir, profile: PROFILE, now: NOW, cursor: null, q: null, limit: 200 },
      { retry: noWaitRetry(process.platform) },
    );
    expect(listed.chats.find((c) => c.uuid === uuidFor(2))?.continued).toEqual([
      { project_id: PROJECT, created: CREATED },
    ]);
    const read = await readManifest(nodeArchiveFs, manifestOf(w));
    expect(read.state === 'ok' && read.entries.get(uuidFor(2))?.continued).toEqual([
      { project_id: PROJECT, created: CREATED },
    ]);
  });
});

describe('the continued record in the worker', () => {
  it('brings each typed error to the daemon whole', async () => {
    const { w, input } = await imported();
    const pool = harness.pool();
    const run = (value: ContinueRecordInput) =>
      failure(pool.run(PROFILE, continueRecordContract, value));
    expect((await run({ ...input, uuid: uuidFor(9) })).code).toBe('history_continue_unrecorded');
    expect((await run({ ...input, source_digest: `sha256:${'0'.repeat(64)}` })).code).toBe(
      'history_archive_changed',
    );
    const text = readFileSync(manifestOf(w), 'utf8');
    const [, ...rest] = text.split('\n');
    writeFileSync(manifestOf(w), [JSON.stringify({ version: 2, chats: 3 }), ...rest].join('\n'));
    expect((await run(input)).code).toBe('history_archive_newer');
    writeFileSync(manifestOf(w), text);
    // A file where the archive folder goes: the path guard's own refusal.
    const other = archiveWorld();
    try {
      writeFileSync(join(other.profilesDir, PROFILE), 'not a folder');
      expect((await run({ ...input, profilesDir: other.profilesDir })).code).toBe(
        'history_path_unsafe',
      );
    } finally {
      other.dispose();
    }
    await expect(pool.run(PROFILE, continueRecordContract, input)).resolves.toEqual({
      outcome: 'added',
    });
  });
});
