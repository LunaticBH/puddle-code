import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { PROJECT_MEMORY_LIMITS, type ProjectMemoryReadOnlyReason } from '@puddle/shared';
import { errorCode, openRegular, type ArchiveFs } from '../history/files.js';

/**
 * Reading one memory file (memory and history M18a). At most 256 KiB plus one
 * byte is read, so a longer file is known to be cut. The handle is closed
 * before the answer is built and is never held across another await: on
 * Windows a held handle would make Claude's own rename over the file fail.
 *
 * Windows has no `O_NOFOLLOW`, so there the opened handle's `ino` and `dev`
 * are compared with an `lstat` taken before the open, as the native jobs
 * reader does: a link swapped in between would otherwise be followed.
 */

export type ReadFs = Pick<ArchiveFs, 'lstat' | 'open'>;

/** `.md` in any case: the only files read as memory text. */
export const MEMORY_TEXT = /\.md$/i;

export type FileRead =
  | { readonly state: 'missing' }
  | { readonly state: 'unsafe' }
  | {
      readonly state: 'ok';
      /** The bytes kept: all of a whole file, or the cut prefix ending on a whole character. */
      readonly bytes: Buffer;
      readonly whole: boolean;
      readonly size: number;
      readonly mtimeMs: number;
    };

export async function readBounded(
  fs: ReadFs,
  path: string,
  platform: NodeJS.Platform,
): Promise<FileRead> {
  let before: BigIntStats | null = null;
  if (platform === 'win32') {
    try {
      before = await fs.lstat(path, { bigint: true });
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return { state: 'missing' };
      throw error;
    }
  }
  const opened = await openRegular(fs, path);
  if (opened.state !== 'ok') return opened;
  const handle = opened.handle;
  const limit = PROJECT_MEMORY_LIMITS.readBytes;
  let size: number;
  let mtimeMs: number;
  let total = 0;
  const buffer = Buffer.alloc(limit + 1);
  try {
    if (before !== null) {
      const stat = await handle.stat({ bigint: true });
      if (stat.ino !== before.ino || stat.dev !== before.dev) return { state: 'unsafe' };
      size = Number(stat.size);
      mtimeMs = Number(stat.mtimeNs) / 1e6;
    } else {
      const stat = await handle.stat();
      size = stat.size;
      mtimeMs = stat.mtimeMs;
    }
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
  } finally {
    await handle.close();
  }
  if (total <= limit) {
    // Whole: judged by what was read, so a file that changed after the stat
    // still answers its own bytes.
    return { state: 'ok', bytes: buffer.subarray(0, total), whole: true, size: total, mtimeMs };
  }
  return {
    state: 'ok',
    bytes: trimPartialCharacter(buffer.subarray(0, limit)),
    whole: false,
    size: Math.max(size, total),
    mtimeMs,
  };
}

/** Drops a partial UTF-8 sequence at the end of a cut prefix: at most 3 bytes, by its lead byte. */
export function trimPartialCharacter(bytes: Buffer): Buffer {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return need > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface Decoded {
  readonly text: string | null;
  readonly shownBytes: number;
  readonly sha256: string | null;
  /** The reasons the bytes give, without `busy`, in the schema's order. */
  readonly reasons: ProjectMemoryReadOnlyReason[];
}

/** The text, hash and read-only reasons of what `readBounded` kept. */
export function decodeRead(read: Extract<FileRead, { state: 'ok' }>): Decoded {
  const reasons: ProjectMemoryReadOnlyReason[] = [];
  if (!read.whole) reasons.push('cut');
  let text: string | null = null;
  try {
    text = TEXT_DECODER.decode(read.bytes);
  } catch {
    reasons.push('not_utf8');
  }
  const bytes = read.bytes;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    reasons.push('bom');
  if (bytes.includes(0x0d)) reasons.push('cr');
  return {
    text,
    shownBytes: text === null ? 0 : bytes.length,
    sha256: read.whole ? sha256Hex(bytes) : null,
    reasons,
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
