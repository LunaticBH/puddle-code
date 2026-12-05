import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  SharedConfigCategory,
  SharedConfigItem,
  SharedConfigReport,
  SharedItemExpectation,
} from '../adapter.js';
import { JsonFileError, updateJsonFile } from './json-file.js';
import { ForeignPathError, assertNotSymlink } from './owned-dir.js';

/**
 * The account's record of what shared config Puddle last wrote there (SPEC §5,
 * "Shared profile config"). `files` maps each settled copy to the sha256 of
 * its bytes, whether Puddle wrote it or found it already equal. A copy whose
 * bytes no longer match was changed in the account, so upkeep leaves it
 * alone. This keeps the adapter promise that boot upkeep never overwrites
 * user data. `written` lists the copies whose recorded bytes Puddle itself
 * wrote. Only those may ever be removed, so a file the account had before it
 * was shared is never deleted. `links` maps each directory link Puddle
 * created (a shared skill, `shared-links.ts`) to its target, and only a link
 * still pointing there may be removed.
 */
export const LEDGER_FILE = 'puddle-shared.json';

/** Larger files are not shared config. They are reported as a conflict, never read whole. */
const MAX_SHARED_FILE_BYTES = 1024 * 1024;

/** One file the shared folder supplies and the account receives as a copy. */
export interface ManagedFile {
  category: SharedConfigCategory;
  /** Ledger key and report name, relative to the account directory. */
  name: string;
  source: string;
  target: string;
  /**
   * When the shared file is gone, remove an account copy that still holds the
   * version the ledger recorded. Without it the copy stays and is reported as
   * extra (CLAUDE.md, whose last copy may be the only remaining text).
   */
  removable?: boolean;
  /**
   * A symlink or non-directory sits where this item's folder should be, on
   * either side. Reported as a conflict, never read, written or followed.
   */
  blocked?: boolean;
}

/** Longest file name taken from a managed folder, so a report name fits a request. */
const MAX_MANAGED_NAME = 200;

/**
 * The files of one managed folder, such as `agents/`: every `*.md` directly
 * inside the shared folder or the account folder, sorted by name. Hidden
 * names (Puddle's own temporary and backup files among them) and other
 * extensions are left out, and subfolders are not entered. Report names are
 * `<folder>/<file>`. When either folder is a symlink, not a directory or
 * unreadable, the folder itself is the one item, blocked, and nothing inside
 * it is listed. A missing folder lists nothing. Names the account's ledger
 * still records are listed too, so an entry whose files are gone on both
 * sides can be dropped.
 */
export function listManagedFolder(
  category: SharedConfigCategory,
  folder: string,
  sharedDir: string,
  configDir: string,
): ManagedFile[] {
  const sharedFolder = join(sharedDir, folder);
  const accountFolder = join(configDir, folder);
  const shared = folderNames(sharedFolder);
  const account = folderNames(accountFolder);
  const prefix = `${folder}/`;
  const recorded = Object.keys(readLedger(configDir).files)
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length))
    .filter((name) => !name.includes('/') && isManagedName(name));
  if (shared === null || account === null) {
    return [
      {
        category,
        name: `${folder}/`,
        source: sharedFolder,
        target: accountFolder,
        blocked: true,
      },
    ];
  }
  return [...new Set([...shared, ...account, ...recorded])].sort().map((file) => ({
    category,
    name: `${folder}/${file}`,
    source: join(sharedFolder, file),
    target: join(accountFolder, file),
    removable: true,
  }));
}

/** Managed names in `dir`. Null when it is a symlink, not a directory or unreadable. */
function folderNames(dir: string): string[] | null {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
  try {
    // A folder that cannot be listed blocks only itself, never the other items.
    return readdirSync(dir).filter(isManagedName);
  } catch {
    return null;
  }
}

function isManagedName(name: string): boolean {
  return name.endsWith('.md') && !name.startsWith('.') && name.length <= MAX_MANAGED_NAME;
}

/**
 * Creates `dir` (one level, mode 0700) when missing. An existing symlink or
 * non-directory is refused, so a copy is never written through a planted link.
 */
