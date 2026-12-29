import { scrubbedEnv } from './usage-cli.js';

/**
 * The environment for Puddle's own short `claude` checks (the usage probe, the
 * parity login check, the connectors list), pointed at one account.
 *
 * An ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the environment takes auth
 * precedence over the subscription login (verified 2.1.209), so `/usage` omits
 * the windows and `auth status` could describe the key rather than the account.
 * Both are removed, along with the CLAUDECODE and CLAUDE_CODE_* nested-session
 * markers a development daemon may have inherited. After the scrub Claude
 * Code's agent view is set off (`agent-view.ts`, peer agents X53).
 *
 * It is the usage probe's `scrubbedEnv`, which also handles Windows, where
 * environment names are case-insensitive.
 */
export function scrubbedClaudeEnv(configDir: string): Record<string, string | undefined> {
  return scrubbedEnv(configDir);
}
