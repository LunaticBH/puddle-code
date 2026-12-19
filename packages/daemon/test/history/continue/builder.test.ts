import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HistoryError } from '../../../src/history/errors.js';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import { checkContinueSeeds } from '../../../src/history/continue/seeds.js';
import { estimateContinue } from '../../../src/history/continue/estimate.js';
import { readContinueSource } from '../../../src/history/continue/source.js';
import {
  archiveWorld,
  codeError,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { assistant, human, textBlock, uuidFor } from '../../helpers/claude-export.js';
import { countingFs } from '../../helpers/history-reader.js';
import {
  build,
  buildFolder,
  chatOf,
  filesUnder,
  GUIDE_SEED,
  INDEX_HEADER,
  mixedMessage,
  readText,
} from '../../helpers/history-continue.js';

interface Event {
  op: 'open' | 'sync' | 'close' | 'mkdir';
  path: string;
  flags?: string;
}

/** The node file system, recording opens, syncs and closes of every handle it gives. */
function recordingFs(
  hook: (event: Event) => void = () => {},
): ArchiveFs & { events: Event[]; openHandles(): number } {
  const events: Event[] = [];
  let open = 0;
  const record = (event: Event) => {
    hook(event);
    events.push(event);
  };
  const fs = {
    ...nodeArchiveFs,
    events,
    openHandles: () => open,
    mkdir: async (...args: Parameters<ArchiveFs['mkdir']>) => {
      record({ op: 'mkdir', path: String(args[0]) });
      return nodeArchiveFs.mkdir(...args);
    },
    open: async (path: string, flags?: string, mode?: number) => {
      record({ op: 'open', path, flags });
      const handle: FileHandle = await nodeArchiveFs.open(path, flags, mode);
      open++;
      let closed = false;
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'sync') {
            return async () => {
              record({ op: 'sync', path });
              return target.sync();
            };
          }
          if (key === 'close') {
            return async () => {
              if (!closed) {
                closed = true;
                open--;
                record({ op: 'close', path });
              }
              return target.close();
            };
          }
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    },
  };
  return fs as unknown as ArchiveFs & { events: Event[]; openHandles(): number };
}

