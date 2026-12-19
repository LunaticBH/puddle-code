import { randomBytes } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { SharedConfigCategory, SharedConfigItem, SharedConfigReport } from '../adapter.js';
import { linkDirectory, readLinkTarget, sameLinkTarget } from './link-dir.js';
import { ensureRealDir, readLedger, writeLedgerLinks } from './shared-files.js';

/**
 * Shared folders whose entries reach each account as directory links, one
 * per entry, such as Claude's `skills/<name>` (SPEC §5, "Shared profile
 * config"). The folder itself is never linked: the agent may keep its own
 * entries there. Only links Puddle created, recorded in the ledger's `links`,
 * are ever removed, with `unlink` on the link itself and never a recursive
 * delete, so the files a link points at always stay.
 */
export interface LinkedFolder {
  category: SharedConfigCategory;
  /** The folder's name in both the shared folder and the account. */
  folder: string;
  /** Names the agent or Puddle itself writes inside the folder. Never listed, linked or touched. */
  reserved?: readonly string[];
}

/** Longest entry name taken from a linked folder, so a report name fits a request. */
const MAX_LINKED_NAME = 200;

/** The private name `removeLink` moves an entry to before checking it. */
const BACKUP_NAME = /^\..+\.[0-9a-f]{12}\.puddle-backup$/;

type Listed = 'dir' | 'link';

type AccountEntry = { kind: 'absent' } | { kind: 'link'; target: string } | { kind: 'other' };

/**
 * How names compare on the platform's usual file system. NTFS and default
 * APFS ignore case, so `Review` and `review` are one entry there.
 */
function nameFold(platform: NodeJS.Platform): (name: string) => string {
  return platform === 'win32' || platform === 'darwin'
    ? (name) => name.toLowerCase()
    : (name) => name;
}

/** Spellings grouped by folded name. More than one spelling is ambiguous. */
function byFolded(names: Iterable<string>, fold: (name: string) => string): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const name of names) {
    const key = fold(name);
    grouped.set(key, [...(grouped.get(key) ?? []), name]);
  }
  return grouped;
}

/**
 * Compares each shared entry with the account's and, when `write` is true,
 * links it in:
 *
 * - A real directory in the shared folder is linked as the same name in the
 *   account. An account entry that is already a link to it is in sync. A
 *   missing entry, or a link Puddle recorded with an older target, gets the
 *   current link. Any other entry with that name (the account's own
 *   directory, a file, a link pointing elsewhere) is a conflict and stays.
 * - A link inside the shared folder is a conflict and is never linked to.
 * - The shared entry is gone: a link Puddle recorded that still points where
 *   it recorded is removed and its entry dropped. Anything else stays and is
 *   reported as extra, including the account's own directories.
 *
 * On win32 and darwin names that differ only in case are one entry, matching
 * their usual file systems. A shared entry renamed only in case moves
 * Puddle's link to the new spelling. Two entries on one side whose names
 * differ only in case (a case-sensitive volume) are a conflict and neither is
 * touched.
 *
 * Hidden names and the folder's reserved names are never listed or touched,
 * except Puddle's own `.<name>.<random>.puddle-backup` entries in the
 * account: one that is still a link to a recorded target is unlinked, and any
 * other is reported as a conflict and stays. Files in either folder are not
 * entries. A symlinked, non-directory or unreadable folder on either side is
 * one conflict item named `<folder>/`, and nothing inside it is read or
 * written. A corrupt ledger aborts before anything is written.
 */