export function ensureRealDir(dir: string): void {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      mkdirSync(dir, { mode: 0o700 });
      return;
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
      stat = lstatSync(dir);
    }
  }
  if (stat.isSymbolicLink()) throw new ForeignPathError(dir, 'is a symlink Puddle did not create');
  if (!stat.isDirectory()) throw new ForeignPathError(dir, 'not a directory');
}

type Entry =
  | { kind: 'absent' }
  | { kind: 'file'; digest: string; bytes: Buffer }
  /** A symlink, directory, oversized or unreadable entry: never followed or replaced. */
  | { kind: 'other' };

/**
 * Compares each shared file with the account's copy and, when `write` is true,
 * copies it in under the ledger rule:
 *
 * - The account has no copy, or still holds the version Puddle last wrote:
 *   write the shared version.
 * - The account copy equals the shared version: record it.
 * - The account copy differs from both: a local change, left alone.
 * - The shared file is gone: the account copy stays and is reported as extra.
 *   For a `removable` file, a copy that still holds the version Puddle wrote
 *   is removed instead, and its ledger entry dropped. A copy Puddle did not
 *   write (the account's own, or one it found already equal) is never removed.
 * - Both are gone: a ledger entry left behind is dropped, so a copy restored
 *   later counts as the account's own.
 *
 * Symlinks on either side, and blocked folders, are reported as a conflict and
 * never followed. A corrupt ledger aborts before anything is written.
 */
export function syncManagedFiles(
  configDir: string,
  files: readonly ManagedFile[],
  write: boolean,
): SharedConfigReport {
  const ledger = readLedger(configDir);
  const updates: LedgerUpdates = new Map();
  const items: SharedConfigItem[] = [];
  try {
    for (const file of files) {
      const digest = ledger.files[file.name];
      const recorded =
        digest === undefined ? undefined : { digest, written: ledger.written.has(file.name) };
      const item = syncOne(file, recorded, write, updates);
      if (item) items.push(item);
    }
  } finally {
    // Files written before a failure are still recorded.
    if (write && updates.size > 0) writeLedger(configDir, updates);
  }
  return { items };
}

function syncOne(
  file: ManagedFile,
  recorded: { digest: string; written: boolean } | undefined,
  write: boolean,
  updates: LedgerUpdates,
): SharedConfigItem | null {
  if (file.blocked) return itemOf(file, 'conflict', false, undefined, undefined);
  const source = readEntry(file.source);
  const target = readEntry(file.target);
  const item = (
    state: SharedConfigItem['state'],
    changed = false,
    account = digestOf(target),
  ): SharedConfigItem => itemOf(file, state, changed, account, digestOf(source));
  if (source.kind === 'other' || target.kind === 'other') return item('conflict');
  if (source.kind === 'absent') {
    if (target.kind === 'absent') {
      if (write && recorded !== undefined) updates.set(file.name, null);
      return null;
    }
    if (
      !file.removable ||
      recorded === undefined ||
      !recorded.written ||
      target.digest !== recorded.digest ||
      !write
    ) {
      return item('extra');
    }
    // A refused removal kept a newer copy whose digest was not read, so it is left out.
    if (!removeFile(file.target, recorded.digest)) return item('extra', false, undefined);
    updates.set(file.name, null);
    return item('in_sync', true, null);
  }
  if (target.kind === 'file' && target.digest === source.digest) {
    // Found equal, not written: Puddle never removes these bytes.
    if (recorded?.digest !== source.digest) {
      updates.set(file.name, { digest: source.digest, written: false });
    }
    return item('in_sync');
  }
  if (target.kind === 'file' && target.digest !== recorded?.digest) return item('local_change');
  if (!write) return item('missing');
  const expected = target.kind === 'file' ? target.digest : null;
  if (expected === null) ensureRealDir(dirname(file.target));
  // A refused replacement kept a newer copy whose digest was not read, so it is left out.
  if (!replaceFile(file.target, source.bytes, expected)) {
    return item('local_change', false, undefined);
  }
  updates.set(file.name, { digest: source.digest, written: true });
  return item('in_sync', true, source.digest);
}

