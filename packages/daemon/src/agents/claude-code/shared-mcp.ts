import { join } from 'node:path';
import type { KeyOverlay } from '../accounts/shared-keys.js';

/** A larger `.claude.json` is one conflict item and is never read. */
export const CLAUDE_JSON_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Claude's shared user-scope MCP servers (SPEC §5, "Shared profile config"):
 * the servers in `shared/claude-code/mcp.json`, `{"mcpServers": {...}}`, are
 * merged by name into the top-level `mcpServers` key of each account's
 * `<config_dir>/.claude.json`. Claude Code 2.1.303 stores user-scope servers
 * there as `{"<name>": {"type": "stdio", "command", "args", "env"}}` (checked
 * 2026-12-05 with `claude mcp add-json --scope user` on a throwaway config
 * dir). Every other key of `.claude.json`, account details included, is
 * passed through in memory and never logged, returned or copied.
 *
 * `claude mcp add-json` is not used: it takes the config only as a command
 * line argument, so a server's secrets would sit in the process table.
 * `claude mcp get` and `list` start each server, so they never read config.
 *
 * The account's own servers are listed as extra, so "Make this the shared
 * version" can add one to `mcp.json`.
 *
 * A `.claude.json` that does not exist is never created, checked at the read
 * the write itself makes: one holding only `mcpServers` would send the account
 * through Claude's onboarding. Claude keeps per-project history in that file,
 * so it can grow large: past 16 MiB it is one conflict and is not read.
 */
export function claudeMcpOverlay(sharedDir: string, configDir: string): KeyOverlay {
  return {
    category: 'mcp_servers',
    ledgerField: 'mcpServers',
    source: join(sharedDir, 'mcp.json'),
    sourceField: 'mcpServers',
    target: join(configDir, '.claude.json'),
    targetField: 'mcpServers',
    listExtra: true,
    requireTarget: true,
    maxTargetBytes: CLAUDE_JSON_MAX_BYTES,
    reserved: {},
    problem: mcpServerProblem,
  };
}

/**
 * Puddle's own rule for a server it writes: a named JSON object with a string
 * `command` (stdio) or a string `url` (http, sse). Claude's own validation of
 * `.claude.json` servers was not checked, so this only keeps out entries no
 * version could start. The reason never repeats a value.
 */
export function mcpServerProblem(name: string, value: unknown): string | null {
  if (name.length === 0) return 'a server needs a name';
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'a server must be a JSON object';
  }
  const server = value as Record<string, unknown>;
  if (typeof server.command === 'string' && server.command.length > 0) return null;
  if (typeof server.url === 'string' && server.url.length > 0) return null;
  return 'a server needs a command or a url';
}