export function syncLinkedFolder(
  spec: LinkedFolder,
  sharedDir: string,
  configDir: string,
  write: boolean,
  platform: NodeJS.Platform = process.platform,
): SharedConfigReport {
  const ledger = readLedger(configDir);
  const fold = nameFold(platform);
  const reserved = new Set((spec.reserved ?? []).map(fold));
  const valid = (name: string) =>
    !name.startsWith('.') && name.length <= MAX_LINKED_NAME && !reserved.has(fold(name));
  const sharedFolder = join(sharedDir, spec.folder);
  const accountFolder = join(configDir, spec.folder);
  const shared = listEntries(sharedFolder, valid);
  const account = listEntries(accountFolder, valid);
  if (shared === null || account === null) {
    return {
      items: [
        { category: spec.category, name: `${spec.folder}/`, state: 'conflict', changed: false },
      ],
    };
  }
  const prefix = `${spec.folder}/`;
  const recorded = new Map(
    Object.entries(ledger.links)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, target]) => [key.slice(prefix.length), target] as const)
      .filter(([name]) => !name.includes('/') && valid(name)),
  );
  const sharedNames = byFolded(shared.keys(), fold);
  const accountNames = byFolded(account.keys(), fold);
  const recordedNames = byFolded(recorded.keys(), fold);
  const folded = [
    ...new Set([...sharedNames.keys(), ...accountNames.keys(), ...recordedNames.keys()]),
  ].sort();
  const updates = new Map<string, string | null>();
  const items: SharedConfigItem[] = [];
  const item = (
    name: string,
    state: SharedConfigItem['state'],
    changed = false,
  ): SharedConfigItem => ({ category: spec.category, name: `${prefix}${name}`, state, changed });
  try {
    for (const key of folded) {
      const spellings = [sharedNames, accountNames, recordedNames].map((map) => map.get(key));
      if (spellings.some((list) => list !== undefined && list.length > 1)) {
        items.push(item(spellings.flatMap((list) => list ?? []).sort()[0]!, 'conflict'));
        continue;
      }
      const [sharedName, accountName, recordedName] = spellings.map((list) => list?.[0]);
      const name = (sharedName ?? accountName ?? recordedName)!;
      const expected = resolve(sharedFolder, name);
      // The account's own spelling finds the entry on a case-sensitive file
      // system too. A new link takes the shared spelling.
      const link = join(accountFolder, accountName ?? name);
      const current = accountEntry(link);
      const recordedKey = recordedName === undefined ? undefined : `${prefix}${recordedName}`;
      const recordedTarget = recordedName === undefined ? undefined : recorded.get(recordedName);
      const record = (target: string | null) => {
        if (recordedKey !== undefined) updates.set(recordedKey, null);
        if (target !== null) updates.set(`${prefix}${name}`, target);
      };
      // The recorded target, when the account entry is still Puddle's own link.
      const owned =
        current.kind === 'link' &&
        recordedTarget !== undefined &&
        sameLinkTarget(current.target, recordedTarget, platform)
          ? recordedTarget
          : null;
      const sharedKind = sharedName === undefined ? undefined : shared.get(sharedName);
      if (sharedKind === 'link') {
        items.push(item(name, 'conflict'));
      } else if (sharedKind === undefined) {
        if (current.kind === 'absent') {
          if (write && recordedKey !== undefined) record(null);
        } else if (owned === null || !write || !removeLink(link, owned, platform)) {
          items.push(item(name, 'extra'));
        } else {
          record(null);
          items.push(item(name, 'in_sync', true));
        }
      } else if (current.kind === 'link' && sameLinkTarget(current.target, expected, platform)) {
        // A link found in place is accepted but not recorded, so it is never removed.
        if (
          write &&
          recordedTarget !== undefined &&
          (recordedTarget !== expected || recordedKey !== `${prefix}${name}`)
        ) {
          record(expected);
        }
        items.push(item(name, 'in_sync'));
      } else if (current.kind === 'absent' || owned !== null) {
        if (!write) {
          items.push(item(name, 'missing'));
        } else if (owned !== null && !removeLink(link, owned, platform)) {
          items.push(item(name, 'conflict'));
        } else {
          ensureRealDir(accountFolder);
          if (createLink(expected, join(accountFolder, name), platform)) {
            record(expected);
            items.push(item(name, 'in_sync', true));
          } else {
            // Puddle's old link, if any, is gone already.
            if (owned !== null) record(null);
            items.push(item(name, 'conflict'));
          }
        }
      } else {
        items.push(item(name, 'conflict'));
      }
    }
    items.push(...sweepBackups(accountFolder, [...recorded.values()], write, platform, item));
  } finally {
    // Links made before a failure are still recorded.
    if (write && updates.size > 0) writeLedgerLinks(configDir, updates);
  }
  return { items };
}

