import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lookupManifestEntry,
  MANIFEST_ENTRY_LINE_BYTES,
  MANIFEST_LOOKUP_CHUNK_BYTES,
  MANIFEST_LOOKUP_MS,
} from '../../../src/history/archive/manifest-entry.js';
import {
  MANIFEST_FILE,
  writeManifest,
  type ManifestEntry,
} from '../../../src/history/archive/manifest.js';
import { nodeArchiveFs, realRenameRetry, type ArchiveFs } from '../../../src/history/files.js';
import { uuidFor } from '../../helpers/claude-export.js';
import {
  ACCOUNT,
  archiveWorld,
  chat,
  hookedFs,
  noWaitRetry,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

/**
 * One chat's manifest record, read on the daemon's thread (memory and history
 * M16b). Manifests are written with the product's own `writeManifest` from
 * synthetic entries, and once by a real import.
 */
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
  expect(logged).toEqual([]);
});

function dir(): string {
  world = archiveWorld();
  mkdirSync(world.paths.claudeApp, { recursive: true });
  return world.paths.claudeApp;
}

function entry(n: number, extra: Partial<ManifestEntry> = {}): ManifestEntry {
  const uuid = uuidFor(n);
  return {
    uuid,
    title: `TITLE-MARKER ${n}`,
    created: null,
    updated: null,
    messages: 2,
    artifacts: 0,
    account: { id: 3, label: 'Account three' },
    file: `conversations/${uuid}.md`,
    source_digest: `sha256:${'0'.repeat(64)}`,
    archive_format: 2,
    continued: [],
    ...extra,
  };
}

async function write(at: string, entries: ManifestEntry[]): Promise<string> {
  const map = new Map(entries.map((e) => [e.uuid, e]));
  expect(await writeManifest(nodeArchiveFs, at, map, noWaitRetry(process.platform))).toBe('done');
  return join(at, MANIFEST_FILE);
}

