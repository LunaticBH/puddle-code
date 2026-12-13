import type { Account } from '@puddle/shared';

/**
 * The account's own variables, for interactive and headless launches alike.
 * `GEMINI_FORCE_FILE_STORAGE=true` keeps an API key in the encrypted
 * `<home>/.gemini/gemini-credentials.json` instead of the OS keychain, where
 * every account on the machine shares one "gemini-cli-api-key" entry (0.73.0
 * bundle, KeychainService and HybridTokenStorage). Read in the bundle, not run.
 * `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE` is never set: Google sign-in keeps its
 * `oauth_creds.json`, which the sign-in check looks for.
 */
export function geminiAccountEnv(account: Pick<Account, 'config_dir'>): Record<string, string> {
  return { GEMINI_CLI_HOME: account.config_dir, GEMINI_FORCE_FILE_STORAGE: 'true' };
}

/**
 * Inherited variables taken out of the agent's environment (K22), each read in
 * the 0.73.0 bundle. An inherited key, credential file or token, or an auth
 * switch, wins over what the account stored (createContentGeneratorConfig,
 * getAuthTypeFromEnv, initOauthClient). They are removed, not emptied, and
 * that is what lets a `.env` supply them again: Gemini's loadEnvironment
 * fills only variables that are absent, from the first `.env` (or trusted
 * `.gemini/.env`) found walking up from the working folder, then from the
 * account's own `<home>/.gemini/.env` or `<home>/.env`. The account's file is
 * a sign-in the presence check counts, which an empty value would block. So
 * would it block a `.env` in the project or a folder above it, the real home
 * included, which today reaches every account working below it. Removal is a
 * decision the owner can overrule (docs/acceptance/integration.md, K22 and its
 * review fixes). `CI` and
 * `GITHUB_ACTIONS` set to "true" make the TUI headless (isHeadlessMode), the
 * nested-session flags refuse an interactive launch, and an inherited
 * `GEMINI_FORCE_ENCRYPTED_FILE_STORAGE` would move Google sign-in out of
 * `oauth_creds.json`. Project and location variables stay: they choose a
 * project, not an account.
 */
export const GEMINI_UNSET_ENV = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_ACCESS_TOKEN',
  'GOOGLE_GENAI_USE_GCA',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GEMINI_FORCE_ENCRYPTED_FILE_STORAGE',
  'CI',
  'GITHUB_ACTIONS',
  'GEMINI_CLI_IN_SHELL',
  'GEMINI_CLI_NESTED_SESSION',
] as const;
