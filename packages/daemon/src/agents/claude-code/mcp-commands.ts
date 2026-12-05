import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { McpServerCommand } from '../adapter.js';

const MAX_ACCOUNT_FILE = 16 * 1024 * 1024;
const MAX_PROJECT_FILE = 1024 * 1024;

type JsonObject = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Parsed JSON of a bounded regular file, or null. Errors carry no file content,
 * and nothing here is logged: `.claude.json` holds account details.
 */
async function readJson(path: string, limit: number, follow: boolean): Promise<unknown> {
  try {
    const info = follow ? await stat(path) : await lstat(path);
    if (!info.isFile() || info.size > limit) return null;
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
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
 * `.claude.json` is not followed. The project's own `.mcp.json` may be a link.
 */
export async function claudeMcpServerCommands(
  account: Account,
  worktree: string,
): Promise<McpServerCommand[]> {
  const config = await readJson(join(account.config_dir, '.claude.json'), MAX_ACCOUNT_FILE, false);
  const project = await readJson(join(worktree, '.mcp.json'), MAX_PROJECT_FILE, true);
  const projects = isRecord(config) ? config['projects'] : undefined;
  const local = isRecord(projects) ? projects[worktree] : undefined;
  return [
    ...stdioServers(isRecord(config) ? config['mcpServers'] : undefined),
    ...stdioServers(isRecord(local) ? local['mcpServers'] : undefined),
    ...stdioServers(isRecord(project) ? project['mcpServers'] : undefined),
  ];
}
