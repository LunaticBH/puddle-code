import { randomBytes } from 'node:crypto';
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { git } from '../../git/exec.js';
import type { SharedLaunchContext } from '../adapter.js';
import { ForeignPathError, assertNotSymlink } from '../accounts/owned-dir.js';
import { ensureRealDir } from '../accounts/shared-files.js';
import { claudeSettingProblem } from './settings-rules.js';

/**
 * Per-repository shared memory (SPEC §5, "Shared profile config").
 *
 * Claude keeps auto memory in `<config>/projects/<key>/memory/` unless the
 * `autoMemoryDirectory` setting names another folder. The setting is honoured
 * from any settings file, `--settings` included (docs, settings reference and
 * memory pages, checked 2026-12-05). While a profile's shared config is on,
 * the pre-launch step writes `<config>/puddle-launch/<session-id>.json` with
 * `autoMemoryDirectory` set to `shared/claude-code/memory/<key>`, and the
 * adapter passes that file with `--settings` at launch and resume. So every
 * account keeps one memory per repository inside the profile's shared folder,
 * and the account's own `settings.json` never holds the key. One user-scope
 * value would put every project's memory in one folder.
 *
 * The file also carries the retention floor, so a launch keeps it even when
 * `settings.json` was raced or became unreadable. The floor in `settings.json`
 * stays required for the usage probe and for a TUI started outside Puddle.
 *
 * `<key>` is Claude's project directory name for the repository: the real
 * path of the main repository root with every character that is not a letter
 * or digit replaced by `-`. Claude 2.1.209 named the store of `/private/tmp/x`
 * `-private-tmp-x`, and stored a linked worktree's conversations under the
 * main root's name (share.ts). The docs say a longer name is cut to 200
 * characters with a hash added. Puddle cannot reproduce that hash, so such a
 * repository gets no file and its memory stays in the store.
 *
 * Not checked on the binary: that `--settings` merges with the account's
 * `settings.json` rather than replacing it (Puddle's hooks must stay in
 * effect), that `autoMemoryDirectory` from it is honoured, and that Claude
 * writes memory there on both accounts. These need a signed-in account.
 */

export const LAUNCH_SETTINGS_DIR = 'puddle-launch';

/** Claude escapes at most this many characters before adding its own hash. */
const MAX_KEY_LENGTH = 200;

/** Session ids are UUIDs. Anything else could name another path. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

/** Claude's project directory name for `path`, or null when it would add a hash. */
export function claudeProjectKey(path: string): string | null {
  const key = path.replace(/[^a-zA-Z0-9]/g, '-');
  return key.length <= MAX_KEY_LENGTH ? key : null;
}

/**
 * The store key of the repository holding `cwd`: the key of the real path of
 * its main repository root. A linked worktree and a subdirectory map to the
 * main root. Outside a repository, the real path of `cwd` itself. Null when
 * the key would be hashed or the repository has no main working tree.
 */
export async function claudeStoreKey(cwd: string): Promise<string | null> {
  let root: string;
  try {
    const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd,
      timeoutMs: 10_000,
    });
    const absolute = resolve(cwd, common);
    // A bare repository has no main working tree to name the store after.
    if (basename(absolute) !== '.git') return null;
    root = dirname(absolute);
  } catch {
    root = cwd;
  }
  return claudeProjectKey(realpathSync(root));
}

/** `<config>/puddle-launch/<session-id>.json`. Throws on an id that is not a plain name. */
export function launchSettingsPath(configDir: string, sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new Error('session id is not a plain name');
  return join(configDir, LAUNCH_SETTINGS_DIR, `${sessionId}.json`);
}

/**
 * `--settings <file>` when the daemon wrote a per-launch file for the session
 * as a regular file in a real folder, otherwise nothing. A planted link is
 * never passed on.
 */
export function launchSettingsArgs(configDir: string | undefined, sessionId: string): string[] {
  if (configDir === undefined || !SESSION_ID.test(sessionId)) return [];
  const file = launchSettingsPath(configDir, sessionId);
  try {
    if (lstatSync(dirname(file)).isSymbolicLink()) return [];
    return lstatSync(file).isFile() ? ['--settings', file] : [];
  } catch {
    return [];
  }
}

/**
 * Writes the session's per-launch settings file, or removes it when shared
 * config is off (`sharedDir` null). Runs under the core's (profile, agent)
 * mutex, with the config dir and shared folder already checked as Puddle's.
 * Throws, writing no file, when the repository has no key Puddle can compute
 * or a folder involved is a link.
 */
export async function writeClaudeLaunchSettings(
  configDir: string,
  launch: SharedLaunchContext,
): Promise<void> {
  const file = launchSettingsPath(configDir, launch.sessionId);
  if (launch.sharedDir === null) {
    removeLaunchSettings(file);
    return;
  }
  const key = await claudeStoreKey(launch.launchDir);
  if (key === null) {
    removeLaunchSettings(file);
    throw new Error(
      `no shared memory folder for ${launch.launchDir}: its path is too long for a key Puddle can compute, so memory stays in the conversation store`,
    );
  }
  const settings = {
    autoMemoryDirectory: join(launch.sharedDir, 'memory', key),
    cleanupPeriodDays: launch.retentionDays,
  };
  for (const [name, value] of Object.entries(settings)) {
    const problem = claudeSettingProblem(name, value);
    if (problem) throw new Error(`${name} ${String(value)} refused: ${problem}`);
  }
  ensureRealDir(join(launch.sharedDir, 'memory'));
  // The account's own store directory counts only while it is a real one. An
  // adopted one is a link to the canonical store, which comes first anyway.
  const own = join(configDir, 'projects', key);
  ensureMemoryFolder(settings.autoMemoryDirectory, [
    join(launch.storeRoot, key, 'memory'),
    ...(isRealDir(own) ? [join(own, 'memory')] : []),
  ]);
  ensureRealDir(dirname(file));
  assertNotSymlink(file);
  const temporary = join(dirname(file), `.${launch.sessionId}.${randomBytes(6).toString('hex')}`);
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Removes the session's file. A link or folder in its place is refused, not followed. */
function removeLaunchSettings(file: string): void {
  try {
    if (lstatSync(dirname(file)).isSymbolicLink()) {
      throw new ForeignPathError(dirname(file), 'is a symlink Puddle did not create');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isFile()) throw new ForeignPathError(file, 'not a file Puddle wrote');
  unlinkSync(file);
}

/**
 * The repository's shared memory folder. The first time it is used, the
 * first source that is a real directory (the canonical store's `memory/`,
 * then the launching account's own one for a repository the store has not
 * adopted) is copied into a private staging folder, which is then renamed
 * into place. Copy, never move. An existing folder is used as it is, so a
 * file Claude wrote there is never overwritten.
 */
function ensureMemoryFolder(target: string, sources: string[]): void {
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new ForeignPathError(target, 'is a symlink Puddle did not create');
    }
    if (!stat.isDirectory()) throw new ForeignPathError(target, 'not a directory');
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const staging = mkdtempSync(join(dirname(target), `.${basename(target)}.`));
  try {
    const source = sources.find(isRealDir);
    if (source) copyTree(source, staging);
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    // Another launch put the folder in place first: use it.
    if (isRealDir(target)) return;
    throw error;
  }
}

function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Copies directories and regular files. Links and anything else are left out. */
function copyTree(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { mode: 0o700 });
      copyTree(from, to);
    } else if (entry.isFile()) {
      copyFileSync(from, to, constants.COPYFILE_EXCL);
    }
  }
}
