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