/** A report item. A digest that is undefined (not read) is left out rather than sent as null. */
function itemOf(
  file: ManagedFile,
  state: SharedConfigItem['state'],
  changed: boolean,
  account: string | null | undefined,
  shared: string | null | undefined,
): SharedConfigItem {
  return {
    category: file.category,
    name: file.name,
    state,
    changed,
    ...(account === undefined ? {} : { account_sha256: account }),
    ...(shared === undefined ? {} : { shared_sha256: shared }),
  };
}

/** Refuses as `changed` when a side no longer holds the digest the owner reviewed. */
function checkExpected(
  file: ManagedFile,
  expected: SharedItemExpectation,
  account: Entry,
  shared: Entry,
): void {
  const stale = (want: string | null | undefined, entry: Entry) =>
    want !== undefined && digestOf(entry) !== want;
  if (stale(expected.account, account) || stale(expected.shared, shared)) {
    throw new SharedItemRefusal('changed', file.name);
  }
}

/**
 * Why an owner action on one item was refused. `absent`: the side it copies
 * from has no such file. `conflict`: a symlink, directory or oversized entry
 * sits on either side. `changed`: a side no longer holds the digest the owner
 * reviewed, or changed while it was being replaced, so nothing was discarded
 * and the owner can look and try again.
 */
export class SharedItemRefusal extends Error {
  constructor(
    readonly reason: 'absent' | 'conflict' | 'changed',
    readonly item: string,
  ) {
    super(
      reason === 'absent'
        ? `${item}: no such file to copy from`
        : reason === 'conflict'
          ? `${item}: not a regular file Puddle will replace`
          : `${item}: changed since it was compared, nothing was discarded`,
    );
    this.name = 'SharedItemRefusal';
  }
}

/**
 * "Use shared": replaces the account copy with the shared version whatever the
 * ledger says, then records it. A side that no longer holds the digest in
 * `expected` (what the owner reviewed) refuses as `changed`. The copy is
 * replaced only while it still holds the bytes compared here, so a write that
 * lands meanwhile is kept and the action is refused as `changed` too.
 */
export function resetManagedFile(
  configDir: string,
  file: ManagedFile,
  expected: SharedItemExpectation = {},
): SharedConfigItem {
  const ledger = readLedger(configDir); // a corrupt ledger aborts before anything is written
  if (file.blocked) throw new SharedItemRefusal('conflict', file.name);
  const source = readEntry(file.source);
  const target = readEntry(file.target);
  if (source.kind === 'other' || target.kind === 'other') {
    throw new SharedItemRefusal('conflict', file.name);
  }
  checkExpected(file, expected, target, source);
  if (source.kind === 'absent') throw new SharedItemRefusal('absent', file.name);
  let changed = false;
  if (digestOf(target) !== source.digest) {
    if (target.kind === 'absent') ensureRealDir(dirname(file.target));
    if (!replaceFile(file.target, source.bytes, digestOf(target) ?? null)) {
      throw new SharedItemRefusal('changed', file.name);
    }
    changed = true;
  }
  recordSettled(configDir, file.name, source.digest, changed || keepsWritten(ledger, file, source));
  return itemOf(file, 'in_sync', changed, source.digest, source.digest);
}

/**
 * True when the bytes left in place are the ones the ledger says Puddle wrote.
 * Anything else was not written by Puddle, so it must never become removable.
 */
function keepsWritten(ledger: Ledger, file: ManagedFile, settled: Entry): boolean {
  return ledger.files[file.name] === digestOf(settled) && ledger.written.has(file.name);
}

/**
 * "Make this the shared version": copies the account copy over the shared
 * file, then records it in this account's ledger, so the account is in sync
 * and the next apply carries the version to every account whose copy still
 * matches its ledger. `expected` is checked as for reset. The shared file is
 * replaced only while it still holds the bytes compared here. `changed` reports whether the account copy was
 * written, which it never is here.
 */
