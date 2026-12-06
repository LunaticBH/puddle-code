import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Account } from '@puddle/shared';
import { withAccountProbe } from '../accounts/probes.js';
import { scrubbedClaudeEnv } from './env.js';

const execFileAsync = promisify(execFile);

/** Where claude.ai connectors are added and removed. Claude Code cannot add them. */
export const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors';

/** At most this many names are kept from one listing. */
const MAX_CONNECTORS = 100;

/**
 * `claude.ai Gmail: https://… - ✓ Connected`. Connectors are named
 * `claude.ai <Name>` where Claude writes per-project toggles
 * (`disabledMcpServers`, docs checked 2026-12-05). Whether `claude mcp list`
 * shows them, and under that name, needs a signed-in account and was not run
 * (acceptance fact 6).
 */
const CONNECTOR_LINE = /^(claude\.ai [^:\n]{1,190}):\s/;

/**
 * The connector names in `claude mcp list` output, each once, in listed order.
 * Every other line is dropped unread: a server line can carry a command with
 * credentials in its arguments.
 */
export function parseConnectorList(stdout: string): string[] {
  const names: string[] = [];
  for (const line of stdout.split('\n')) {
    const match = CONNECTOR_LINE.exec(line.trim());
    if (!match) continue;
    const name = match[1]!.trim();
    if (!names.includes(name)) names.push(name);
    if (names.length >= MAX_CONNECTORS) break;
  }
  return names;
}

/**
 * Runs `claude mcp list` for one account and returns the connector names it
 * shows, or null when the command fails. On 2.1.303 the command starts every
 * configured MCP server for a health check, so it runs only on request. It
 * runs in the account's own Puddle-owned folder, so no project's `.mcp.json`
 * is started, with the scrubbed environment, because connectors load only for
 * a claude.ai login.
 */
export async function listClaudeConnectors(account: Account): Promise<string[] | null> {
  try {
    // Counted as account activity (`accounts/probes.ts`).
    const { stdout } = await withAccountProbe(account.config_dir, () =>
      execFileAsync('claude', ['mcp', 'list'], {
        cwd: account.config_dir,
        env: scrubbedClaudeEnv(account.config_dir),
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      }),
    );
    return parseConnectorList(stdout);
  } catch {
    return null; // no binary, timeout, non-zero exit or too much output
  }
}
