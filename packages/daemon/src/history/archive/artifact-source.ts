/**
 * The mark that binds an artifacts folder to the chat file it was recovered
 * from (X1). Each folder the store writes holds `.puddle-source`, one line
 * with the `source_digest` of its chat. The artifact route serves a file only
 * when the folder's mark equals the digest in the chat's front matter, so an
 * older version's folder left in place by a failed move is never served as
 * the current chat's. The name starts with a dot, so it never matches an
 * artifact name (`<n>-<slug>.txt`).
 */
import { join } from 'node:path';
import { DIGEST_PREFIX } from './digest.js';
import { openRegular, type ArchiveFs } from '../files.js';

export const ARTIFACT_SOURCE_FILE = '.puddle-source';

/**
 * The first archive format (`puddle_archive`) whose artifacts folders carry a
 * mark and whose front matter says `artifact_files`. An older chat file's
 * folder has neither, so its artifacts are held until an import writes them.
 */
export const MARKED_ARCHIVE_FORMAT = 2;

/** At most this many bytes of a mark are read. A real one is 72. */
export const ARTIFACT_SOURCE_BYTES = 128;

const MARK = new RegExp(`^(${DIGEST_PREFIX}[0-9a-f]{64})\\n$`);

export function artifactSourceText(digest: string): string {
  return `${digest}\n`;
}

/** The digest a mark's bytes name, or null for anything else. */
export function parseArtifactSource(bytes: Buffer): string | null {
  if (bytes.length >= ARTIFACT_SOURCE_BYTES) return null;
  return MARK.exec(bytes.toString('utf8'))?.[1] ?? null;
}

/**
 * The digest the folder `dir` is marked with: null when it has no mark, or
 * one that is not a regular file or does not parse.
 */
export async function readArtifactSource(fs: ArchiveFs, dir: string): Promise<string | null> {
  let opened;
  try {
    opened = await openRegular(fs, join(dir, ARTIFACT_SOURCE_FILE));
  } catch {
    // Unproven: the folder is not taken as this version's, so it is kept, never served.
    return null;
  }
  if (opened.state !== 'ok') return null;
  try {
    const buffer = Buffer.alloc(ARTIFACT_SOURCE_BYTES);
    let got = 0;
    while (got < buffer.length) {
      const { bytesRead } = await opened.handle.read(buffer, got, buffer.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return parseArtifactSource(buffer.subarray(0, got));
  } catch {
    return null;
  } finally {
    await opened.handle.close().catch(() => {});
  }
}
