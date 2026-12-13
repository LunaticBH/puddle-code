import { open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { sameNativeCwd } from '../native-cwd.js';

/**
 * Native project buckets can be symlinked into a profile's shared store.
 * `linked` says the file was reached through a link (a symlinked or, on
 * Windows, junctioned bucket, or a symlinked file), so other accounts of the
 * profile can read it too. Node reports a junction as a symbolic link.
 */
export async function* transcriptEntries(
  configDir: string,
): AsyncGenerator<{ path: string; linked: boolean }> {
  const root = join(configDir, 'projects');
  const projects = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const project of projects) {
    if (!project.isDirectory() && !project.isSymbolicLink()) continue;
    const directory = join(root, project.name);
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries)
      if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.jsonl'))
        yield {
          path: join(directory, entry.name),
          linked: project.isSymbolicLink() || entry.isSymbolicLink(),
        };
  }
}

export async function* transcriptFiles(configDir: string): AsyncGenerator<string> {
  for await (const { path } of transcriptEntries(configDir)) yield path;
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The conversation ref a transcript path names, or null when its name is not
 * a UUID. Claude names each conversation by its session id, which must be a
 * UUID (`--session-id`, Claude Code 2.1.208). Another `*.jsonl` (a copy kept
 * after a merge conflict, a stray file) is therefore never a conversation, and
 * a ref taken from it would not resume the conversation it came from. How
 * `--resume` treats such a name (it also accepts a session name) is not verified.
 */
export function transcriptRef(path: string): string | null {
  const name = basename(path);
  if (!name.endsWith('.jsonl')) return null;
  const ref = name.slice(0, -'.jsonl'.length);
  return CONVERSATION_ID.test(ref) ? ref : null;
}

export async function transcriptHead(handle: FileHandle): Promise<string> {
  const buffer = Buffer.allocUnsafe(16_384);
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
  return buffer.toString('utf8', 0, bytesRead);
}

/** Recovery preserves newest-matching-cwd selection without reading transcript bodies. */
export async function discoverClaudeRef(
  configDir: string,
  worktreePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const targets = new Set([worktreePath]);
  const canonical = await realpath(worktreePath).catch(() => null);
  if (canonical) targets.add(canonical);
  // Exact on POSIX; Windows records `C:\…` however the worktree was spelt.
  const matchesTarget = (cwd: string) =>
    [...targets].some((target) => sameNativeCwd(cwd, target, platform));
  let best: { ref: string; mtime: number } | null = null;
  for await (const path of transcriptFiles(configDir)) {
    const ref = transcriptRef(path);
    if (!ref) continue;
    const file = await open(path, 'r').catch(() => null);
    if (!file) continue;
    try {
      const head = await transcriptHead(file);
      const matches = head
        .split('\n')
        .slice(0, 10)
        .some((line) => {
          try {
            const value: unknown = JSON.parse(line);
            return (
              !!value &&
              typeof value === 'object' &&
              'cwd' in value &&
              typeof value.cwd === 'string' &&
              matchesTarget(value.cwd)
            );
          } catch {
            return false;
          }
        });
      if (!matches) continue;
      const { mtimeMs } = await file.stat();
      if (!best || mtimeMs > best.mtime) best = { ref, mtime: mtimeMs };
    } catch {
      // Native writers can remove or replace a file while discovery is running.
    } finally {
      await file.close();
    }
  }
  return best?.ref ?? null;
}
