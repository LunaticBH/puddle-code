import { createHash } from 'node:crypto';
import type { Dir } from 'node:fs';
import { dirname, join } from 'node:path';
import { HISTORY_SKILL_FILES, HISTORY_SKILL_NAME } from '../skills/puddle-history-assets.js';
import {
  entryKind,
  errorCode,
  readBounded,
  syncFolder,
  windowsBusy,
  writeNewFile,
  type HistorySkillIo,
} from './io.js';
import {
  HISTORY_SKILL_FILE_MAX_BYTES,
  HISTORY_SKILL_MAX_FILES,
  HISTORY_SKILL_RENAME_PAUSE_MS,
  HISTORY_SKILL_RENAME_TRIES,
  HISTORY_SKILL_STAGING,
  type DigestMap,
} from './ledger.js';

/** Where the copy, `skills/` and the staging folder live in one config folder. */
export interface SkillLayout {
  readonly config: string;
  readonly skills: string;
  readonly copy: string;
  readonly staging: string;
}

export function skillLayout(configDir: string): SkillLayout {
  const skills = join(configDir, 'skills');
  return {
    config: configDir,
    skills,
    copy: join(skills, HISTORY_SKILL_NAME),
    staging: join(configDir, HISTORY_SKILL_STAGING),
  };
}

/** The shipped digest map, `{ name: sha256 }`, from M13's generated module. */
export const SHIPPED_FILES: DigestMap = Object.freeze(
  Object.fromEntries(HISTORY_SKILL_FILES.map((file) => [file.name, file.sha256])),
);

/**
 * Makes a folder Puddle needs when it is missing (mode 0o700, never
 * recursive) and checks an existing one. EEXIST from a racing creator is
 * checked again. A link or junction is `link`, anything but a folder is
 * `blocked`. `created` says this call made it.
 */
export async function ensureFolder(
  io: HistorySkillIo,
  path: string,
): Promise<'created' | 'ok' | 'link' | 'blocked'> {
  let kind = await entryKind(io, path);
  if (kind === 'absent') {
    try {
      await io.mkdir(path, 0o700);
      return 'created';
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    kind = await entryKind(io, path);
  }
  if (kind === 'dir') return 'ok';
  return kind === 'link' ? 'link' : 'blocked';
}

/**
 * The full check (S14): the folder holds exactly the names `files` records,
 * compared exactly, and nothing else, each a regular file of at most 256 KiB
 * with its recorded digest. A link, a missing or extra entry, a subfolder,
 * an oversized file or another digest means changed. ENOENT means changed.
 * Any other error is thrown.
 */
export async function unchanged(
  io: HistorySkillIo,
  folder: string,
  files: DigestMap,
): Promise<boolean> {
  try {
    if ((await entryKind(io, folder)) !== 'dir') return false;
    const names = await listNames(io, folder, HISTORY_SKILL_MAX_FILES + 1);
    const recorded = Object.keys(files);
    if (names.length !== recorded.length || !recorded.every((name) => names.includes(name)))
      return false;
    for (const name of recorded) {
      const read = await readBounded(io, join(folder, name), HISTORY_SKILL_FILE_MAX_BYTES);
      if (read.kind !== 'bytes') return false;
      if (createHash('sha256').update(read.bytes).digest('hex') !== files[name]) return false;
    }
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

async function listNames(io: HistorySkillIo, folder: string, limit: number): Promise<string[]> {
  const dir: Dir = await io.opendir(folder);
  const names: string[] = [];
  try {
    for (;;) {
      const entry = await dir.read();
      if (entry === null) break;
      names.push(entry.name);
      if (names.length >= limit) break;
    }
  } catch (error) {
    await dir.close().catch(() => undefined);
    throw error;
  }
  await dir.close();
  return names;
}

/**
 * Writes the shipped copy into a fresh staging folder: an exclusive mkdir
 * (EEXIST fails), then each file created exclusively, written and synced.
 * On POSIX the folder is synced after the last file, so a power loss can
 * never put a folder with missing files under `skills/`.
 */
export async function writeStagingCopy(io: HistorySkillIo, folder: string): Promise<void> {
  await io.mkdir(folder, 0o700);
  for (const file of HISTORY_SKILL_FILES)
    await writeNewFile(io, join(folder, file.name), Buffer.from(file.text, 'utf8'));
  await syncFolder(io, folder);
}

/**
 * One folder rename. `occupied` when something holds the destination name,
 * `busy` when Windows refused every try while another process held the
 * source (a file open inside it, or a working folder there). On Windows it
 * tries three times 50 ms apart, but only once with no pause before a launch
 * (contract T23). POSIX never pauses. Any other error is thrown. On POSIX the
 * destination's parent is synced after a rename that landed.
 */
export async function renameFolder(
  io: HistorySkillIo,
  from: string,
  to: string,
  beforeLaunch: boolean,
): Promise<'done' | 'busy' | 'occupied'> {
  if ((await entryKind(io, to)) !== 'absent') return 'occupied';
  const windows = io.platform === 'win32';
  const tries = windows && !beforeLaunch ? HISTORY_SKILL_RENAME_TRIES : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await io.rename(from, to);
      await syncFolder(io, dirname(to)).catch(() => undefined);
      return 'done';
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOTDIR') return 'occupied';
      if (!windows || !windowsBusy(error)) throw error;
      if ((await entryKind(io, to)) !== 'absent') return 'occupied';
      if (attempt >= tries) return 'busy';
      await io.pause(HISTORY_SKILL_RENAME_PAUSE_MS);
    }
  }
}

/** Removes a recorded staging or aside folder. Absent is fine. A failure throws. */
export async function removeRecorded(io: HistorySkillIo, path: string): Promise<void> {
  await io.rm(path, { recursive: true, force: true });
}