/** Bytes and mtimes of every file under `dir`. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of filesUnder(dir)) {
    const path = join(dir, rel);
    out.set(
      rel,
      `${createHash('sha256').update(readFileSync(path)).digest('hex')} ${statSync(path).mtimeMs}`,
    );
  }
  return out;
}

async function failure(promise: Promise<unknown>): Promise<HistoryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HistoryError) return error;
    throw error;
  }
  throw new Error('expected the build to fail');
}

describe('continue builder', () => {
  let world: ArchiveWorld;
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  const fresh = () => {
    const folder = buildFolder();
    folders.push(folder);
    return folder.folder;
  };
  beforeAll(async () => {
    world = archiveWorld();
    const messages = [];
    for (let i = 0; i < 300; i++) messages.push(mixedMessage(1, i));
    const big = `${'Paragraph '.repeat(10)}\n\n`.repeat(50_000);
    await world.importExport({
      conversations: [
        chatOf(1, messages),
        chatOf(2, [human(200_000, [textBlock('one')]), assistant(200_001, [textBlock('two')])]),
        chatOf(3, [human(300_000, [textBlock('before')]), assistant(300_001, [textBlock(big)])]),
      ],
    });
  }, 120_000);
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(() => {
    for (const folder of folders) folder.dispose();
    world?.dispose();
  });

  it('copies the archive into the transcript byte for byte', async () => {
    const folder = fresh();
    const result = await build(world, 1, folder);
    const archive = readFileSync(world.chatPath(1));
    expect(readFileSync(join(folder, 'history/transcript.md')).equals(archive)).toBe(true);
    const source = await readContinueSource(folder);
    expect(source.state).toBe('whole');
    if (source.state !== 'whole') return;
    expect(source.source.transcript_sha256).toBe(
      createHash('sha256').update(archive).digest('hex'),
    );
    expect(source.source.transcript_bytes).toBe(archive.length);
    expect(result.transcript_bytes).toBe(archive.length);
    expect(source.source.parts).toBe(result.parts);
    expect(source.source.title).toBe('TITLE-MARKER 1');
  });

  it('refuses a second build into the same folder and changes nothing', async () => {
    const folder = fresh();
    await build(world, 2, folder);
    const before = snapshot(folder);
    const error = await failure(build(world, 2, folder));
    expect(error.code).toBe('history_continue_exists');
    expect(snapshot(folder)).toEqual(before);
  });

  it('refuses an existing artifacts/INDEX.md or seed path and changes nothing', async () => {
    const withIndex = fresh();
    mkdirSync(join(withIndex, 'artifacts'));
    writeFileSync(join(withIndex, 'artifacts', 'INDEX.md'), 'mine');
    expect((await failure(build(world, 2, withIndex))).code).toBe('history_continue_exists');
    expect(readFileSync(join(withIndex, 'artifacts', 'INDEX.md'), 'utf8')).toBe('mine');
    expect(existsSync(join(withIndex, 'INDEX.md'))).toBe(false);
    const withSeed = fresh();
    writeFileSync(join(withSeed, 'NOTES.md'), 'mine');
    const error = await failure(
      build(world, 2, withSeed, {}, { seedFiles: [GUIDE_SEED, { path: 'NOTES.md', text: 'x' }] }),
    );
    expect(error.code).toBe('history_continue_exists');
    expect(error.details.part).toBe(2);
    expect(readFileSync(join(withSeed, 'NOTES.md'), 'utf8')).toBe('mine');
  });

  const bad: Array<[string, { path: string; text: string }[], string | undefined]> = [
    ['../x', [GUIDE_SEED, { path: '../x', text: 'x' }], 'seed_path'],
    ['C:/x', [GUIDE_SEED, { path: 'C:/x', text: 'x' }], 'seed_path'],
    ['con.txt', [GUIDE_SEED, { path: 'con.txt', text: 'x' }], 'seed_path'],
    ['x.', [GUIDE_SEED, { path: 'x.', text: 'x' }], 'seed_path'],
    ['.git/x', [GUIDE_SEED, { path: '.git/x', text: 'x' }], 'seed_path'],
    ['HANDOFF.md', [GUIDE_SEED, { path: 'HANDOFF.md', text: 'x' }], 'seed_owned'],
    ['history/source.json', [GUIDE_SEED, { path: 'history/source.json', text: 'x' }], 'seed_owned'],
    ['history/progress.md', [GUIDE_SEED, { path: 'history/progress.md', text: 'x' }], 'seed_owned'],
    [
      'history/artifacts-2.md',
      [GUIDE_SEED, { path: 'history/artifacts-2.md', text: 'x' }],
      'seed_owned',
    ],
    ['History/Parts/x.md', [GUIDE_SEED, { path: 'History/Parts/x.md', text: 'x' }], 'seed_owned'],
    ['artifacts/INDEX.md', [GUIDE_SEED, { path: 'artifacts/INDEX.md', text: 'x' }], 'seed_owned'],
    ['INDEX.md', [GUIDE_SEED, { path: 'INDEX.md', text: 'x' }], 'seed_owned'],
    [
      'a case-only duplicate',
      [GUIDE_SEED, { path: 'a.md', text: 'x' }, { path: 'A.md', text: 'x' }],
      'seed_duplicate',
    ],
    [
      'a/b beside a/b/c',
      [GUIDE_SEED, { path: 'a/b', text: 'x' }, { path: 'a/b/c', text: 'x' }],
      'seed_duplicate',
    ],
    ['no guide', [{ path: 'x.md', text: 'x' }], 'seed_required'],
    ['an empty text', [GUIDE_SEED, { path: 'x.md', text: '' }], 'seed_text'],
    ['64 KiB and one byte', [GUIDE_SEED, { path: 'x.md', text: 'x'.repeat(65_537) }], 'seed_size'],
    [
      'nine files',
      [GUIDE_SEED, ...Array.from({ length: 8 }, (_, i) => ({ path: `f${i}.md`, text: 'x' }))],
      undefined,
    ],
  ];
  for (const [name, seeds, reason] of bad) {
    it(`refuses the seed ${name} while the folder is still empty`, async () => {
      const folder = fresh();
      const error = await failure(build(world, 2, folder, {}, { seedFiles: seeds }));
      expect(error.code).toBe('history_continue_seed_invalid');
      expect(error.details.reason).toBe(reason);
      if (reason === undefined) expect(error.details.limit).toBe('seedFiles');
      expect(readdirSync(folder)).toEqual([]);
    });
  }

  it('refuses a bad index header', async () => {
    const folder = fresh();
    const error = await failure(build(world, 2, folder, {}, { header: '# Artifacts\n' }));
    expect(error.details.reason).toBe('index_header');
    expect(readdirSync(folder)).toEqual([]);
  });

  it('writes a seed in a folder the caller made', async () => {
    const seeds = [GUIDE_SEED, { path: '.claude/settings.local.json', text: '{}\n' }];
    expect(() => checkContinueSeeds(seeds)).not.toThrow();
    const folder = fresh();
    mkdirSync(join(folder, '.claude'));
    await build(world, 2, folder, {}, { seedFiles: seeds });
    expect(readText(folder, '.claude/settings.local.json')).toBe('{}\n');
    const missing = fresh();
    const error = await failure(build(world, 2, missing, {}, { seedFiles: seeds }));
    expect(error.details).toEqual({ part: 2, reason: 'seed_parent' });
  });

  it('refuses a dangling link at a seed path, creating nothing at its target', async (context) => {
    const folder = fresh();
    const target = join(fresh(), 'outside.md');
    try {
      symlinkSync(target, join(folder, 'NOTES.md'), 'file');
    } catch (error) {
      // Windows refuses file links without the developer setting.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip();
      throw error;
    }
    const error = await failure(
      build(world, 2, folder, {}, { seedFiles: [GUIDE_SEED, { path: 'NOTES.md', text: 'x' }] }),
    );
    expect(error.code).toBe('history_path_unsafe');
    expect(existsSync(target)).toBe(false);
  });

  it('refuses a dangling link at artifacts/INDEX.md, creating nothing at its target', async (context) => {
    const folder = fresh();
    const target = join(fresh(), 'outside.md');
    mkdirSync(join(folder, 'artifacts'));
    try {
      symlinkSync(target, join(folder, 'artifacts', 'INDEX.md'), 'file');
    } catch (error) {
      // Windows refuses file links without the developer setting.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return context.skip();
      throw error;
    }
    const error = await failure(build(world, 2, folder));
    expect(error.code).toBe('history_path_unsafe');
    expect(existsSync(target)).toBe(false);
  });

  it('refuses a folder that is a link or a junction', async () => {
    const real = fresh();
    const link = join(fresh(), 'link');
    symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    const error = await failure(build(world, 2, link));
    expect(error.code).toBe('history_path_unsafe');
    expect(readdirSync(real)).toEqual([]);
  });

  it('refuses a folder reached through a linked or junctioned parent', async () => {
    const real = fresh();
    mkdirSync(join(real, 'sub'));
    const link = join(fresh(), 'link');
    symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    // The folder itself is a real directory: only its real path tells.
    expect(lstatSync(join(link, 'sub')).isDirectory()).toBe(true);
    const error = await failure(build(world, 2, join(link, 'sub')));
    expect(error.code).toBe('history_path_unsafe');
    expect(readdirSync(join(real, 'sub'))).toEqual([]);
  });

  it('stops on a full volume at the third part, closing every handle', async () => {
    const folder = fresh();
    const fs = recordingFs((event) => {
      if (event.op === 'open' && event.path.endsWith(`part-0003.md`)) throw codeError('ENOSPC');
    });
    const error = await failure(build(world, 1, folder, { fs }));
    expect(error.code).toBe('history_continue_storage_full');
    expect(fs.openHandles()).toBe(0);
    expect(existsSync(join(folder, 'history/source.json'))).toBe(false);
    expect((await readContinueSource(folder)).state).toBe('part-way');
  });

  it('turns a disk fault into a typed error', async () => {
    const folder = fresh();
    const fs = recordingFs((event) => {
      if (event.op === 'open' && event.path.endsWith('OUTLINE.md')) throw codeError('EIO');
    });
    const error = await failure(build(world, 1, folder, { fs }));
    expect(error.code).toBe('history_unavailable');
    expect(error.details).toEqual({ reason: 'io' });
    expect(fs.openHandles()).toBe(0);
  });

  it('opens and syncs every folder before the completion mark, skipping a refused flush', async () => {
    const folder = fresh();
    const fs = recordingFs((event) => {
      if (
        event.op === 'open' &&
        event.path === join(folder, 'artifacts') &&
        event.flags !== undefined
      ) {
        throw codeError('EPERM');
      }
    });
    await build(world, 2, folder, { fs });
    const flag = process.platform === 'win32' ? 'r+' : 'r';
    const synced = fs.events.filter((event) => event.op === 'sync').map((event) => event.path);
    for (const dir of [join(folder, 'history', 'parts'), join(folder, 'history'), folder]) {
      expect(fs.events).toContainEqual({ op: 'open', path: dir, flags: flag });
      expect(synced).toContain(dir);
    }
    const failing = fresh();
    const eio = recordingFs((event) => {
      if (
        event.op === 'open' &&
        event.path === join(failing, 'history', 'parts') &&
        event.flags === flag
      ) {
        throw codeError('EIO');
      }
    });
    const error = await failure(build(world, 2, failing, { fs: eio }));
    expect(error.details).toEqual({ reason: 'io' });
  });

  it('writes in order: artifacts/INDEX.md before the transcript, and the mark after every file is synced', async () => {
    const folder = fresh();
    const fs = recordingFs();
    await build(world, 1, folder, { fs });
    const opens = fs.events.filter((event) => event.op === 'open').map((event) => event.path);
    expect(opens.indexOf(join(folder, 'artifacts', 'INDEX.md'))).toBeGreaterThan(-1);
    expect(opens.indexOf(join(folder, 'artifacts', 'INDEX.md'))).toBeLessThan(
      opens.indexOf(join(folder, 'history', 'transcript.md')),
    );
    const mark = fs.events.findIndex(
      (event) => event.op === 'open' && event.path === join(folder, 'history', 'source.json'),
    );
    const files = new Set(
      fs.events.filter((e) => e.op === 'open' && e.flags === 'wx').map((e) => e.path),
    );
    files.delete(join(folder, 'history', 'source.json'));
    for (const path of files) {
      const closed = fs.events.findIndex((e) => e.op === 'close' && e.path === path);
      const synced = fs.events.findIndex((e) => e.op === 'sync' && e.path === path);
      expect(closed, path.split(sep).join('/')).toBeGreaterThan(-1);
      expect(closed).toBeLessThan(mark);
      expect(synced).toBeLessThan(closed);
    }
  });

  it('cancels within one chunk of a 5 MiB message', async () => {
    const folder = fresh();
    const text = countingFs();
    let checks = 0;
    let readAtCancel = 0;
    const error = await failure(
      build(world, 3, folder, {
        text: { fs: text },
        cancelled: () => {
          checks++;
          if (checks === 2) readAtCancel = text.total();
          return checks >= 2;
        },
      }),
    );
    expect(error.code).toBe('history_continue_cancelled');
    expect(text.total() - readAtCancel).toBeLessThan(256 * 1024);
  });

  it('writes the empty forms for a chat with no artifacts', async () => {
    const folder = fresh();
    await build(world, 2, folder);
    expect(readText(folder, 'artifacts/INDEX.md')).toBe(INDEX_HEADER);
    expect(existsSync(join(folder, 'INDEX.md'))).toBe(false);
    expect(readText(folder, 'history/artifacts.md')).toContain(
      '\nThe earlier chat mentioned no artifacts or links.\n',
    );
    expect(readText(folder, 'history/progress.md')).toContain(
      '## Artifacts and links\n\n- (none)\n',
    );
  });

  it('keeps the title and the text out of every error, reply, progress value and log', async () => {
    const logs: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(' '));
      });
    }
    const said: string[] = [];
    const progress: unknown[] = [];
    const ok = await build(world, 1, fresh(), { progress: (value) => progress.push(value) });
    said.push(JSON.stringify(ok), JSON.stringify(progress));
    const fs = recordingFs((event) => {
      if (event.op === 'open' && event.path.endsWith('part-0002.md')) throw codeError('EIO');
    });
    const error = await failure(build(world, 1, fresh(), { fs }));
    said.push(error.message, JSON.stringify(error.details), String(error.stack));
    const estimate = await estimateContinue(
      { profilesDir: world.profilesDir, profile: PROFILE, uuid: uuidFor(1) },
      { cancelled: () => false },
    );
    said.push(JSON.stringify(estimate));
    for (const text of [...said, ...logs]) {
      expect(text).not.toContain('TITLE-MARKER');
      expect(text).not.toContain('TEXT-MARKER');
    }
    expect(progress.length).toBeGreaterThan(0);
  });
});
