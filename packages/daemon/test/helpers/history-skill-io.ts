import { createHash } from 'node:crypto';
import { constants, lstatSync, readFileSync, readdirSync, readlinkSync, type Dir } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  nodeHistorySkillIo,
  type HistorySkillIo,
} from '../../src/agents/claude-code/history-skill/io.js';

/**
 * A counting, fault-injecting file layer for the history skill installer
 * (memory and history M14a). It records every call with its path, including
 * the calls on each file handle and folder it returns, with the bytes each
 * read returned. A fault makes chosen calls throw a given code. A crash makes
 * one mutating call and every later call reject, so no clean-up runs, as when
 * the process dies. Pauses are recorded and never wait.
 */

export interface IoCall {
  readonly op: string;
  readonly path: string;
  /** Bytes a handle read returned, the pause in ms, or the mode a chmod set. */
  readonly value?: number;
  readonly mutating: boolean;
}

export interface RecordingIoOptions {
  /** Forces the platform the installer decides by. */
  platform?: NodeJS.Platform;
  /** Called before each call: a code makes it throw with that code. */
  fault?: (call: IoCall) => string | null;
  /** The 1-based mutating call at which the process "dies". */
  crashAt?: number;
}

export interface RecordingIo {
  readonly io: HistorySkillIo;
  readonly calls: IoCall[];
  /** How many mutating calls were made (a crashed one included). */
  mutations(): number;
  crashed(): boolean;
}

const failure = (code: string, path: string) =>
  Object.assign(new Error(`${code}: injected, ${path}`), { code });

function writes(flags: string | number): boolean {
  if (typeof flags === 'string') return /[wa+]/.test(flags);
  return (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT)) !== 0;
}

export function recordingIo(options: RecordingIoOptions = {}): RecordingIo {
  const calls: IoCall[] = [];
  let mutations = 0;
  let dead = false;
  let counter = 0;
  const base = nodeHistorySkillIo;

  async function step<T>(
    op: string,
    path: string,
    mutating: boolean,
    run: () => Promise<T>,
    value?: number,
  ): Promise<T> {
    const call: IoCall =
      value === undefined ? { op, path, mutating } : { op, path, value, mutating };
    calls.push(call);
    if (dead) throw failure('ECRASHED', path);
    if (mutating) {
      mutations += 1;
      if (options.crashAt !== undefined && mutations >= options.crashAt) {
        dead = true;
        throw failure('ECRASHED', path);
      }
    }
    const code = options.fault?.(call);
    if (code) throw failure(code, path);
    return run();
  }

  function wrapHandle(path: string, handle: FileHandle): FileHandle {
    const wrapped = {
      stat: () => step('stat', path, false, () => handle.stat()),
      read: async (buffer: Buffer, offset: number, length: number, position: number) => {
        const result = await step('read', path, false, () =>
          handle.read(buffer, offset, length, position),
        );
        calls.push({ op: 'read-result', path, value: result.bytesRead, mutating: false });
        return result;
      },
      write: (buffer: Buffer, offset: number, length: number, position: number) =>
        step('write', path, true, () => handle.write(buffer, offset, length, position)),
      sync: () => step('sync', path, true, () => handle.sync()),
      // The mode is the call's value, so a test can read what was set (F3).
      chmod: (mode: number) => step('chmod', path, true, () => handle.chmod(mode), mode),
      close: async () => {
        try {
          await step('close', path, false, async () => undefined);
        } finally {
          // The real handle is always released, so a "crashed" run leaks no descriptor.
          await handle.close().catch(() => undefined);
        }
      },
    };
    return wrapped as unknown as FileHandle;
  }

  function wrapDir(path: string, dir: Dir): Dir {
    const wrapped = {
      read: () => step('dir-read', path, false, () => dir.read()),
      close: async () => {
        try {
          await step('dir-close', path, false, async () => undefined);
        } finally {
          await dir.close().catch(() => undefined);
        }
      },
    };
    return wrapped as unknown as Dir;
  }

  const io: HistorySkillIo = {
    platform: options.platform ?? process.platform,
    lstat: (path) => step('lstat', path, false, () => base.lstat(path)),
    opendir: async (path) =>
      wrapDir(path, await step('opendir', path, false, () => base.opendir(path))),
    open: async (path, flags, mode) =>
      wrapHandle(path, await step('open', path, writes(flags), () => base.open(path, flags, mode))),
    mkdir: (path, mode) => step('mkdir', path, true, () => base.mkdir(path, mode)),
    rename: (from, to) => step('rename', `${from} -> ${to}`, true, () => base.rename(from, to)),
    rm: (path, opts) => step('rm', path, true, () => base.rm(path, opts)),
    rmdir: (path) => step('rmdir', path, true, () => base.rmdir(path)),
    pause: async (ms) => {
      calls.push({ op: 'pause', path: '', value: ms, mutating: false });
      if (dead) throw failure('ECRASHED', '');
    },
    random: () => {
      counter += 1;
      return counter.toString(16).padStart(12, '0');
    },
  };
  return { io, calls, mutations: () => mutations, crashed: () => dead };
}

/** One entry of a tree snapshot. */
export interface TreeEntry {
  readonly kind: 'dir' | 'file' | 'link' | 'other';
  readonly size: number;
  readonly mtimeMs: number;
  /** SHA-256 of a file, the target of a link. */
  readonly content: string | null;
}

/**
 * Every path under `root` (relative, with forward slashes) with its kind,
 * size, modification time and SHA-256. Links and junctions are recorded with
 * their target and never followed.
 */
export function treeSnapshot(root: string): Record<string, TreeEntry> {
  const out: Record<string, TreeEntry> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const key = relative(root, path).split('\\').join('/');
      const stats = lstatSync(path);
      if (stats.isSymbolicLink()) {
        out[key] = { kind: 'link', size: 0, mtimeMs: 0, content: readlinkSync(path) };
      } else if (stats.isDirectory()) {
        out[key] = { kind: 'dir', size: 0, mtimeMs: stats.mtimeMs, content: null };
        walk(path);
      } else if (stats.isFile()) {
        out[key] = {
          kind: 'file',
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          content: createHash('sha256').update(readFileSync(path)).digest('hex'),
        };
      } else {
        out[key] = { kind: 'other', size: stats.size, mtimeMs: stats.mtimeMs, content: null };
      }
    }
  };
  walk(root);
  return out;
}

/** A snapshot without times or folder sizes: what is there and what it holds. */
export function treeContents(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, entry] of Object.entries(treeSnapshot(root)))
    out[path] = entry.content === null ? entry.kind : `${entry.kind}:${entry.content}`;
  return out;
}
