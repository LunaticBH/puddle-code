/**
 * The chats an import changed since the manifest last recorded them (memory
 * and history X1, F8). Before the store commits a chat file it appends the
 * chat's uuid to `manifest.pending`, one line each, and a manifest write that
 * succeeds removes the file. So when an import ends before its manifest
 * write (terminated, out of memory, the write refused), this file names
 * every chat whose manifest entry may no longer match its file, and the next
 * list or import reads their front matter again.
 *
 * A new chat needs no line to be found (the list adopts any chat file the
 * manifest lacks), but it gets one like every other written chat. The line is
 * written before the commit, so a crash after it and before the commit only
 * makes a chat be read again. The append is not synced: a terminated process
 * keeps what it wrote, and a power cut that loses the line also leaves the
 * next import to read the chat's front matter when it is offered again.
 *
 * Something other than a regular file at `manifest.pending` (a folder, a
 * FIFO, a link) is never written to or deleted (X1 review). A reader takes it
 * as naming every chat, and once a manifest write has recorded them it is set
 * aside as `manifest.pending.unsafe-<yyyymmdd>-<n>`, kept with whatever it
 * holds, so the path is free for the next pending line.
 */
import { constants } from 'node:fs';
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import { errorCode, freeName, openRegular, utcDay, type ArchiveFs } from '../files.js';
import { readFrontMatter } from './front-matter.js';
import { entryFromFrontMatter, type ManifestEntry } from './manifest.js';

export const PENDING_FILE = 'manifest.pending';
/** Far more than a batch between checkpoints writes. Past it, every entry is read again. */
export const PENDING_BYTES = 4 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const APPEND_FLAGS =
  constants.O_WRONLY |
  constants.O_APPEND |
  constants.O_CREAT |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

/** Open codes that mean something other than a regular file stands at the path. */
const TYPE_REFUSED = new Set(['ELOOP', 'EISDIR', 'ENXIO', 'ENODEV']);

/** The kept name of a pending path that is not a regular file. */
export function unsafePendingName(day: string, n: number): string {
  return `${PENDING_FILE}.unsafe-${day}-${n}`;
}

/**
 * Appends `uuid` to the pending file in `claudeAppDir`. Something other than
 * a regular file there throws `history_path_unsafe`, which ends the import
 * at this chat. Any other failure is thrown as it is.
 */
export async function appendPending(
  fs: ArchiveFs,
  claudeAppDir: string,
  uuid: string,
): Promise<void> {
  const path = join(claudeAppDir, PENDING_FILE);
  const unsafe = () => new HistoryError('history_path_unsafe');
  let stats;
  try {
    stats = await fs.lstat(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  if (stats && (stats.isSymbolicLink() || !stats.isFile())) throw unsafe();
  let handle;
  try {
    handle = await fs.open(path, APPEND_FLAGS, 0o600);
  } catch (error) {
    if (TYPE_REFUSED.has(errorCode(error))) throw unsafe();
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile()) throw unsafe();
    await handle.write(`${uuid}\n`);
  } finally {
    await handle.close();
  }
}

export type PendingRead =
  | { state: 'none' }
  | { state: 'some'; uuids: Set<string> }
  /** Too large or unreadable: every entry is read again. */
  | { state: 'all' }
  /** Not a regular file: every entry is read again, and the path is set aside once recorded. */
  | { state: 'unsafe' };

export async function readPending(fs: ArchiveFs, claudeAppDir: string): Promise<PendingRead> {
  let opened;
  try {
    opened = await openRegular(fs, join(claudeAppDir, PENDING_FILE));
  } catch {
    // A passing fault: every entry is read again, which loses nothing.
    return { state: 'all' };
  }
  if (opened.state === 'missing') return { state: 'none' };
  if (opened.state === 'unsafe') return { state: 'unsafe' };
  const handle = opened.handle;
  try {
    if (opened.size > PENDING_BYTES) return { state: 'all' };
    const buffer = Buffer.alloc(opened.size);
    let got = 0;
    while (got < buffer.length) {
      const { bytesRead } = await handle.read(buffer, got, buffer.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    const uuids = new Set<string>();
    // A torn last line, or anything else, is not a uuid and is passed over.
    for (const line of buffer.toString('latin1', 0, got).split('\n')) {
      if (UUID.test(line)) uuids.add(line);
    }
    return { state: 'some', uuids };
  } catch {
    return { state: 'all' };
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Clears the pending path after a manifest write that recorded every chat it
 * names: a regular file is removed, and anything else is set aside under
 * `unsafePendingName`, never deleted. Resolves to whether the path is free.
 */
export async function clearPending(
  fs: ArchiveFs,
  claudeAppDir: string,
  now: number,
): Promise<boolean> {
  const path = join(claudeAppDir, PENDING_FILE);
  try {
    let stats;
    try {
      stats = await fs.lstat(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return true;
      throw error;
    }
    if (stats.isFile() && !stats.isSymbolicLink()) {
      await fs.rm(path, { force: true });
      return true;
    }
    const day = utcDay(now);
    const kept = await freeName(fs, claudeAppDir, (n) => unsafePendingName(day, n));
    await fs.rename(path, join(claudeAppDir, kept));
    return true;
  } catch {
    return false;
  }
}

export interface PendingApplied {
  /** Whether an entry changed. */
  changed: boolean;
  /** Chat files named whose front matter did not read. Their entries stay as they were. */
  unreadable: number;
  /** Whether an entry lost its account id, its file naming another account. */
  lostAccountIds: boolean;
}

/**
 * Reads the front matter of every chat `pending` names (8 KiB each) and
 * brings its entry up to date, keeping what only the manifest holds: the
 * account id while the label is the same, and the continued projects.
 */
export async function applyPending(
  fs: ArchiveFs,
  conversationsDir: string,
  entries: Map<string, ManifestEntry>,
  pending: PendingRead,
): Promise<PendingApplied> {
  const out: PendingApplied = { changed: false, unreadable: 0, lostAccountIds: false };
  if (pending.state === 'none') return out;
  const uuids = pending.state === 'some' ? [...pending.uuids] : [...entries.keys()];
  for (const uuid of uuids) {
    const previous = entries.get(uuid);
    if (!previous) continue;
    const read = await readFrontMatter(fs, join(conversationsDir, `${uuid}.md`));
    if (read.state === 'missing') continue;
    if (read.state !== 'ok' || (read.fields.uuid ?? uuid).toLowerCase() !== uuid) {
      out.unreadable++;
      continue;
    }
    const label = read.fields.account;
    const sameAccount = previous.account !== null && previous.account.label === label;
    const next = entryFromFrontMatter(uuid, read.fields, sameAccount ? previous.account : null);
    next.continued = previous.continued;
    if (JSON.stringify(next) === JSON.stringify(previous)) continue;
    if ((previous.account?.id ?? null) !== null && !sameAccount) out.lostAccountIds = true;
    entries.set(uuid, next);
    out.changed = true;
  }
  return out;
}
