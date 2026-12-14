import { deleteEnvNames } from '@puddle/shared/node/platform';
import { agentEnv, execAgent } from '../agent-process.js';
import { AgentLaunchError } from '../launch-error.js';
import { cliVersion, versionAtLeast } from '../lifecycle-version.js';
import type { CliVersion } from '../version-cache.js';
import { ANTIGRAVITY_UNSET_ENV, antigravityAccountEnv } from './account-env.js';

/**
 * Antigravity's sign-in, as Puddle can judge it (K23).
 *
 * The sign-in is the computer user's, kept in the OS credential store and
 * shared with the Antigravity app and IDE (research in Google's docs, not seen
 * live). Puddle never opens that store or any credential file. It asks
 * `agy login --status`, documented from 1.5.28 to exit 0 when signed in and 1
 * when not, and observed to exit 1 with "not signed in" on a fresh 1.5.30 home
 * (2026-12-13). Puddle never runs `agy logout`, which would sign the app out
 * too.
 *
 * The login itself is `agy login --no-browser`, run in an empty folder inside
 * the account (`loginFolder`): it prints an address the owner opens himself and
 * waits for the code he pastes back. Nothing is opened on the host, and Puddle
 * never types the code.
 */

/** The login terminal's working folder inside the account. */
export const ANTIGRAVITY_LOGIN_FOLDER = { name: 'puddle-login' } as const;

/** Shown verbatim above the login terminal. */
export const ANTIGRAVITY_LOGIN_HINT =
  'This is the Antigravity sign-in of this computer user, shared with the Antigravity app. ' +
  'Signing out there signs Puddle out too, and Puddle never signs out itself. ' +
  'Open the sign-in address below in your own browser, then paste the authorisation code here. ' +
  'The window closes by itself once Antigravity reports the sign-in.';

/** `login --status` and `--no-browser` exist from 1.5.28 (Google's changelog). */
export const ANTIGRAVITY_MINIMUM_VERSION = [1, 5, 28] as const;

const STATUS_TIMEOUT_MS = { posix: 5_000, win32: 10_000 };

const UNKNOWN = 'Antigravity did not say whether it is signed in';

export interface SignedInOptions {
  /** The daemon's environment, which the account's variables replace. */
  base?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

/**
 * True on exit 0 and false on exit 1 of `agy login --status`, run with the
 * account's environment and nothing inherited that could sign in past it.
 * Any other answer, a timeout, a missing agy or one older than 1.5.28 (which
 * would not know the flag) throws, so callers keep what they knew. An agy too
 * old, or whose version cannot be read, throws an `AgentLaunchError` saying
 * which (K23 review), so the guard before a launch shows it as it is. The
 * error never repeats the command's output.
 */
export async function antigravitySignedIn(
  configDir: string,
  options: SignedInOptions = {},
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const base = options.base ?? process.env;
  const env = agentEnv(antigravityAccountEnv({ config_dir: configDir }, base, platform), platform, {
    ...base,
  });
  deleteEnvNames(env, ANTIGRAVITY_UNSET_ENV, platform);
  const refusal = antigravityVersionRefusal(await antigravityVersion(env, platform), 'sign-in');
  if (refusal !== null) throw new AgentLaunchError(refusal);
  const failure = await execAgent(
    'agy',
    ['login', '--status'],
    {
      env,
      timeout:
        options.timeoutMs ??
        (platform === 'win32' ? STATUS_TIMEOUT_MS.win32 : STATUS_TIMEOUT_MS.posix),
      maxBuffer: 64 * 1024,
    },
    platform,
  ).then(
    () => null,
    // The caught error holds the command's output, so it is never rethrown.
    (error: unknown) => error as { code?: unknown; killed?: unknown; signal?: unknown },
  );
  if (failure === null) return true;
  if (failure.code === 1 && failure.killed !== true && failure.signal == null) return false;
  throw new Error(UNKNOWN);
}

/**
 * What `agy --version`, run with `env`, says (K23 review): 1.5.28 or newer, an
 * older version (named), or nothing readable in time (missing, failed, too
 * slow or unparsable), which is never taken for an old agy.
 */
export type AntigravityVersion =
  | { state: 'supported'; version: CliVersion }
  | { state: 'older'; version: string }
  | { state: 'unreadable' };

export async function antigravityVersion(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Promise<AntigravityVersion> {
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) defined[key] = value;
  const found = await cliVersion('agy', ['--version'], defined, false, undefined, platform);
  if (found === null) return { state: 'unreadable' };
  return versionAtLeast(found, ANTIGRAVITY_MINIMUM_VERSION)
    ? { state: 'supported', version: found }
    : { state: 'older', version: found.join('.') };
}

/** Why this agy cannot launch (`launch`) or report its sign-in (`sign-in`), or null when it can. */
export function antigravityVersionRefusal(
  observed: AntigravityVersion,
  purpose: 'launch' | 'sign-in',
): string | null {
  const minimum = ANTIGRAVITY_MINIMUM_VERSION.join('.');
  if (observed.state === 'supported') return null;
  if (observed.state === 'older')
    return purpose === 'launch'
      ? `Antigravity CLI ${observed.version} is installed, and ${minimum} or newer is needed. Run agy update.`
      : `Antigravity CLI ${observed.version} is installed, and ${minimum} or newer is needed to report its sign-in. Run agy update.`;
  return purpose === 'launch'
    ? `Could not read agy's version: agy --version named none in time. Antigravity CLI ${minimum} or newer is needed, so run agy --version to check it.`
    : `Could not read agy's version, so its sign-in was not asked. Antigravity CLI ${minimum} or newer is needed, so run agy --version to check it.`;
}