export function adoptManagedFile(
  configDir: string,
  file: ManagedFile,
  expected: SharedItemExpectation = {},
): SharedConfigItem {
  const ledger = readLedger(configDir);
  if (file.blocked) throw new SharedItemRefusal('conflict', file.name);
  const source = readEntry(file.source);
  const target = readEntry(file.target);
  if (source.kind === 'other' || target.kind === 'other') {
    throw new SharedItemRefusal('conflict', file.name);
  }
  checkExpected(file, expected, target, source);
  if (target.kind === 'absent') throw new SharedItemRefusal('absent', file.name);
  // The account copy is the origin here, so it stays the account's own unless
  // Puddle wrote exactly these bytes.
  const written = keepsWritten(ledger, file, target);
  if (digestOf(source) !== target.digest) {
    if (source.kind === 'absent') ensureRealDir(dirname(file.source));
    if (!replaceFile(file.source, target.bytes, digestOf(source) ?? null)) {
      throw new SharedItemRefusal('changed', file.name);
    }
  }
  recordSettled(configDir, file.name, target.digest, written);
  return itemOf(file, 'in_sync', false, target.digest, target.digest);
}

/**
 * Records an owner action once both sides hold the same bytes. A failure here
 * is logged, never thrown: the file may already have been replaced, so a
 * refusal would claim nothing was written. Equal copies need no ledger to stay
 * safe, and the next apply records them (the `in_sync` branch of `syncOne`).
 */
function recordSettled(configDir: string, name: string, digest: string, written: boolean): void {
  try {
    writeLedger(configDir, new Map([[name, { digest, written }]]));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.warn(`${name}: written, but not yet recorded in ${LEDGER_FILE}: ${why}`);
  }
}

/** What an account's ledger holds. */
export interface Ledger {
  /** The recorded digest of each settled copy. */
  files: Record<string, string>;
  /** The copies whose recorded bytes Puddle wrote, the only ones it may remove. */
  written: Set<string>;
  /** The target of each link Puddle created (a shared skill), the only links it may remove. */
  links: Record<string, string>;
}

/** Ledger changes: a digest to record and whether Puddle wrote it, or null to drop the entry. */
type LedgerUpdates = Map<string, { digest: string; written: boolean } | null>;

/** The recorded digests. A missing ledger is empty. A corrupt one throws without quoting it. */
export function readLedger(configDir: string): Ledger {
  const file = join(configDir, LEDGER_FILE);
  assertNotSymlink(file);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { files: {}, written: new Set(), links: {} };
    }
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  const files = isObject(value) ? (value.files ?? {}) : undefined;
  const written = isObject(value) ? (value.written ?? []) : undefined;
  const links = isObject(value) ? (value.links ?? {}) : undefined;
  if (!isStringRecord(files) || !isStringArray(written) || !isStringRecord(links)) {
    throw new JsonFileError('corrupt', file);
  }
  return { files: { ...files }, written: new Set(written), links: { ...links } };
}

/**
 * Records the target of each link Puddle created, or drops the entry when its
 * update is null. Other ledger fields are kept as they are.
 */
export function writeLedgerLinks(configDir: string, updates: Map<string, string | null>): void {
  updateJsonFile(
    join(configDir, LEDGER_FILE),
    (current) => {
      const links = isStringRecord(current.links) ? { ...current.links } : {};
      for (const [name, target] of updates) {
        if (target === null) delete links[name];
        else links[name] = target;
      }
      return { ...current, version: 1, links };
    },
    { onCorrupt: 'abort' },
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((v) => typeof v === 'string');
}

/**
 * Records each digest, marking or unmarking it as written, and drops each
 * entry whose update is null. A `written` name without a digest is dropped.
 */
function writeLedger(configDir: string, updates: LedgerUpdates): void {
  updateJsonFile(
    join(configDir, LEDGER_FILE),
    (current) => {
      const files = isObject(current.files) ? { ...current.files } : {};
      const written = new Set(isStringArray(current.written) ? current.written : []);
      for (const [name, update] of updates) {
        if (update === null) {
          delete files[name];
          written.delete(name);
        } else {
          files[name] = update.digest;
          if (update.written) written.add(name);
          else written.delete(name);
        }
      }
      const kept = [...written].filter((name) => files[name] !== undefined).sort();
      return { ...current, version: 1, files, written: kept };
    },
    { onCorrupt: 'abort' },
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Reads a regular file without following a symlink at its path. */
function readEntry(path: string): Entry {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'other' };
  }
  if (!stat.isFile() || stat.size > MAX_SHARED_FILE_BYTES) return { kind: 'other' };
  let fd: number;
  try {
    // O_NOFOLLOW is POSIX only. On win32 the lstat above is the check.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return { kind: 'other' };
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size > MAX_SHARED_FILE_BYTES) return { kind: 'other' };
    const bytes = readFileSync(fd);
    return { kind: 'file', digest: sha256(bytes), bytes };
  } finally {
    closeSync(fd);
  }
}

