/**
 * Checking a text read back against the expression, and its snippet (memory
 * and history M9a). The index is contentless, so `snippet()` cannot run on
 * it: the texts read back go into a TEMP FTS5 table with the index's
 * tokenizer and prefix settings, and that table is matched with the same
 * expression. A text holds when the table finds it.
 *
 * Every control character is a space before the insert. The tokenizer treats
 * them as separators, so no token changes, and then `char(1)` and `char(2)`
 * in the result can only be marks, and a NUL never cuts a text short.
 * `snippet()` may return one run of Chinese text whole, because it is one
 * token, so the cut to `SEARCH_SNIPPET_CHARS` is done here, never inside a
 * surrogate pair, and every mark is clipped to it.
 */
import { INDEX_SEARCH_WIRE } from '../../worker/tasks/index-contracts.js';
import { INDEX_PREFIX, INDEX_TOKENIZE, type IndexDatabase } from '../db.js';
import type { SearchObserver } from './clock.js';

export const SEARCH_SNIPPET_CHARS = INDEX_SEARCH_WIRE.limits.snippetChars;
/** Tokens `snippet()` is asked for: more than fit, so the cut is ours. */
const SNIPPET_TOKENS = 40;
/** Characters kept before the first mark, when the text must be cut. */
const LEAD_CHARS = 60;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

export interface Snippet {
  text: string;
  marks: Array<[number, number]>;
}

/** The marked snippet `snippet()` gave, as plain text and `[start, length]` marks in UTF-16 units. */
export function parseMarks(marked: string): Snippet {
  let text = '';
  const marks: Array<[number, number]> = [];
  let open: number | null = null;
  for (const char of marked) {
    if (char === '\u0001') {
      open = text.length;
    } else if (char === '\u0002') {
      if (open !== null && text.length > open) marks.push([open, text.length - open]);
      open = null;
    } else {
      text += char;
    }
  }
  return { text, marks };
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Cuts to at most `max` UTF-16 units around the first mark, never inside a surrogate pair. */
export function cutSnippet(snippet: Snippet, max = SEARCH_SNIPPET_CHARS): Snippet {
  const { text } = snippet;
  if (text.length <= max)
    return { text, marks: snippet.marks.slice(0, INDEX_SEARCH_WIRE.limits.marks) };
  const first = snippet.marks[0]?.[0] ?? 0;
  let start = Math.max(0, Math.min(first - LEAD_CHARS, text.length - max));
  if (start > 0 && isLow(text.charCodeAt(start))) start += 1;
  let end = Math.min(text.length, start + max);
  if (end < text.length && isHigh(text.charCodeAt(end - 1))) end -= 1;
  const marks: Array<[number, number]> = [];
  for (const [at, length] of snippet.marks) {
    const from = Math.max(at, start);
    const to = Math.min(at + length, end);
    if (to > from) marks.push([from - start, to - from]);
  }
  return { text: text.slice(start, end), marks: marks.slice(0, INDEX_SEARCH_WIRE.limits.marks) };
}

/** A TEMP FTS5 table on the held connection, dropped by `drop()` in the caller's `finally`. */
export class CheckTable {
  constructor(
    private readonly db: IndexDatabase,
    private readonly observe?: SearchObserver,
  ) {
    db.exec(`DROP TABLE IF EXISTS temp.search_check`);
    db.exec(
      `CREATE VIRTUAL TABLE temp.search_check USING fts5(text, prefix = '${INDEX_PREFIX}', tokenize = '${INDEX_TOKENIZE}')`,
    );
  }

  /**
   * For each text: its cut snippet when it matches `match`, `'held'` when it
   * matches only `held` (the wider expression the probe found it with), else
   * null.
   */
  check(texts: readonly string[], match: string, held?: string): Array<Snippet | 'held' | null> {
    const started = performance.now();
    const db = this.db;
    db.prepare(`DELETE FROM temp.search_check`).run();
    const insert = db.prepare(`INSERT INTO temp.search_check (rowid, text) VALUES (?, ?)`);
    texts.forEach((text, index) => insert.run(index + 1, text.replace(CONTROL, ' ')));
    const found = new Map<number, string>();
    for (const row of db
      .prepare(
        `SELECT rowid AS id, snippet(search_check, 0, char(1), char(2), '…', ${SNIPPET_TOKENS}) AS marked
           FROM temp.search_check WHERE search_check MATCH ?`,
      )
      .all(match) as Array<{ id: number; marked: string }>)
      found.set(row.id, row.marked);
    const wide = new Set<number>();
    if (held !== undefined && held !== match && found.size < texts.length)
      for (const row of db
        .prepare(`SELECT rowid AS id FROM temp.search_check WHERE search_check MATCH ?`)
        .all(held) as Array<{ id: number }>)
        wide.add(row.id);
    db.prepare(`DELETE FROM temp.search_check`).run();
    this.observe?.('check', performance.now() - started);
    return texts.map((_, index) => {
      const marked = found.get(index + 1);
      if (marked !== undefined) return cutSnippet(parseMarks(marked));
      return wide.has(index + 1) ? 'held' : null;
    });
  }

  drop(): void {
    this.db.exec(`DROP TABLE IF EXISTS temp.search_check`);
  }
}
