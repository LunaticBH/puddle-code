/**
 * ZIP parts of a Claude app export, through `yauzl` (memory and history M3,
 * roadmap section 4.2). Entries are listed lazily, one at a time, and only one
 * entry stream is open at once. An entry's name is compared as bytes against a
 * few fixed member names and is never used as a path: `../x`, `C:\x` and names
 * with backslashes are just names that match nothing. `users.json`, in any
 * letter case and at any depth, is never opened (D16). Sizes the ZIP claims are
 * never trusted: the reader counts inflated bytes itself.
 */
import { closeSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { pipeline, Transform, type Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
import { HistoryError } from '../errors.js';
import type { ImportLimits } from './limits.js';
import type { MemberKind } from './report.js';

export type EntryKind = MemberKind | 'users' | 'other' | 'long';

export type EntryOpener = (zip: yauzl.ZipFile, entry: yauzl.Entry) => Promise<Readable>;

/** Checks every part before anything is read: count, type and sizes. */
export function checkParts(paths: readonly string[], limits: ImportLimits): void {
  if (paths.length === 0) throw new HistoryError('history_import_unreadable');
  if (paths.length > limits.parts) {
    throw new HistoryError('history_import_too_large', { limit: 'parts' });
  }
  let total = 0;
  paths.forEach((path, index) => {
    const part = index + 1;
    let size: number;
    try {
      const stats = lstatSync(path);
      if (!stats.isFile()) throw new Error('not a file');
      size = stats.size;
    } catch {
      throw new HistoryError('history_import_unreadable', { part });
    }
    if (size > limits.partBytes) {
      throw new HistoryError('history_import_too_large', { part, limit: 'partBytes' });
    }
    total += size;
    if (total > limits.totalBytes) {
      throw new HistoryError('history_import_too_large', { part, limit: 'totalBytes' });
    }
  });
}

/** Opens one part. A file that is not a ZIP is refused with its part number. */
export async function openPart(
  path: string,
  part: number,
  limits: ImportLimits,
): Promise<yauzl.ZipFile> {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    throw new HistoryError('history_import_unreadable', { part });
  }
  let zip: yauzl.ZipFile;
  try {
    if (!fstatSync(fd).isFile()) throw new HistoryError('history_import_unreadable', { part });
    zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.fromFd(
        fd,
        {
          lazyEntries: true,
          autoClose: false,
          decodeStrings: false,
          // The reader counts what it inflates. A claimed size is never trusted.
          validateEntrySizes: false,
          strictFileNames: false,
        },
        (error, opened) => (error || !opened ? reject(error) : resolve(opened)),
      );
    });
  } catch (error) {
    closeSync(fd);
    if (error instanceof HistoryError) throw error;
    throw new HistoryError('history_import_not_zip', { part });
  }
  if (zip.entryCount > limits.entries) {
    await closeZip(zip);
    throw new HistoryError('history_import_too_large', { part, limit: 'entries' });
  }
  return zip;
}

/**
 * Closes a part and resolves once its file descriptor is closed. `yauzl`
 * closes it asynchronously after the last entry stream lets go, so a read that
 * returned before then would leave the part open while the caller deletes its
 * staging folder. Every entry stream must already be destroyed.
 */
export function closeZip(zip: yauzl.ZipFile): Promise<void> {
  if (!zip.isOpen) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      zip.off('close', done);
      zip.off('error', done);
      resolve();
    };
    zip.once('close', done);
    // A failed close of a read-only descriptor leaves nothing to wait for.
    zip.once('error', done);
    zip.close();
  });
}

/** The entries of `zip`, one at a time. */
export async function* zipEntries(zip: yauzl.ZipFile, part: number): AsyncIterable<yauzl.Entry> {
  for (;;) {
    const entry = await new Promise<yauzl.Entry | null>((resolve, reject) => {
      const cleanup = () => {
        zip.off('entry', onEntry);
        zip.off('end', onEnd);
        zip.off('error', onError);
      };
      const onEntry = (found: yauzl.Entry) => {
        cleanup();
        resolve(found);
      };
      const onEnd = () => {
        cleanup();
        resolve(null);
      };
      const onError = () => {
        cleanup();
        reject(new HistoryError('history_import_unreadable', { part }));
      };
      zip.on('entry', onEntry);
      zip.on('end', onEnd);
      zip.on('error', onError);
      zip.readEntry();
    });
    if (!entry) return;
    yield entry;
  }
}

const enc = (text: string) => Buffer.from(text, 'latin1');
const CONVERSATIONS = enc('conversations.json');
const PROJECTS = enc('projects.json');
const MEMORIES = enc('memories.json');
const PROJECTS_DIR = enc('projects/');
const JSON_SUFFIX = enc('.json');
const USERS = 'users.json';
const SLASH = 0x2f;
const BACKSLASH = 0x5c;

/** What an entry is, from its raw name bytes alone. */
export function classifyEntry(raw: Buffer, limits: ImportLimits): EntryKind {
  if (raw.length > limits.nameBytes) return 'long';
  if (isUsers(raw)) return 'users';
  if (raw.equals(CONVERSATIONS)) return 'conversations.json';
  if (raw.equals(PROJECTS)) return 'projects.json';
  if (raw.equals(MEMORIES)) return 'memories.json';
  if (
    raw.length > PROJECTS_DIR.length + JSON_SUFFIX.length &&
    raw.subarray(0, PROJECTS_DIR.length).equals(PROJECTS_DIR) &&
    raw.subarray(raw.length - JSON_SUFFIX.length).equals(JSON_SUFFIX)
  ) {
    const rest = raw.subarray(PROJECTS_DIR.length);
    if (!rest.includes(SLASH) && !rest.includes(BACKSLASH)) return 'projects/*.json';
  }
  return 'other';
}

/** The last part of the name, split on either slash, is `users.json` in any case. */
function isUsers(raw: Buffer): boolean {
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === SLASH || raw[i] === BACKSLASH) start = i + 1;
  }
  return raw.subarray(start).toString('latin1').toLowerCase() === USERS;
}

/** Whether `yauzl` can inflate the entry. */
export function readable(entry: yauzl.Entry): boolean {
  return !entry.isEncrypted() && (entry.compressionMethod === 0 || entry.compressionMethod === 8);
}

/**
 * The default opener. Tests inject their own to see what is opened. The
 * inflated bytes are checked against the entry's CRC-32 as they pass
 * (`yauzl` does not check it), and `checksumFailed` says at the stream's end
 * whether they matched, so the reader can count the member as ended early
 * after reading all it held (X2).
 */
export const openEntry: EntryOpener = (zip, entry) =>
  new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(new Error('entry'));
        return;
      }
      resolve(pipeline(stream, new ChecksumCheck(entry.crc32), () => undefined));
    });
  });

/** Passes bytes through and notes at the end whether their CRC-32 is `expected`. */
class ChecksumCheck extends Transform {
  failed = false;
  private crc = 0;

  constructor(private readonly expected: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.crc = crc32(chunk, this.crc);
    this.push(chunk);
    done();
  }

  override _flush(done: () => void): void {
    this.failed = this.crc >>> 0 !== this.expected >>> 0;
    done();
  }
}

/** Whether `stream`, read to its end, failed its entry's checksum. */
export function checksumFailed(stream: Readable): boolean {
  return stream instanceof ChecksumCheck && stream.failed;
}

/** The raw bytes of an entry's name (`decodeStrings: false` gives a Buffer). */
export function rawName(entry: yauzl.Entry): Buffer {
  const name: unknown = entry.fileName;
  return Buffer.isBuffer(name) ? name : Buffer.from(String(name), 'utf8');
}
