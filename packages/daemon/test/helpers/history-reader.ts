/**
 * Helpers for the archive reader tests (memory and history M6). Every archive
 * is written by M4's real import through `archiveWorld`, never by hand. The
 * file layer wraps `node:fs` and counts every byte read, and can serve one
 * path from memory or from a generator instead of the disk, so a test can
 * read a file larger than the disk holds.
 */
import { readFileSync } from 'node:fs';
import {
  nodeTextReaderFs,
  type TextHandle,
  type TextReaderFs,
  type TextStats,
} from '../../src/history/archive/text-reader.js';
import { rebuildOffsets } from '../../src/history/archive/offsets-rebuild.js';
import type { ArchiveReadDeps } from '../../src/history/archive/reader.js';
import type { HistoryPaths } from '../../src/history/paths.js';
import { noWaitRetry, PROFILE } from './history-archive.js';

/** Bytes a virtual file serves at a position. */
export type VirtualBytes = (position: number, length: number) => Buffer;

export interface CountingFs extends TextReaderFs {
  /** Bytes read through every handle, by path. */
  readonly bytes: Map<string, number>;
  /** Largest single read. */
  largest: number;
  total(path?: string): number;
  /** Serve `path` from `bytes` with `size`, keeping the real file's identity for the guard. */
  serve(path: string, size: number, bytes: VirtualBytes): void;
  /** Make the opened handle of `path` report another inode. */
  swap(path: string): void;
}

export function countingFs(base: TextReaderFs = nodeTextReaderFs): CountingFs {
  const bytes = new Map<string, number>();
  const virtual = new Map<string, { size: number; bytes: VirtualBytes }>();
  const swapped = new Set<string>();
  const fs: CountingFs = {
    bytes,
    largest: 0,
    total(path) {
      if (path !== undefined) return bytes.get(path) ?? 0;
      let sum = 0;
      for (const value of bytes.values()) sum += value;
      return sum;
    },
    serve(path, size, source) {
      virtual.set(path, { size, bytes: source });
    },
    swap(path) {
      swapped.add(path);
    },
    async lstat(path) {
      const stats = await base.lstat(path);
      const served = virtual.get(path);
      if (!served) return stats;
      return withSize(stats, served.size);
    },
    realpath: (path) => base.realpath(path),
    readdir: (path) => base.readdir(path),
    async open(path) {
      const handle = await base.open(path);
      const served = virtual.get(path);
      const count = (n: number) => {
        bytes.set(path, (bytes.get(path) ?? 0) + n);
        if (n > fs.largest) fs.largest = n;
      };
      const wrapped: TextHandle = {
        async read(buffer, offset, length, position) {
          if (served) {
            const n = Math.max(0, Math.min(length, served.size - position));
            served.bytes(position, n).copy(buffer, offset);
            count(n);
            return { bytesRead: n };
          }
          const result = await handle.read(buffer, offset, length, position);
          count(result.bytesRead);
          return result;
        },
        async stat() {
          const stats = await handle.stat();
          const sized = served ? withSize(stats, served.size) : stats;
          if (!swapped.has(path)) return sized;
          const ino = typeof sized.ino === 'bigint' ? sized.ino + 1n : sized.ino + 1;
          return { ...plain(sized), ino };
        },
        close: () => handle.close(),
      };
      return wrapped;
    },
  };
  return fs;
}

function plain(stats: TextStats): TextStats {
  return {
    size: stats.size,
    dev: stats.dev,
    ino: stats.ino,
    isFile: () => stats.isFile(),
    isDirectory: () => stats.isDirectory(),
    isSymbolicLink: () => stats.isSymbolicLink(),
  };
}

function withSize(stats: TextStats, size: number): TextStats {
  return { ...plain(stats), size };
}

/** Reader deps over `paths`, rebuilding offsets in-process (the route tests use the worker). */
export function readDeps(
  paths: HistoryPaths,
  fs: TextReaderFs,
  rebuilds: string[] = [],
): ArchiveReadDeps {
  return {
    paths,
    text: { fs },
    rebuild: async (uuid) => {
      rebuilds.push(uuid);
      await rebuildOffsets(
        { profilesDir: paths.profilesDir, profile: PROFILE, uuid },
        { text: { fs }, retry: noWaitRetry(process.platform) },
      );
    },
  };
}

/** The bytes of a file, for comparing ranges. */
export const fileBytes = (path: string): Buffer => readFileSync(path);
