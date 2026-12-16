/**
 * A chat's title in the archive (memory and history X1, F22). The front
 * matter, the heading, the manifest and the reader's header hold it cut to
 * `TITLE_CHARS` code points, so the front matter always fits its 8 KiB bound
 * whatever the export holds. A cut title is marked so, with a digest of the
 * whole title for the store's unchanged check, and the whole title stays in
 * the chat file (`format.ts`, "## Full title").
 *
 * No `@puddle/shared` import: the import runs in the history worker, and the
 * shared limit `HISTORY_ARCHIVE_LIMITS.titleChars` is the same number (a test
 * holds them equal).
 */
import { createHash } from 'node:crypto';
import { DIGEST_PREFIX } from './digest.js';

export const TITLE_CHARS = 1_000;

/** Text cut to `TITLE_CHARS` code points, and whether it was. */
export function cutTitle(title: string): { title: string; cut: boolean } {
  if (title.length <= TITLE_CHARS) return { title, cut: false };
  const points = Array.from(title);
  if (points.length <= TITLE_CHARS) return { title, cut: false };
  return { title: points.slice(0, TITLE_CHARS).join(''), cut: true };
}

export interface ArchiveTitle {
  /** The whole title. */
  full: string;
  /** What the front matter, the heading and the manifest hold. */
  title: string;
  cut: boolean;
  /** The digest of the whole title when it was cut, else null. */
  digest: string | null;
}

export function archiveTitleOf(full: string): ArchiveTitle {
  const { title, cut } = cutTitle(full);
  const digest = cut
    ? `${DIGEST_PREFIX}${createHash('sha256').update(full, 'utf8').digest('hex')}`
    : null;
  return { full, title, cut, digest };
}
