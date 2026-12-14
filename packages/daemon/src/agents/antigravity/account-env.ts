import { chmodSync, lstatSync, mkdirSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { getEnv } from '@puddle/shared/node/platform';

type Environment = Readonly<Record<string, string | undefined>>;

/** The account's own home for Antigravity, a single folder inside its config dir. */
export const ANTIGRAVITY_HOME = 'home';

/** `<config dir>/home`: where Antigravity keeps `.gemini/` for this account. */
export function antigravityHome(configDir: string): string {
  return join(configDir, ANTIGRAVITY_HOME);
}

/**
 * The account's own variables, for the agent, its login and its status check.
 *
 * Antigravity keeps all its files under the user's home. On Windows it finds
 * that home from USERPROFILE alone (observed on 1.5.30, 2026-12-13: with HOME
 * and USERPROFILE pointing at different scratch folders, every file went under
 * USERPROFILE, and nothing was written to APPDATA or LOCALAPPDATA). Elsewhere
 * it is a Go binary, whose home is HOME (read in the release notes, not run on
 * POSIX). Moving that one variable to the account's own folder keeps
 * Antigravity out of the owner's real `~/.gemini`.
 *
 * The owner's git identity has to survive the move, since the agent's tools run
 * git. On Windows HOME is left as it was, and Git for Windows reads HOME first
 * (observed with Git 2.51.0.windows.1). When HOME is unset Git would fall back
 * to HOMEDRIVE plus HOMEPATH, when that is a folder, then to USERPROFILE, which
 * now names the account. So Puddle pins HOME to where Git would have looked
 * before the move. On POSIX HOME itself moves, and `GIT_CONFIG_GLOBAL` names the
 * owner's global git config by path, never opening it. Git then reads that one
 * file where it would otherwise have read both `~/.gitconfig` and the XDG file,
 * so the second is lost when both exist. The owner's SSH keys and known hosts
 * stay where they are (observed on 2026-12-13 with `ssh -G` and a scratch home
 * holding a config for a made-up host): OpenSSH 9.6p1 on Linux ignores HOME,
 * and Windows OpenSSH 9.5p2 ignores HOME and USERPROFILE, both taking the home
 * from the system. Git for Windows' own ssh (OpenSSH 10.0p2) follows HOME,
 * which Windows keeps, or pins as above. macOS was not run.
 *
 * `AGY_CLI_DISABLE_AUTO_UPDATE=true` keeps the CLI from replacing itself in the
 * middle of a session (read in the 1.5.30 help and docs). This is a decision the
 * owner can overrule (docs/acceptance/integration.md, K23).
 */
export function antigravityAccountEnv(
  account: Pick<Account, 'config_dir'>,
  base: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const home = antigravityHome(account.config_dir);
  if (platform === 'win32') {
    const env: Record<string, string> = { USERPROFILE: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
    const gitHome = getEnv(base, 'HOME', platform) === undefined ? windowsGitHome(base) : null;
    if (gitHome !== null) env['HOME'] = gitHome;
    return env;
  }
  const env: Record<string, string> = { HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  if (base['GIT_CONFIG_GLOBAL'] === undefined) {
    const gitConfig = posixGlobalGitConfig(base);
    if (gitConfig !== null) env['GIT_CONFIG_GLOBAL'] = gitConfig;
  }
  return env;
}

/** Git for Windows' home with HOME unset: HOMEDRIVE+HOMEPATH if a folder, else USERPROFILE. */
function windowsGitHome(base: Environment): string | null {
  const drive = getEnv(base, 'HOMEDRIVE', 'win32');
  const path = getEnv(base, 'HOMEPATH', 'win32');
  if (drive && path && isDirectory(`${drive}${path}`)) return `${drive}${path}`;
  return getEnv(base, 'USERPROFILE', 'win32') || null;
}

/** The first global git config file that exists, by Git's own order. */
function posixGlobalGitConfig(base: Environment): string | null {
  const home = base['HOME'] || realHome();
  if (!home) return null;
  const xdg = base['XDG_CONFIG_HOME'];
  for (const candidate of [
    join(home, '.gitconfig'),
    xdg ? join(xdg, 'git', 'config') : join(home, '.config', 'git', 'config'),
  ])
    if (isFile(candidate)) return candidate;
  return null;
}

function realHome(): string | null {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Inherited variables taken out of the agent's environment, its login and its
 * status check (K23). `GEMINI_API_KEY` and `AGY_ADC_AUTH` (a gcloud ADC
 * sign-in) would sign Antigravity in past the computer user's one sign-in
 * (both read in the 1.5.30 docs), and the Google credential variables are
 * those Gemini CLI's adapter removes (K22). `ANTIGRAVITY_*` are what
 * Antigravity hands its own hooks and sidecars: an agent started from inside
 * an Antigravity session must not join that session's conversation or
 * language server. Claude's and Anthropic's variables belong to whatever
 * started the daemon, never to this agent. `AGY_ACCOUNT` stays: it chooses an
 * account inside a provider plugin, not a sign-in. A trailing `*` names every
 * variable with that prefix (deleteEnvNames).
 */
export const ANTIGRAVITY_UNSET_ENV = [
  'GEMINI_API_KEY',
  'AGY_ADC_AUTH',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_ACCESS_TOKEN',
  'GOOGLE_GENAI_USE_GCA',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'CLAUDE*',
  'ANTHROPIC*',
] as const;

/**
 * Makes the account's home folder, private on POSIX, when it is missing. A
 * link or anything else in its place is refused rather than followed, since
 * Antigravity would then write into a folder Puddle did not make.
 */
export function ensureAntigravityHome(configDir: string): void {
  const home = antigravityHome(configDir);
  let info;
  try {
    info = lstatSync(home);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    mkdirSync(home, { mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(home, 0o700);
    return;
  }
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error(`The Antigravity home ${home} is not a folder Puddle made`);
}