function digestOf(entry: Entry): string | null | undefined {
  return entry.kind === 'file' ? entry.digest : entry.kind === 'absent' ? null : undefined;
}

function privateName(target: string, kind: 'tmp' | 'puddle-backup'): string {
  return join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.${kind}`);
}

/**
 * Writes `bytes` to a temporary file beside `target` and puts it in place
 * only while the target is still what was compared (`expected`, null for
 * absent). Otherwise false is returned and the target is left as it is.
 *
 * A check followed by a rename would lose a write that lands in between, so
 * the target is never replaced in one step:
 *
 * - Absent: the temp file is hard linked to the target name, which fails when
 *   a file appeared meanwhile.
 * - Present: the target is renamed to a private backup name (atomic), the
 *   backup is hashed, and only a backup equal to `expected` lets the temp
 *   file be linked into place. A backup that differs was written meanwhile
 *   and is moved back. If a new file took the target name in the meantime the
 *   backup stays beside it. A write into the backup after it was hashed keeps
 *   the backup too. A concurrent write is never discarded.
 *
 * A symlink is never written through.
 */
function replaceFile(target: string, bytes: Buffer, expected: string | null): boolean {
  const temp = privateName(target, 'tmp');
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    assertNotSymlink(target);
    // Cheap early exit. The swap below is what makes the replacement safe.
    if (digestOf(readEntry(target)) !== expected) return false;
    return expected === null ? linkNew(temp, target) : swapIn(temp, target, expected);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Removes `target` only while it still holds `expected`, with the same
 * backup swap as a replacement: the file is renamed to a private backup name,
 * hashed, and deleted only when it holds the recorded version. Otherwise it
 * is moved back (or kept beside a file that took its name) and false is
 * returned, so an edit that lands meanwhile is never discarded. Returns true
 * when the file is gone, including when someone else removed it first.
 */
function removeFile(target: string, expected: string): boolean {
  assertNotSymlink(target);
  const backup = privateName(target, 'puddle-backup');
  try {
    renameSync(target, backup);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  const moved = readEntry(backup);
  if (digestOf(moved) !== expected) {
    restore(backup, target, moved);
    return false;
  }
  // A write that reached the backup through an open handle after it was
  // hashed is moved back too.
  const settled = readEntry(backup);
  if (digestOf(settled) !== expected) {
    restore(backup, target, settled);
    return false;
  }
  rmSync(backup, { force: true });
  return true;
}

/** Links `temp` to the absent `target`. False when a file took the name first. */
function linkNew(temp: string, target: string): boolean {
  try {
    linkSync(temp, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function swapIn(temp: string, target: string, expected: string): boolean {
  const backup = privateName(target, 'puddle-backup');
  try {
    renameSync(target, backup);
  } catch (error) {
    // Removed after the check: nothing to keep, and the copy is not placed.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const moved = readEntry(backup);
  if (digestOf(moved) !== expected) {
    restore(backup, target, moved);
    return false;
  }
  const placed = linkNew(temp, target);
  // The backup holds Puddle's own earlier version. Remove it only while it
  // still does, so a write that reached it through an open handle survives.
  if (digestOf(readEntry(backup)) === expected) rmSync(backup, { force: true });
  return placed;
}

/** Moves the backup back to `target` unless a new entry took that name. */
function restore(backup: string, target: string, moved: Entry): void {
  if (moved.kind === 'file') {
    if (linkNew(backup, target)) rmSync(backup, { force: true });
    return;
  }
  // A link or directory raced in. link(2) may follow a symlink on macOS, so
  // rename it back, and only while the target name is still free.
  if (readEntry(target).kind === 'absent') renameSync(backup, target);
}
