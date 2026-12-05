import { constants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { Account } from '@puddle/shared';
import type { McpServerCommand } from '../adapter.js';

const MAX_ACCOUNT_FILE = 16 * 1024 * 1024;
const MAX_PROJECT_FILE = 1024 * 1024;

type JsonObject = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Parsed JSON of a bounded regular file, or null. The file is opened once
 * without following a final link, and the size check and the read use that
 * same handle, so a file swapped or grown after the check is never read past
 * the bound. Errors carry no file content, and nothing here is logged:
 * `.claude.json` holds account details.
 */
async function readJson(path: string, limit: number): Promise<unknown> {
  let handle: FileHandle | undefined;
  try {
    // Windows has no O_NOFOLLOW: refuse a link up front there instead.
    if (constants.O_NOFOLLOW === undefined && (await lstat(path)).isSymbolicLink()) return null;
    // O_NONBLOCK keeps a FIFO from blocking the open. It changes nothing for a regular file.
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    handle = await open(path, flags);
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) return null;
    // One byte past the size seen, so a file that grew since is refused.
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > info.size) return null;
    return JSON.parse(buffer.subarray(0, length).toString('utf8')) as unknown;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * The project's `.mcp.json` may be a link, as Claude follows one, but only to a
 * file inside the worktree: a repository must not make the daemon read a file
 * elsewhere on the host.
 */
async function readProjectJson(worktree: string): Promise<unknown> {
  try {
    const root = await realpath(worktree);
    const target = await realpath(join(worktree, '.mcp.json'));
    const inside = relative(root, target);
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      return null;
    return await readJson(target, MAX_PROJECT_FILE);
  } catch {
    return null;
  }
}

/** Stdio servers only: an http or sse server is not a local process. */
function stdioServers(servers: unknown): McpServerCommand[] {
  if (!isRecord(servers)) return [];
  const found: McpServerCommand[] = [];
  for (const server of Object.values(servers)) {
    if (!isRecord(server) || typeof server['command'] !== 'string' || !server['command']) continue;
    if (server['type'] !== undefined && server['type'] !== 'stdio') continue;
    const args = server['args'];
    if (args !== undefined && !(Array.isArray(args) && args.every((a) => typeof a === 'string')))
      continue;
    found.push({ command: server['command'], args: (args as string[] | undefined) ?? [] });
  }
  return found;
}

/**
 * The stdio MCP servers Claude would start for this account in this worktree:
 * user scope (top-level `mcpServers` of `<config>/.claude.json`, confirmed on
 * 2.1.303), local scope (`projects["<path>"].mcpServers` in the same file, docs)
 * and project scope (`<worktree>/.mcp.json`, docs). Only commands and arguments
 * leave this function, never `env`, `headers` or another key. A symlinked
 * `.claude.json` is not followed. The project's own `.mcp.json` may be a link
 * to a file inside the worktree.
 */
export async function claudeMcpServerCommands(
  account: Account,
  worktree: string,
): Promise<McpServerCommand[]> {
  const config = await readJson(join(account.config_dir, '.claude.json'), MAX_ACCOUNT_FILE);
  const project = await readProjectJson(worktree);
  const projects = isRecord(config) ? config['projects'] : undefined;
  const local = isRecord(projects) ? projects[worktree] : undefined;
  return [
    ...stdioServers(isRecord(config) ? config['mcpServers'] : undefined),
    ...stdioServers(isRecord(local) ? local['mcpServers'] : undefined),
    ...stdioServers(isRecord(project) ? project['mcpServers'] : undefined),
  ];
}
