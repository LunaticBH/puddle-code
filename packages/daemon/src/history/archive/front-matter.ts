/**
 * The front matter of an archived chat file, read back (memory and history
 * M4). The chat file itself is the truth for what is on disk, so the store and
 * a manifest rebuild read it, never more than its first 8 KiB.
 *
 * The writer (`format.ts`) puts one `key: value` per line between two `---`
 * lines, each value an integer or a one-line JSON string. Anything else, a
 * front matter that does not close within 8 KiB included, reads as
 * unreadable, never as a guess.
 */
import { DIGEST_PREFIX } from './digest.js';
import { errorCode, openRegular, type ArchiveFs } from '../files.js';

export const FRONT_MATTER_BYTES = 8 * 1024;

export interface ArchiveFrontMatter {
  puddle_archive: number;
  uuid?: string;
  title?: string;
  /** 1 when `title` was cut (X1): the whole title is under "## Full title". */
  title_cut?: number;
  /** The digest of the whole title, when it was cut. */
  title_digest?: string;
  created?: string;
  updated?: string;
  messages: number;
  artifacts?: number;
  /** How many artifacts have a file in `artifacts/<uuid>/` (X1). */
  artifact_files?: number;
  account?: string;
  source_digest: string;
}

export type FrontMatterRead =
  | { state: 'missing' }
  /** A link or something other than a regular file: never read or touched. */
  | { state: 'unsafe' }
  | { state: 'unreadable' }
  | { state: 'ok'; fields: ArchiveFrontMatter };

const LINE = /^([a-z_]{1,40}): (.*)$/;
const DIGEST = new RegExp(`^${DIGEST_PREFIX}[0-9a-f]{64}$`);
const NUMBERS = new Set(['puddle_archive', 'messages', 'artifacts', 'artifact_files', 'title_cut']);
const STRINGS = new Set([
  'source',
  'uuid',
  'title',
  'title_digest',
  'created',
  'updated',
  'account',
  'source_digest',
]);

/** The front matter in the first bytes of a chat file, or null. */
export function parseFrontMatter(head: Buffer): ArchiveFrontMatter | null {
  const text = head.toString('utf8');
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---\n', 3);
  if (end === -1) return null;
  const values = new Map<string, number | string>();
  for (const line of text.slice(4, end).split('\n')) {
    const match = LINE.exec(line);
    if (!match) return null;
    const [, key, raw] = match as unknown as [string, string, string];
    if (values.has(key)) return null;
    if (NUMBERS.has(key)) {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(raw)) return null;
      values.set(key, Number(raw));
    } else if (STRINGS.has(key)) {
      if (!raw.startsWith('"')) return null;
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        return null;
      }
      if (typeof value !== 'string') return null;
      values.set(key, value);
    }
    // An unknown key with a well-formed line belongs to a newer format: kept out.
  }
  const archive = values.get('puddle_archive');
  const messages = values.get('messages');
  const digest = values.get('source_digest');
  if (typeof archive !== 'number' || typeof messages !== 'number') return null;
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return null;
  const out: ArchiveFrontMatter = { puddle_archive: archive, messages, source_digest: digest };
  for (const key of ['uuid', 'title', 'title_digest', 'created', 'updated', 'account'] as const) {
    const value = values.get(key);
    if (typeof value === 'string') out[key] = value;
  }
  const artifacts = values.get('artifacts');
  if (typeof artifacts === 'number') out.artifacts = artifacts;
  const artifactFiles = values.get('artifact_files');
  if (typeof artifactFiles === 'number') out.artifact_files = artifactFiles;
  const titleCut = values.get('title_cut');
  if (typeof titleCut === 'number') out.title_cut = titleCut;
  return out;
}

/** Reads the front matter of the chat file at `path`, at most `FRONT_MATTER_BYTES`. */
export async function readFrontMatter(fs: ArchiveFs, path: string): Promise<FrontMatterRead> {
  let stats;
  try {
    stats = await fs.lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { state: 'missing' };
    return { state: 'unreadable' };
  }
  if (stats.isSymbolicLink() || !stats.isFile()) return { state: 'unsafe' };
  // Checked again on the handle, so a FIFO swapped in after the lstat never blocks (X1).
  let opened;
  try {
    opened = await openRegular(fs, path);
  } catch {
    return { state: 'unreadable' };
  }
  if (opened.state === 'missing') return { state: 'missing' };
  if (opened.state === 'unsafe') return { state: 'unsafe' };
  const handle = opened.handle;
  try {
    const buffer = Buffer.alloc(FRONT_MATTER_BYTES);
    let got = 0;
    while (got < buffer.length) {
      const { bytesRead } = await handle.read(buffer, got, buffer.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    const fields = parseFrontMatter(buffer.subarray(0, got));
    return fields ? { state: 'ok', fields } : { state: 'unreadable' };
  } catch {
    return { state: 'unreadable' };
  } finally {
    await handle.close().catch(() => {});
  }
}
