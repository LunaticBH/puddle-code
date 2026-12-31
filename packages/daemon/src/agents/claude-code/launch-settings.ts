import { randomBytes } from 'node:crypto';
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { GitError, git } from '../../git/exec.js';
import type { SharedLaunchContext } from '../adapter.js';
import { readJsonFile } from '../accounts/json-file.js';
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
 * The file also carries `cleanupPeriodDays`, at least the retention floor, so
 * a launch keeps the floor even when `settings.json` was raced. Command-line
 * settings outrank user, project and local settings (docs, settings
 * precedence, checked 2026-12-05), so the value is never lower than one those
 * files hold. The floor in `settings.json` stays required for the usage probe
 * and for a TUI started outside Puddle.
 *
 * `<key>` is Claude's project directory name for the repository: the real
 * path of the main repository root with every character that is not a letter
 * or digit replaced by `-`. Claude 2.1.209 named the store of `/private/tmp/x`
 * `-private-tmp-x`. For a linked worktree 2.1.303 keeps auto memory under the
 * main root's name and the worktree's transcripts under the worktree's own
 * (check 7 in docs/acceptance/host/account-switching.md, a run with no login), so
 * this key names the memory folder, not always the folder that holds a
 * session's conversation. A name longer than 200 characters keeps its first
 * 200 and gains `-` and six more characters, a hash in the docs, seen on
 * 2.1.303 in check 7. Puddle cannot reproduce that hash, so such a repository
 * gets no file and its memory stays in the store.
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

/** Why a repository has no store key Puddle can compute. */
export type StoreKeyGap = 'hashed' | 'bare' | 'no-main-worktree';

export type StoreKey = { key: string } | { key: null; reason: StoreKeyGap };

/** Messages are fixed text, so a notice never repeats git output. */
const GAP_MESSAGES: Readonly<Record<StoreKeyGap, string>> = {
  hashed: 'its path is too long for a key Puddle can compute',
  bare: 'it is a bare repository, with no working tree to name a memory folder after',
  'no-main-worktree':
    'it is a linked worktree whose main working tree Puddle cannot locate (a bare repository, a submodule or a separate git dir)',
};

/**
 * git's messages in English, so its "not a git repository" answer can be
 * recognised. `signal` ends the git process early (project memory, M18a).
 */
function gitOptions(cwd: string, signal?: AbortSignal) {
  return {
    cwd,
    timeoutMs: 10_000,
    env: { ...process.env, LC_ALL: 'C' },
    ...(signal ? { signal } : {}),
  };
}

/**
 * The store key of the repository holding `cwd`: the key of the real path of
 * its main repository root. A linked worktree and a subdirectory map to the
 * main root. Outside a repository, the real path of `cwd` itself. A reason
 * instead of a key when the key would be hashed, `cwd` is in a bare
 * repository, or `cwd` is a linked worktree whose common git dir is not the
 * main tree's `.git` (a bare repository, a submodule or a separate git dir),
 * so its main working tree is not known.
 *
 * Only git's own "not a git repository" answer means "outside a repository".
 * Any other failure (a timeout, no git binary, a lock or ownership error) is
 * rethrown: falling back to `cwd` for a linked worktree would name a new,
 * empty memory folder and fork the repository's memory without notice.
 *
 * `options.signal` is passed to both git calls, so an aborted call rejects.
 * Launches pass none (project memory's live folders do, M18a).
 */
export async function claudeStoreKey(
  cwd: string,
  options: { signal?: AbortSignal } = {},
): Promise<StoreKey> {
  let root: string;
  let lines: string[];
  try {
    const output = await git(
      [
        'rev-parse',
        '--path-format=absolute',
        '--is-bare-repository',
        '--git-dir',
        '--git-common-dir',
      ],
      gitOptions(cwd, options.signal),
    );
    lines = output.split('\n');
  } catch (error) {
    if (!notARepository(error)) throw error;
    lines = [];
  }
  if (lines.length === 0) {
    root = cwd;
  } else {
    const [bare, gitDir, common] = lines;
    if (bare === 'true') return { key: null, reason: 'bare' };
    if (gitDir === undefined || common === undefined) {
      throw new Error(`git rev-parse gave no git dir for ${cwd}`);
    }
    if (resolve(cwd, gitDir) === resolve(cwd, common)) {
      // The main working tree itself, wherever its git dir lives.
      root = await git(['rev-parse', '--show-toplevel'], gitOptions(cwd, options.signal));
    } else {
      const absolute = resolve(cwd, common);
      if (basename(absolute) !== '.git') return { key: null, reason: 'no-main-worktree' };
      root = dirname(absolute);
    }
  }
  const key = claudeProjectKey(realpathSync(root));
  return key === null ? { key: null, reason: 'hashed' } : { key };
}

