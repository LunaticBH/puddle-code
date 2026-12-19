import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { AgentAdapter, MemoryUnavailableReason } from '../../src/agents/adapter.js';
import { claudeMemoryPlaces } from '../../src/agents/claude-code/memory.js';
import type { StoreKey } from '../../src/agents/claude-code/launch-settings.js';

type MemoryPlacesHook = NonNullable<AgentAdapter['memoryPlaces']>;

/**
 * Claude's place layout under the fake agent's own id, with no git and no
 * real config folder. The repository's key is `key`. Each live folder's key
 * comes from `keyOf`, or is `key` too, so by default any live session of a
 * relevant account makes the place busy.
 */
export function fakeMemoryPlaces(
  key = 'fake-key',
  keyOf?: (folder: string, signal?: AbortSignal) => Promise<StoreKey>,
): MemoryPlacesHook {
  return (input) =>
    claudeMemoryPlaces(input, {
      storeKey: async (cwd, options) =>
        cwd === input.repoPath ? { key } : keyOf ? keyOf(cwd, options?.signal) : { key },
    });
}

/** A hook that always answers `unavailable` with `reason`. */
export function unavailableMemoryPlaces(reason: MemoryUnavailableReason): MemoryPlacesHook {
  return async () => ({ state: 'unavailable', reason });
}

/**
 * Helpers for project memory tests (memory and history M18a). Every folder a
 * test plants lies inside its own temporary home. Nothing here reads a real
 * config folder or starts an agent.
 */

/** Makes `dir` and writes each file into it. Names may hold `/` for a subfolder. */
export function plantMemory(dir: string, files: Record<string, string | Buffer> = {}): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

/**
 * Every path under `root` with its type, size and, for a file, its SHA-256,
 * sorted. Links are recorded with their target and never followed, so a test
 * can prove a request created, removed or changed nothing.
 */
export function treeSnapshot(root: string): string[] {
  const lines: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const rel = relative(root, path);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) lines.push(`${rel} link ${readlinkSync(path)}`);
      else if (stat.isDirectory()) {
        lines.push(`${rel} dir`);
        walk(path);
      } else if (stat.isFile()) {
        const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
        lines.push(`${rel} file ${String(stat.size)} ${hash}`);
      } else lines.push(`${rel} other`);
    }
  };
  walk(root);
  return lines.sort();
}

/** A folder link: a junction on Windows, which needs no privilege, a symlink elsewhere. */
export function makeDirLink(target: string, link: string): void {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}
