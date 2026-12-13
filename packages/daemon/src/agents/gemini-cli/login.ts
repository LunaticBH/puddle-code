import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoginVerdict } from '../adapter.js';
import { GEMINI_COMPOSER } from './screen.js';

/**
 * Gemini CLI's sign-in, as Puddle can judge it (K22, read in the 0.73.0 bundle).
 *
 * Gemini has no status command. Google writes `google_accounts.json` before
 * its browser step and `oauth_creds.json` even when it then refuses the
 * client, and the auth picker records `security.auth.selectedType` as soon as
 * a method is chosen. So the files are a presence-only check
 * (`loginCheck: 'presence'`): only Gemini's own screen, its composer with no
 * auth error, confirms a sign-in during a login.
 *
 * The credential files are never opened: `oauth_creds.json`,
 * `gemini-credentials.json` and `google_accounts.json` are looked at by
 * `lstat` only. `settings.json` holds no credential and is read, bounded, for
 * the chosen auth type alone.
 */

/** The account's own Gemini directory: `GEMINI_CLI_HOME/.gemini`. */
function geminiDir(configDir: string): string {
  return join(configDir, '.gemini');
}

/**
 * Files whose presence can mean a usable sign-in:
 * - `oauth_creds.json`: a Google sign-in, which serves a Code Assist licence.
 * - `gemini-credentials.json`: the account's encrypted file store, where an
 *   API key goes under `GEMINI_FORCE_FILE_STORAGE=true` (see account-env.ts).
 * - `.gemini/.env` and `.env` at the account's home: the files Gemini loads a
 *   key, project or location from, after the variables Puddle takes out.
 */
function credentialFiles(configDir: string): string[] {
  const dir = geminiDir(configDir);
  return [
    join(dir, 'oauth_creds.json'),
    join(dir, 'gemini-credentials.json'),
    join(dir, '.env'),
    join(configDir, '.env'),
  ];
}

/**
 * What the login watch compares, by size, time and inode only: the credential
 * files, and settings, which the picker writes when a method is chosen (Vertex
 * AI leaves nothing else in the account).
 */
export function geminiLoginEvidence(configDir: string): readonly string[] {
  return [...credentialFiles(configDir), join(geminiDir(configDir), 'settings.json')];
}

/** Settings larger than this are not read for the auth type. */
const SETTINGS_LIMIT = 1024 * 1024;

/** The auth method the picker recorded, or null. Never a credential. */
async function selectedAuthType(configDir: string): Promise<string | null> {
  const path = join(geminiDir(configDir), 'settings.json');
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > SETTINGS_LIMIT) return null;
    const settings: unknown = JSON.parse(await readFile(path, 'utf8'));
    const selected = (settings as { security?: { auth?: { selectedType?: unknown } } })?.security
      ?.auth?.selectedType;
    return typeof selected === 'string' ? selected : null;
  } catch {
    return null;
  }
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The presence-only check. True when a credential file exists, or when Vertex
 * AI is the chosen method and `env` holds what Gemini's validateAuthMethod
 * requires for it: a project and a location. Its express key would come from
 * an account `.env` file, counted above, since `GOOGLE_API_KEY` is taken out
 * of the agent. The chosen method alone never counts. `env` is the daemon's,
 * which the login terminal inherits.
 */
export async function geminiSignedIn(
  configDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  for (const path of credentialFiles(configDir)) if (await present(path)) return true;
  if ((await selectedAuthType(configDir)) !== 'vertex-ai') return false;
  const project = !!env['GOOGLE_CLOUD_PROJECT'] || !!env['GOOGLE_CLOUD_PROJECT_ID'];
  return project && !!env['GOOGLE_CLOUD_LOCATION'];
}

/**
 * A refused or failed sign-in, in 0.73.0's words. The first is the refusal
 * the owner saw on 2026-12-12 after a personal Google sign-in. The rest are
 * the auth dialog's errors (interactiveCli, chunk-ZNXJHYID and chunk-O37JZ627).
 * An MCP server's own failed authentication is not the account's. A start-up
 * banner may name Antigravity on every launch, so that word alone is not one.
 */
const GEMINI_LOGIN_REFUSED: readonly RegExp[] = [
  /This client is no longer supported/,
  /Failed to sign in\./,
  /Failed to authenticate(?! with MCP server)/,
  /Google OAuth error:/,
  /This account requires setting the GOOGLE_CLOUD_PROJECT/,
  /When using (?:Gemini API|Vertex AI)/,
  /Authentication cancelled/,
  /Authentication timed out/,
  /Invalid auth method selected/,
];

/**
 * The login terminal's verdict: refused on a refusal or an auth error, signed
 * in when the composer shows, which Gemini draws only once no auth, trust or
 * restart dialog is open, and pending otherwise.
 */
export function geminiLoginScreen(screen: string): LoginVerdict {
  if (GEMINI_LOGIN_REFUSED.some((pattern) => pattern.test(screen))) return 'refused';
  if (GEMINI_COMPOSER.some((pattern) => pattern.test(screen))) return 'signed_in';
  return 'pending';
}

/**
 * The login runs in this empty folder inside the account, not in Puddle's
 * home, and trusts it for the login alone. Sessions get no such variable:
 * Gemini still asks the user before trusting their project.
 */
export const GEMINI_LOGIN_FOLDER = {
  name: 'puddle-login',
  env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
} as const;

/**
 * The login dialog's guidance. Vertex AI signs in through the host's gcloud
 * application-default credentials, which google-auth-library reads from HOME
 * or APPDATA, not the account (0.73.0 bundle), because a key file named by
 * `GOOGLE_APPLICATION_CREDENTIALS` is taken out of the agent. The login watch
 * closes a first sign-in, while a re-login of a signed-in account is the
 * user's to end: `/auth` opens Gemini's sign-in picker and `/quit` (or
 * `/exit`) leaves it (quitCommand and authCommand, read in the bundle).
 */
export const GEMINI_LOGIN_HINT =
  'Gemini CLI signs in with a Gemini API key, a Gemini Code Assist licence (Sign in with Google on a licensed account) or Vertex AI, which needs gcloud application-default credentials on the host and GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION set for the Puddle daemon. Personal Google accounts can no longer use Gemini CLI: Google moved them to Antigravity. A first sign-in closes this window by itself. Already signed in and switching? Type /auth, then type /quit when you are done.';