function notARepository(error: unknown): boolean {
  return (
    error instanceof GitError &&
    error.exitCode === 128 &&
    /not a git repository/i.test(error.stderr)
  );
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
  const storeKey = await claudeStoreKey(launch.launchDir);
  if (storeKey.key === null) {
    removeLaunchSettings(file);
    throw new Error(
      `no shared memory folder for ${launch.launchDir}: ${GAP_MESSAGES[storeKey.reason]}, so memory stays in the conversation store`,
    );
  }
  const key = storeKey.key;
  const floorProblem = claudeSettingProblem('cleanupPeriodDays', launch.retentionDays);
  if (floorProblem) {
    throw new Error(`cleanupPeriodDays ${String(launch.retentionDays)} refused: ${floorProblem}`);
  }
  const retention = launchRetention(configDir, launch.launchDir, launch.retentionDays);
  const settings: Record<string, unknown> = {
    autoMemoryDirectory: join(launch.sharedDir, 'memory', key),
    ...(retention === undefined ? {} : { cleanupPeriodDays: retention }),
  };
  for (const [name, value] of Object.entries(settings)) {
    const problem = claudeSettingProblem(name, value);
    if (problem) throw new Error(`${name} ${String(value)} refused: ${problem}`);
  }
  ensureRealDir(join(launch.sharedDir, 'memory'));
  // The account's own store directory counts only while it is a real one. An
  // adopted one is a link to the canonical store, which comes first anyway.
  const own = join(configDir, 'projects', key);
  ensureMemoryFolder(join(launch.sharedDir, 'memory', key), [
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

/**
 * The `cleanupPeriodDays` the launch file carries: the highest whole number
 * among the floor, the account's `settings.json` and the project's
 * `.claude/settings.json` and `.claude/settings.local.json`. Command-line
 * settings outrank all three, so the file must never hold less than any of
 * them, or this launch's sweep would delete transcripts every account shares.
 * `undefined` leaves the key out, for a value too large to write safely: the
 * file that holds it then decides. The account file is read as retention.ts
 * reads it (a link refused, a corrupt file throws). A project file Puddle
 * cannot read is passed over, since Claude ignores it too.
 */
function launchRetention(configDir: string, launchDir: string, floor: number): number | undefined {
  const values = [
    readJsonFile(join(configDir, 'settings.json')).cleanupPeriodDays,
    projectSetting(join(launchDir, '.claude', 'settings.json')),
    projectSetting(join(launchDir, '.claude', 'settings.local.json')),
  ];
  let highest = floor;
  for (const value of values) {
    if (typeof value === 'number' && Number.isInteger(value) && value > highest) highest = value;
  }
  return Number.isSafeInteger(highest) ? highest : undefined;
}

function projectSetting(file: string): unknown {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return (value as Record<string, unknown>).cleanupPeriodDays;
    }
  } catch {
    // Absent or unreadable.
  }
  return undefined;
}

/** A file younger than this may belong to a create whose session row is not inserted yet. */
const COLLECT_AFTER_MS = 60 * 60 * 1000;

/** `<session-id>.json`, and the temporary name a write uses before its rename. */
const LAUNCH_FILE = /^([A-Za-z0-9][A-Za-z0-9-]{0,127})\.json$/;
const TEMPORARY_FILE = /^\.[A-Za-z0-9][A-Za-z0-9-]{0,127}\.[0-9a-f]{12}$/;

/**
 * Removes launch files whose session `keep` no longer wants, and temporary
 * files a crashed write left, when older than an hour. Every launch rewrites
 * its file, so a session that launches again gets a new one. Regular files
 * named as Puddle names them are the only ones touched. A symlinked folder
 * is refused. Returns how many files were removed.
 */
export function collectLaunchSettings(
  configDir: string,
  keep: (sessionId: string) => boolean,
  now = Date.now(),
): number {
  const folder = join(configDir, LAUNCH_SETTINGS_DIR);
  let entries;
  try {
    const stat = lstatSync(folder);
    if (stat.isSymbolicLink()) {
      throw new ForeignPathError(folder, 'is a symlink Puddle did not create');
    }
    if (!stat.isDirectory()) throw new ForeignPathError(folder, 'not a directory');
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const launchFile = LAUNCH_FILE.exec(entry.name);
    if (!launchFile && !TEMPORARY_FILE.test(entry.name)) continue;
    if (launchFile && keep(launchFile[1]!)) continue;
    const file = join(folder, entry.name);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < COLLECT_AFTER_MS) continue;
      unlinkSync(file);
      removed += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return removed;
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
 * then the launching account's own one while the store has not adopted the
 * main root's folder, as for a repository whose sessions all ran in linked
 * worktrees on 2.1.303) is copied into a private staging folder, which is
 * then renamed into place. Copy, never move. An existing folder is used as it
 * is, so a file Claude wrote there is never overwritten.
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
