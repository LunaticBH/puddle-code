import type { Dir, Dirent } from 'node:fs';
import type * as fsp from 'node:fs/promises';
import {
  PROJECT_MEMORY_NAME_UNITS,
  PROJECT_MEMORY_SCAN_ENTRIES,
  windowsNameProblem,
} from '@puddle/shared';
import { errorCode } from '../history/files.js';
import { badName, filePastScan, fileGone, placeGone } from './errors.js';

/**
 * Folder entries of a memory place (memory and history M18a). Names are read
 * as raw bytes and decoded strictly. A request's name is accepted only when it
 * equals a real entry byte for byte, and every path used afterwards is built
 * from that entry, never from the request. So `..`, `a/b.md`, a case twin, a
 * device name or an alternate data stream needs no pattern: none equals an
 * entry, or the decoding rule keeps it from ever being sent.
 */

export type EntryFs = Pick<typeof fsp, 'opendir'>;

/** What a listed entry is. Links (a junction too) are never followed. */
export type EntryKind = 'file' | 'link' | 'folder' | 'other';

export interface Entry {
  readonly name: string;
  readonly kind: EntryKind;
}

const NAME_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The name a raw entry may be shown and asked for by, or null when it is never
 * sent: bytes that are not UTF-8, a U+FFFD (Windows reports a lone surrogate
 * as one, so such a name cannot be opened by what Node reports), a name past
 * 1,024 UTF-16 units, or on Windows a name Windows refuses.
 */
export function entryName(raw: Buffer, platform: NodeJS.Platform): string | null {
  let name: string;
  try {
    name = NAME_DECODER.decode(raw);
  } catch {
    return null;
  }
  if (name.length === 0 || name.length > PROJECT_MEMORY_NAME_UNITS) return null;
  if (name.includes('�')) return null;
  if (platform === 'win32' && windowsNameProblem(name) !== null) return null;
  return name;
}

export function entryKind(
  entry: Pick<Dirent, 'isFile' | 'isSymbolicLink' | 'isDirectory'>,
): EntryKind {
  if (entry.isSymbolicLink()) return 'link';
  if (entry.isFile()) return 'file';
  if (entry.isDirectory()) return 'folder';
  return 'other';
}

/** Opens `real` for raw names. Node's types do not model the buffer encoding of `opendir`. */
async function openRaw(fs: EntryFs, real: string): Promise<Dir> {
  return fs.opendir(real, { encoding: 'buffer' } as unknown as Parameters<typeof fs.opendir>[1]);
}

function rawName(entry: Dirent): Buffer {
  const name = entry.name as unknown;
  return Buffer.isBuffer(name) ? name : Buffer.from(String(name), 'utf8');
}

export interface Scan {
  /** Entries whose names may be sent, first seen first. */
  readonly entries: Entry[];
  /** Entries never sent: bad names and names decoding to one already seen. */
  readonly unnamed: number;
  /** The scan stopped at 4,096 entries. */
  readonly cut: boolean;
}

/** Reads at most 4,096 entries of `real`, closing the folder before it answers. */
export async function scanEntries(
  fs: EntryFs,
  real: string,
  platform: NodeJS.Platform,
): Promise<Scan> {
  const dir = await openRaw(fs, real);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let unnamed = 0;
  let read = 0;
  let cut = false;
  try {
    for (;;) {
      if (read >= PROJECT_MEMORY_SCAN_ENTRIES) {
        cut = true;
        break;
      }
      const entry = await dir.read();
      if (entry === null) break;
      read++;
      const name = entryName(rawName(entry), platform);
      if (name === null || seen.has(name)) {
        unnamed++;
        continue;
      }
      seen.add(name);
      entries.push({ name, kind: entryKind(entry) });
    }
  } finally {
    await dir.close().catch(() => undefined);
  }
  return { entries, unnamed, cut };
}

/**
 * The entry of `real` whose raw name is exactly `name`'s UTF-8 bytes. 400 for
 * an empty or overlong name before any file call. 404 when no entry matches or
 * the match would never be sent, and a 404 with `details.cut` when the scan
 * stopped at 4,096 entries without a match.
 */
export async function findEntry(
  fs: EntryFs,
  real: string,
  name: string,
  platform: NodeJS.Platform,
): Promise<Entry> {
  if (name.length === 0 || name.length > PROJECT_MEMORY_NAME_UNITS) throw badName();
  const wanted = Buffer.from(name, 'utf8');
  let dir: Dir;
  try {
    dir = await openRaw(fs, real);
  } catch (error) {
    // The folder went away after the places were made.
    if (errorCode(error) === 'ENOENT') throw placeGone();
    throw error;
  }
  let read = 0;
  let found: Entry | null = null;
  let stopped = false;
  try {
    for (;;) {
      if (read >= PROJECT_MEMORY_SCAN_ENTRIES) {
        stopped = true;
        break;
      }
      const entry = await dir.read();
      if (entry === null) break;
      read++;
      const raw = rawName(entry);
      if (!raw.equals(wanted)) continue;
      const decoded = entryName(raw, platform);
      if (decoded !== null) found = { name: decoded, kind: entryKind(entry) };
      break;
    }
  } finally {
    await dir.close().catch(() => undefined);
  }
  if (found) return found;
  throw stopped ? filePastScan() : fileGone();
}
