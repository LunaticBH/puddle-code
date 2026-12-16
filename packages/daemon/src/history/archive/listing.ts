/**
 * `claude-app/INDEX.md`, the archive's readable table of contents (memory and
 * history M4, roadmap section 4.2): every chat, newest first, with its title,
 * dates and file. A title comes from the export, so every line break becomes a
 * space and every ASCII punctuation character is escaped with a backslash,
 * which CommonMark allows for any of them. No title can then end its cell,
 * start a heading, open a code span, a link or HTML, or forge a marker.
 */
import { replaceFile, type ArchiveFs, type RenameRetry } from '../files.js';
import type { ManifestEntry } from './manifest.js';

export const INDEX_FILE = 'INDEX.md';

const LINE_BREAKING = /[\p{Cc}\u{2028}\u{2029}\u{85}]/gu;
const PUNCTUATION = /[!-/:-@[-`{-~]/g;

/** A title made safe for one table cell. */
export function indexCell(text: string): string {
  return text.replace(LINE_BREAKING, ' ').replace(PUNCTUATION, (c) => `\\${c}`);
}

/** Newest first by `updated`, then `created`, then uuid. Undated chats last. */
export function newestFirst(a: ManifestEntry, b: ManifestEntry): number {
  const au = a.updated ?? a.created ?? '';
  const bu = b.updated ?? b.created ?? '';
  if (au !== bu) return au < bu ? 1 : -1;
  return a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0;
}

/** Writes `dir/INDEX.md` through a temp file and a rename. */
export function writeIndex(
  fs: ArchiveFs,
  dir: string,
  entries: ReadonlyMap<string, ManifestEntry>,
  retry: RenameRetry,
): Promise<'done' | 'busy'> {
  const sorted = [...entries.values()].sort(newestFirst);
  function* lines(): Iterable<string> {
    yield '# Claude app chats\n\n';
    if (sorted.length === 0) {
      yield 'No chats have been imported yet.\n';
      return;
    }
    yield `${sorted.length} ${sorted.length === 1 ? 'chat' : 'chats'}, newest first.\n\n`;
    yield '| Title | Created | Updated | File |\n| --- | --- | --- | --- |\n';
    for (const entry of sorted) {
      const created = indexCell(entry.created ?? '');
      const updated = indexCell(entry.updated ?? '');
      yield `| ${indexCell(entry.title)} | ${created} | ${updated} | [${entry.uuid}.md](${entry.file}) |\n`;
    }
  }
  return replaceFile(fs, dir, INDEX_FILE, lines(), retry);
}
