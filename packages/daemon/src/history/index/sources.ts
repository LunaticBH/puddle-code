/**
 * What may be a source of the history index (memory and history M8a, roadmap
 * section 4.3).
 *
 * On the daemon's thread, from the catalogue's columns alone (no file
 * system): a conversation is a source only when its agent has a
 * `chatTranscript` hook (D4), and never when its cwd is the Puddle home, the
 * daemon's working folder or a folder inside the profile's `accounts/` tree,
 * where Puddle's own probes and login terminals leave transcripts. A
 * conversation with no placement is still a source. Another profile's
 * conversation never reaches a page: the catalogue is read by profile.
 *
 * In the worker, before a transcript is read: the account folder must lie
 * inside the profile's own folder, and the located file must pass the guard
 * `TranscriptService.guard` applies (real path inside the profiles folder, the
 * adapter's transcript name, a regular file, bound by device and inode), and
 * more: no link in the file's own place and no conflict copy. A store link of
 * a folder that leads outside the profiles folder is refused by the real
 * path.
 */
import * as fsp from 'node:fs/promises';
import { basename, join, posix, win32 } from 'node:path';
import { isPathWithin, stripLongPathPrefix } from '../../agents/accounts/owned-dir.js';
import type { ChatTranscriptHooks } from '../../agents/adapter.js';
import type { LineFileIdentity } from '../../sessions/transcript/lines.js';

/** The file system calls the source guard makes. Tests inject faults here. */
export type SourceFs = Pick<typeof fsp, 'lstat' | 'realpath' | 'stat'>;

export const nodeSourceFs: SourceFs = {
  lstat: fsp.lstat,
  realpath: fsp.realpath,
  stat: fsp.stat,
};

export type ChatSourceRefusal = 'agent' | 'home' | 'daemon' | 'accounts';

export interface ChatSourceRules {
  hasTranscript(agent: string): boolean;
  /** The Puddle home. */
  home: string;
  /** The daemon's working folder. */
  daemonCwd: string;
  profilesDir: string;
  platform?: NodeJS.Platform;
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    const norm = (value: string) => win32.resolve(stripLongPathPrefix(value)).toLowerCase();
    return norm(a) === norm(b);
  }
  return posix.resolve(a) === posix.resolve(b);
}

/** Why a catalogue row is no source, or null when it is one. Strings only. */
export function chatSourceRefusal(
  row: { agent: string; cwd: string },
  profile: string,
  rules: ChatSourceRules,
): ChatSourceRefusal | null {
  const platform = rules.platform ?? process.platform;
  if (!rules.hasTranscript(row.agent)) return 'agent';
  if (samePath(row.cwd, rules.home, platform)) return 'home';
  if (samePath(row.cwd, rules.daemonCwd, platform)) return 'daemon';
  const accounts = join(rules.profilesDir, profile, 'accounts');
  if (samePath(row.cwd, accounts, platform) || isPathWithin(accounts, row.cwd, platform))
    return 'accounts';
  return null;
}

const MISSING = new Set(['ENOENT', 'ENOTDIR']);

function codeOf(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Whether `configDir`'s real path lies inside the profile's own folder:
 * `inside`, `outside` (a real path elsewhere, or no folder there at all), or
 * `deferred` for a passing fault (`EMFILE`, `EACCES`, a sharing violation),
 * which never makes a source missing.
 */
export async function accountInProfile(
  configDir: string,
  profilesDir: string,
  profile: string,
  platform: NodeJS.Platform = process.platform,
  fs: SourceFs = nodeSourceFs,
): Promise<'inside' | 'outside' | 'deferred'> {
  try {
    const root = await fs.realpath(join(profilesDir, profile));
    return isPathWithin(root, await fs.realpath(configDir), platform) ? 'inside' : 'outside';
  } catch (error) {
    const code = codeOf(error);
    return code !== undefined && (MISSING.has(code) || code === 'ELOOP') ? 'outside' : 'deferred';
  }
}

export type GuardedTranscript =
  | { state: 'ok'; path: string; identity: LineFileIdentity }
  | { state: 'refused' }
  | { state: 'missing' }
  | { state: 'deferred' };

/**
 * The located transcript, checked. A passing fault (`EACCES`, `EMFILE`, a
 * sharing violation) defers: it never refuses a source for good.
 */
export async function guardTranscript(
  hooks: ChatTranscriptHooks,
  located: string,
  ref: string,
  profilesDir: string,
  platform: NodeJS.Platform = process.platform,
  fs: SourceFs = nodeSourceFs,
): Promise<GuardedTranscript> {
  try {
    const own = await fs.lstat(located);
    if (own.isSymbolicLink() || !own.isFile()) return { state: 'refused' };
    if (hooks.conflictCopyLabel(basename(located), ref) !== null) return { state: 'refused' };
    const root = await fs.realpath(profilesDir);
    const real = await fs.realpath(located);
    const name = basename(real);
    const expected = hooks.transcriptName(ref);
    const named =
      platform === 'win32' ? name.toLowerCase() === expected.toLowerCase() : name === expected;
    if (!named || !isPathWithin(root, real, platform)) return { state: 'refused' };
    const info = await fs.stat(real);
    if (!info.isFile()) return { state: 'refused' };
    return { state: 'ok', path: real, identity: { dev: info.dev, ino: info.ino } };
  } catch (error) {
    const code = codeOf(error);
    if (code !== undefined && MISSING.has(code)) return { state: 'missing' };
    if (code === 'ELOOP') return { state: 'refused' };
    return { state: 'deferred' };
  }
}