/** The node file system, with each handle's reads counted and closes recorded. */
function countingFs(
  options: {
    onRead?: (n: number) => Promise<void> | void;
    stat?: (stats: unknown, bigint: boolean) => unknown;
  } = {},
): Pick<ArchiveFs, 'lstat' | 'open'> & { reads: number; opens: number; closes: number } {
  const state = { reads: 0, opens: 0, closes: 0 };
  const fs = {
    lstat: nodeArchiveFs.lstat,
    open: (async (...args: Parameters<typeof fsp.open>) => {
      const handle = await fsp.open(...args);
      state.opens++;
      return new Proxy(handle, {
        get(target, key) {
          if (key === 'read')
            return async (...a: unknown[]) => {
              state.reads++;
              await options.onRead?.(state.reads);
              return (target.read as (...b: unknown[]) => Promise<unknown>)(...a);
            };
          if (key === 'close')
            return async () => {
              state.closes++;
              return target.close();
            };
          if (key === 'stat')
            return async (opts?: { bigint?: boolean }) => {
              const stats = await target.stat(opts as never);
              return options.stat ? options.stat(stats, opts?.bigint === true) : stats;
            };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }) as ArchiveFs['open'],
  };
  return {
    ...fs,
    get reads() {
      return state.reads;
    },
    get opens() {
      return state.opens;
    },
    get closes() {
      return state.closes;
    },
  };
}

describe('lookupManifestEntry', () => {
  it('finds each chat a real import recorded, with its account id', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2), chat(3)] }, { account: ACCOUNT });
    for (const n of [1, 2, 3]) {
      const { lookup, signature } = await lookupManifestEntry(world.paths.claudeApp, uuidFor(n));
      expect(lookup.state).toBe('found');
      if (lookup.state !== 'found') continue;
      expect(lookup.entry.uuid).toBe(uuidFor(n));
      expect(lookup.entry.account).toEqual({ id: 3, label: 'Account three' });
      expect(signature).toMatch(/^\d+:\d+:\d+:\d+$/);
    }
  });

  it('answers absent for a uuid not recorded, and for no manifest', async () => {
    const at = dir();
    expect(await lookupManifestEntry(at, uuidFor(1))).toEqual({
      lookup: { state: 'absent' },
      signature: null,
    });
    await write(at, [entry(1), entry(2)]);
    const { lookup, signature } = await lookupManifestEntry(at, uuidFor(9));
    expect(lookup).toEqual({ state: 'absent' });
    expect(signature).not.toBeNull();
  });

  it('finds the first entry, the last, and one whose line start straddles a read', async () => {
    const at = dir();
    const path = await write(at, [entry(1), entry(2)]);
    const text = readFileSync(path);
    const header = text.indexOf(0x0a);
    const plain = Buffer.byteLength(JSON.stringify(entry(1, { title: '' })));
    // Entry 1's line ends ten bytes before the first read boundary after the header.
    const pad = MANIFEST_LOOKUP_CHUNK_BYTES - 11 - plain;
    await write(at, [entry(1, { title: 'x'.repeat(pad) }), entry(2), entry(3)]);
    const padded = readFileSync(path);
    const needle = padded.indexOf(Buffer.from(`\n{"uuid":"${uuidFor(2)}"`));
    const boundary = header + MANIFEST_LOOKUP_CHUNK_BYTES;
    expect(needle).toBeLessThan(boundary);
    expect(needle + 30).toBeGreaterThan(boundary);
    for (const n of [1, 2, 3]) {
      const { lookup } = await lookupManifestEntry(at, uuidFor(n));
      expect(lookup.state, String(n)).toBe('found');
    }
  });

  it('never matches a uuid written inside another entry', async () => {
    const at = dir();
    await write(at, [entry(1, { title: `{"uuid":"${uuidFor(2)}"` })]);
    expect((await lookupManifestEntry(at, uuidFor(2))).lookup).toEqual({ state: 'absent' });
  });

  it('answers unreadable for a newer or broken header and a broken matched line', async () => {
    const at = dir();
    const path = join(at, MANIFEST_FILE);
    const line = JSON.stringify(entry(1));
    const cases: Array<[string, string | Buffer]> = [
      ['newer', `{"version":2,"chats":1}\n${line}\n`],
      ['not json', `not json\n${line}\n`],
      ['no header end', '{"version":1,"chats":1}'],
      ['bad entry', `{"version":1,"chats":1}\n{"uuid":"${uuidFor(1)}","title":3}\n`],
      ['no line end', `{"version":1,"chats":1}\n${line}`],
      [
        'one byte over the line bound',
        `{"version":1,"chats":1}\n{"uuid":"${uuidFor(1)}"${' '.repeat(MANIFEST_ENTRY_LINE_BYTES + 1 - 46)}\n`,
      ],
    ];
    expect(Buffer.byteLength(`{"uuid":"${uuidFor(1)}"`)).toBe(46);
    for (const [name, body] of cases) {
      writeFileSync(path, body);
      const { lookup } = await lookupManifestEntry(at, uuidFor(1));
      expect(lookup, name).toEqual({ state: 'unknown', reason: 'manifest_unreadable' });
    }
  });

  it('reads a matched line of exactly the line bound', async () => {
    const at = dir();
    const plain = Buffer.byteLength(JSON.stringify(entry(1, { title: '' })));
    await write(at, [entry(1, { title: 'x'.repeat(MANIFEST_ENTRY_LINE_BYTES - plain) })]);
    expect((await lookupManifestEntry(at, uuidFor(1))).lookup.state).toBe('found');
  });

  it('answers unreadable for a link or a folder at the manifest path', async (context) => {
    const at = dir();
    mkdirSync(join(at, MANIFEST_FILE));
    expect((await lookupManifestEntry(at, uuidFor(1))).lookup).toEqual({
      state: 'unknown',
      reason: 'manifest_unreadable',
    });
    rmSync(join(at, MANIFEST_FILE), { recursive: true });
    const target = await write(join(at, '..'), [entry(1)]);
    try {
      symlinkSync(target, join(at, MANIFEST_FILE), 'file');
    } catch (error) {
      // A file symbolic link on Windows needs Developer Mode or elevation.
      if (process.platform === 'win32') {
        context.skip('this Windows host refuses file symbolic links');
        return;
      }
      throw error;
    }
    expect((await lookupManifestEntry(at, uuidFor(1))).lookup).toEqual({
      state: 'unknown',
      reason: 'manifest_unreadable',
    });
  });

  it('answers slow once its deadline passes, after exactly three scan reads', async () => {
    const at = dir();
    await write(
      at,
      Array.from({ length: 2_000 }, (_, i) => entry(i + 1)),
    );
    const fs = countingFs();
    // One header read, then three scan reads, then the clock is past the deadline.
    const clock = () => (fs.reads >= 4 ? MANIFEST_LOOKUP_MS + 1 : 0);
    const { lookup } = await lookupManifestEntry(at, uuidFor(99_999), { fs, clock });
    expect(lookup).toEqual({ state: 'unknown', reason: 'manifest_slow' });
    expect(fs.reads - 1).toBe(3);
    expect(fs.closes).toBe(fs.opens);
  });

  it('answers changed when the handle is not the file the lstat saw', async () => {
    const at = dir();
    await write(at, [entry(1)]);
    const fs = countingFs({
      stat: (stats, bigint) => {
        if (!bigint) return stats;
        const other = Object.create(stats as object) as { ino: bigint };
        Object.defineProperty(other, 'ino', { value: (stats as { ino: bigint }).ino + 1n });
        return other;
      },
    });
    const { lookup } = await lookupManifestEntry(at, uuidFor(1), { fs });
    expect(lookup).toEqual({ state: 'unknown', reason: 'archive_changed' });
    expect(fs.closes).toBe(1);
  });

  it('closes every file it opened, and touches nothing for an invalid uuid', async () => {
    const at = dir();
    const path = join(at, MANIFEST_FILE);
    const hooked = hookedFs(() => {});
    await expect(lookupManifestEntry(at, 'NOT-A-UUID', { fs: hooked })).rejects.toThrow(
      'invalid uuid',
    );
    await expect(
      lookupManifestEntry(at, 'AAAAAAAA-0000-4000-8000-000000000001', { fs: hooked }),
    ).rejects.toThrow('invalid uuid');
    expect(hooked.calls).toEqual([]);
    const bodies = [
      `{"version":1,"chats":1}\n${JSON.stringify(entry(1))}\n`,
      `{"version":2,"chats":1}\n${JSON.stringify(entry(1))}\n`,
      `{"version":1,"chats":1}\n{"uuid":"${uuidFor(1)}"}\n`,
      `{"version":1,"chats":1}\n${JSON.stringify(entry(2))}\n`,
    ];
    for (const body of bodies) {
      writeFileSync(path, body);
      const fs = countingFs();
      await lookupManifestEntry(at, uuidFor(1), { fs });
      expect(fs.opens).toBe(1);
      expect(fs.closes).toBe(1);
    }
    const slow = countingFs();
    await lookupManifestEntry(at, uuidFor(1), { fs: slow, clock: () => slow.reads * 1_000 });
    expect(slow.closes).toBe(slow.opens);
  });

  it('names no path, uuid or title in what it throws', async () => {
    const at = dir();
    const error = await lookupManifestEntry(at, `${uuidFor(1)}x`).catch((e: unknown) => e);
    expect(String((error as Error).message)).toBe('invalid uuid');
    expect(String(error)).not.toContain(at);
    expect(String(error)).not.toContain(uuidFor(1));
  });

  it('keeps the event loop moving through a full archive manifest', async (context) => {
    const at = dir();
    const entries = Array.from({ length: 100_000 }, (_, i) => entry(i + 1));
    await write(at, entries);
    entries.length = 0;
    const times: number[] = [];
    const timed = async (uuid: string) => {
      const start = performance.now();
      const { lookup } = await lookupManifestEntry(at, uuid, { clock: () => 0 });
      times.push(performance.now() - start);
      return lookup;
    };
    const { result, verdict } = await gateLoopDelay(async () => [
      await timed(uuidFor(100_000)),
      await timed(uuidFor(200_000)),
    ]);
    expect(result[0]!.state).toBe('found');
    expect(result[1]).toEqual({ state: 'absent' });
    // Recorded in the acceptance record.
    process.stdout.write(
      `manifest lookup at 100,000 entries: last ${times[0]!.toFixed(1)} ms, absent ${times[1]!.toFixed(1)} ms; ${verdict.summary}\n`,
    );
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  }, 120_000);

  it('lets a manifest rename finish while a lookup holds the file', async () => {
    const at = dir();
    await write(at, [entry(1), entry(2)]);
    let renames = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The lookup holds the file open for 400 ms on its first scan read.
    const slow = countingFs({
      onRead: async (n) => {
        if (n === 2) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          release();
        }
      },
    });
    const writer: ArchiveFs = {
      ...nodeArchiveFs,
      rename: async (from, to) => {
        renames++;
        return nodeArchiveFs.rename(from, to);
      },
    };
    const lookup = lookupManifestEntry(at, uuidFor(2), { fs: slow, clock: () => 0 });
    while (slow.reads < 2) await new Promise((resolve) => setImmediate(resolve));
    const replaced = writeManifest(
      writer,
      at,
      new Map([[uuidFor(3), entry(3)]]),
      realRenameRetry(process.platform),
    );
    const [found, outcome] = await Promise.all([lookup, replaced]);
    await held;
    expect(found.lookup.state).toBe('found');
    expect(outcome).toBe('done');
    process.stdout.write(`manifest rename beside a held lookup: ${renames} attempt(s)\n`);
    if (process.platform !== 'win32') expect(renames).toBe(1);
  });
});
