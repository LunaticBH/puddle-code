/**
 * The environment for Puddle's own short `claude` checks (the usage probe, the
 * parity login check, the connectors list), pointed at one account.
 *
 * An ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the environment takes auth
 * precedence over the subscription login (verified 2.1.209), so `/usage` omits
 * the windows and `auth status` could describe the key rather than the account.
 * Both are removed, along with the CLAUDECODE and CLAUDE_CODE_* nested-session
 * markers a development daemon may have inherited.
 */
export function scrubbedClaudeEnv(configDir: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env['ANTHROPIC_API_KEY'];
  delete env['ANTHROPIC_AUTH_TOKEN'];
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) delete env[key];
  }
  env['CLAUDE_CONFIG_DIR'] = configDir;
  return env;
}
