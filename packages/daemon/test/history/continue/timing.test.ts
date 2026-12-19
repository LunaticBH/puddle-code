import type { FileHandle } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import { readContinueSource } from '../../../src/history/continue/source.js';
import { archiveWorld, type ArchiveWorld } from '../../helpers/history-archive.js';
import { build, buildFolder, chatOf, mixedMessage } from '../../helpers/history-continue.js';

/** The node layer with every file and folder sync answered at once, to price the syncs. */
const unsyncedFs: ArchiveFs = {
  ...nodeArchiveFs,
  open: async (...args: Parameters<ArchiveFs['open']>) => {
    const handle = await nodeArchiveFs.open(...args);
    return new Proxy(handle, {
      get(target, key, receiver) {
        if (key === 'sync') return async () => {};
        const value = Reflect.get(target, key, receiver) as unknown;
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    }) as FileHandle;
  },
};

describe('the continue build of 3,000 messages', () => {
  let world: ArchiveWorld;
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  beforeAll(async () => {
    world = archiveWorld();
    const messages = [];
    for (let i = 0; i < 3000; i++) messages.push(mixedMessage(50, i));
    await world.importExport({ conversations: [chatOf(50, messages)] });
  }, 240_000);
  afterAll(() => {
    for (const folder of folders) folder.dispose();
    world?.dispose();
  });

  it('records its time with every sync and with none', async () => {
    const timed = async (fs: ArchiveFs) => {
      const folder = buildFolder();
      folders.push(folder);
      const started = performance.now();
      const result = await build(world, 50, folder.folder, { fs });
      const ms = Math.round(performance.now() - started);
      expect((await readContinueSource(folder.folder)).state).toBe('whole');
      return { ms, parts: result.parts };
    };
    // Unsynced first, so the synced run is not the one paying for a cold cache.
    const unsynced = await timed(unsyncedFs);
    const synced = await timed(nodeArchiveFs);
    expect(synced.parts).toBe(unsynced.parts);
    // Numbers for the acceptance record.
    console.log(
      `continue build 3,000 messages on ${process.platform}: ${synced.ms} ms with every sync, ${unsynced.ms} ms with none, ${synced.parts} parts`,
    );
  }, 300_000);
});
