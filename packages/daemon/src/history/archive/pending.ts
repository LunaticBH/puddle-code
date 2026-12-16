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
 */
import { constants } from 'node:fs';
import { join } from 'node:path';
import { errorCode, openRegular, type ArchiveFs } from '../files.js';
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

/** Appends `uuid` to the pending file in `claudeAppDir`. Throws when it cannot. */
export async function appendPending(
  fs: ArchiveFs,
  claudeAppDir: string,
  uuid: string,
): Promise<void> {
  const path = join(claudeAppDir, PENDING_FILE);
  try {
    const stats = await fs.lstat(path);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new Error('pending file not a file');
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  const handle = await fs.open(path, APPEND_FLAGS, 0o600);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('pending file not a file');
    await handle.write(`${uuid}\n`);
  } finally {
    await handle.close();
  }
}

export type PendingRead =
  | { state: 'none' }
  | { state: 'some'; uuids: Set<string> }
  /** Too large, unreadable or not a regular file: every entry is read again. */
  | { state: 'all' };

export async function readPending(fs: ArchiveFs, claudeAppDir: string): Promise<PendingRead> {
  let opened;
  try {
    opened = await openRegular(fs, join(claudeAppDir, PENDING_FILE));
  } catch {
    // A passing fault: every entry is read again, which loses nothing.
    return { state: 'all' };
  }
  if (opened.state === 'missing') return { state: 'none' };
  if (opened.state === 'unsafe') return { state: 'all' };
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

/** Removes the pending file after a manifest write that recorded every chat it names. */
export async function clearPending(fs: ArchiveFs, claudeAppDir: string): Promise<void> {
  await fs.rm(join(claudeAppDir, PENDING_FILE), { force: true }).catch(() => {});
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
  const uuids = pending.state === 'all' ? [...entries.keys()] : [...pending.uuids];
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
