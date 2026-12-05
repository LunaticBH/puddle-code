import { randomBytes } from 'node:crypto';
import { lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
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
  /** Names the agent itself writes inside the folder. Never listed, linked or touched. */
  reserved?: readonly string[];
}

/** Longest entry name taken from a linked folder, so a report name fits a request. */
const MAX_LINKED_NAME = 200;

type Listed = 'dir' | 'link';

type AccountEntry = { kind: 'absent' } | { kind: 'link'; target: string } | { kind: 'other' };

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
 * Hidden names and the folder's reserved names are never listed or touched.
 * Files in either folder are not entries. A symlinked, non-directory or
 * unreadable folder on either side is one conflict item named `<folder>/`,
 * and nothing inside it is read or written. A corrupt ledger aborts before
 * anything is written.
 */
export function syncLinkedFolder(
  spec: LinkedFolder,
  sharedDir: string,
  configDir: string,
  write: boolean,
  platform: NodeJS.Platform = process.platform,
): SharedConfigReport {
  const ledger = readLedger(configDir);
  const reserved = new Set(spec.reserved ?? []);
  const valid = (name: string) =>
    !name.startsWith('.') && name.length <= MAX_LINKED_NAME && !reserved.has(name);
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
  const names = [...new Set([...shared.keys(), ...account.keys(), ...recorded.keys()])].sort();
  const updates = new Map<string, string | null>();
  const items: SharedConfigItem[] = [];
  try {
    for (const name of names) {
      const key = `${prefix}${name}`;
      const item = (state: SharedConfigItem['state'], changed = false): SharedConfigItem => ({
        category: spec.category,
        name: key,
        state,
        changed,
      });
      const expected = resolve(sharedFolder, name);
      const link = join(accountFolder, name);
      const current = accountEntry(link);
      const recordedTarget = recorded.get(name);
      // The recorded target, when the account entry is still Puddle's own link.
      const owned =
        current.kind === 'link' &&
        recordedTarget !== undefined &&
        sameLinkTarget(current.target, recordedTarget, platform)
          ? recordedTarget
          : null;
      const sharedKind = shared.get(name);
      if (sharedKind === 'link') {
        items.push(item('conflict'));
      } else if (sharedKind === undefined) {
        if (current.kind === 'absent') {
          if (write && recordedTarget !== undefined) updates.set(key, null);
        } else if (owned === null || !write || !removeLink(link, owned, platform)) {
          items.push(item('extra'));
        } else {
          updates.set(key, null);
          items.push(item('in_sync', true));
        }
      } else if (current.kind === 'link' && sameLinkTarget(current.target, expected, platform)) {
        // A link found in place is accepted but not recorded, so it is never removed.
        if (write && recordedTarget !== undefined && recordedTarget !== expected) {
          updates.set(key, expected);
        }
        items.push(item('in_sync'));
      } else if (current.kind === 'absent' || owned !== null) {
        if (!write) {
          items.push(item('missing'));
        } else if (owned !== null && !removeLink(link, owned, platform)) {
          items.push(item('conflict'));
        } else {
          ensureRealDir(accountFolder);
          if (createLink(expected, link, platform)) {
            updates.set(key, expected);
            items.push(item('in_sync', true));
          } else {
            items.push(item('conflict'));
          }
        }
      } else {
        items.push(item('conflict'));
      }
    }
  } finally {
    // Links made before a failure are still recorded.
    if (write && updates.size > 0) writeLedgerLinks(configDir, updates);
  }
  return { items };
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
  // Something else took the name between the check and the rename. Put it
  // back, unless a new entry has the name now, in which case it stays beside.
  if (accountEntry(link).kind === 'absent') renameSync(backup, link);
  return false;
}