/**
 * Puddle's backup names left in the account folder, by a daemon that died
 * between moving its link aside and unlinking it, or by an entry that could
 * not be moved back because a new one took its name. A backup that is still
 * a link to a recorded target holds nothing and is unlinked when `write` is
 * true. Any other backup, such as the account's own skill directory, is
 * reported as a conflict and stays, so the owner can see and restore it.
 */
function sweepBackups(
  folder: string,
  targets: readonly string[],
  write: boolean,
  platform: NodeJS.Platform,
  item: (name: string, state: SharedConfigItem['state']) => SharedConfigItem,
): SharedConfigItem[] {
  let names;
  try {
    names = readdirSync(folder).filter((name) => BACKUP_NAME.test(name));
  } catch {
    // Missing, or unreadable since it was listed: nothing to sweep.
    return [];
  }
  const items: SharedConfigItem[] = [];
  for (const name of names.sort()) {
    const path = join(folder, name);
    const target = readLinkTarget(path);
    if (target !== null && targets.some((recorded) => sameLinkTarget(target, recorded, platform))) {
      if (write) unlinkIfPresent(path);
      continue;
    }
    items.push(item(name, 'conflict'));
  }
  return items;
}

/**
 * The directories and links directly inside `dir` whose names pass `valid`.
 * Files are left out. A missing folder lists nothing. Null when the folder is
 * a symlink, not a directory or unreadable.
 */
function listEntries(dir: string, valid: (name: string) => boolean): Map<string, Listed> | null {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const listed = new Map<string, Listed>();
  for (const entry of entries) {
    if (!valid(entry.name)) continue;
    if (entry.isSymbolicLink()) listed.set(entry.name, 'link');
    else if (entry.isDirectory()) listed.set(entry.name, 'dir');
  }
  return listed;
}

function accountEntry(path: string): AccountEntry {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'other' };
  }
  if (!stat.isSymbolicLink()) return { kind: 'other' };
  const target = readLinkTarget(path);
  return target === null ? { kind: 'other' } : { kind: 'link', target };
}

/** Creates the link. False when an entry took the name first. */
function createLink(target: string, link: string, platform: NodeJS.Platform): boolean {
  try {
    linkDirectory(target, link, { platform });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function unlinkIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * Removes the link at `link` only while it is still a link to `target`. The
 * entry is first renamed to a private hidden name, then checked, so a
 * directory or file that took the name meanwhile is moved back and never
 * deleted. Only the link itself is unlinked. Returns true when it is gone,
 * including when someone else removed it first.
 */
function removeLink(link: string, target: string, platform: NodeJS.Platform): boolean {
  const backup = join(
    dirname(link),
    `.${basename(link)}.${randomBytes(6).toString('hex')}.puddle-backup`,
  );
  try {
    renameSync(link, backup);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  const moved = readLinkTarget(backup);
  if (moved !== null && sameLinkTarget(moved, target, platform)) {
    unlinkSync(backup);
    return true;
  }
  restoreEntry(backup, link, platform);
  return false;
}

/**
 * Puts back an entry that took the link's name before `removeLink` moved it,
 * without ever replacing a newer entry at that name. A file is hard linked
 * back, and a symlink is made again with the same target (POSIX), both of
 * which fail when the name is taken. A directory, or a link on win32 where
 * the junction type cannot be read back, is renamed only while the name is
 * free, and a rename onto a directory created in between fails unless that
 * directory is empty. Whenever the entry cannot go back it stays at the
 * backup name, which the next report shows as a conflict.
 */
function restoreEntry(backup: string, link: string, platform: NodeJS.Platform): void {
  let stat;
  try {
    stat = lstatSync(backup);
  } catch {
    return;
  }
  try {
    if (stat.isSymbolicLink() && platform !== 'win32') {
      symlinkSync(readlinkSync(backup), link);
    } else if (!stat.isSymbolicLink() && !stat.isDirectory()) {
      linkSync(backup, link);
    } else {
      if (accountEntry(link).kind === 'absent') renameSync(backup, link);
      return;
    }
  } catch {
    // The name is taken, or the entry could not be put back: it stays beside.
    return;
  }
  unlinkSync(backup);
}
