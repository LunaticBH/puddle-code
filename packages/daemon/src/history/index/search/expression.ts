/**
 * The FTS5 expression of a search (memory and history M9a). One rule: the
 * index's own tokenizer decides what a word is. Each word the owner typed is
 * tokenised by a TEMP FTS5 table with the index's settings and read back
 * through a TEMP `fts5vocab` table of type `instance`, so no fold or Unicode
 * table of Puddle's own ever disagrees with what the index stored.
 *
 * Each word becomes one quoted phrase of its tokens, the phrases are joined
 * with AND, and the whole is bound as one parameter: no character typed
 * reaches SQLite as query syntax. A word with no token (`---`, an emoji) is
 * dropped, because FTS5 reads it as an empty phrase that matches nothing.
 *
 * The last token of the last word decides how it is matched (measured in the
 * M9 attack): one character whole, two or three as a prefix the index's
 * `prefix='2 3'` serves. Four or more would be a prefix the prefix index does
 * not serve, which merges every matching term before the first row, and a
 * `fts5vocab` read of the words it starts reads every document of each word
 * (229 ms for one word in 4.5 million rows, scale script, 2026-12-16). So it
 * is probed twice instead: as the whole word, then by its first three
 * characters as a prefix, and the read-back keeps only texts that match the
 * strict expression, where the token is a prefix of its own length.
 */
import { HistoryError } from '../../errors.js';
import { INDEX_TOKENIZE, type IndexDatabase } from '../db.js';
import type { SearchObserver } from './clock.js';

export interface SearchExpression {
  /**
   * What a text must match to be a hit: the read-back checks each text read
   * back against it, and the snippet's marks come from it.
   */
  strict: string;
  /**
   * The expressions the probe runs on the index, in order, each served by the
   * index without merging the doclists of many terms. The first finds only
   * hits of `strict`. A later one may find more rows than `strict` would.
   */
  probes: string[];
}

const quote = (tokens: readonly string[]) => `"${tokens.join(' ').replaceAll('"', '""')}"`;

const chars = (token: string) => [...token].length;

/** The tokens of each word, in order, as the index's tokenizer reads them. Words with none are left out. */
export function tokenise(
  db: IndexDatabase,
  words: readonly string[],
  observe?: SearchObserver,
): string[][] {
  db.exec(`DROP TABLE IF EXISTS temp.search_word_terms`);
  db.exec(`DROP TABLE IF EXISTS temp.search_words`);
  db.exec(
    `CREATE VIRTUAL TABLE temp.search_words USING fts5(word, tokenize = '${INDEX_TOKENIZE}')`,
  );
  try {
    db.exec(
      `CREATE VIRTUAL TABLE temp.search_word_terms USING fts5vocab(temp, search_words, instance)`,
    );
    const insert = db.prepare(`INSERT INTO temp.search_words (rowid, word) VALUES (?, ?)`);
    words.forEach((word, index) => insert.run(index + 1, word));
    const started = performance.now();
    const rows = db
      .prepare(`SELECT doc, term FROM temp.search_word_terms ORDER BY doc, offset`)
      .all() as Array<{ doc: number; term: string }>;
    observe?.('tokenise', performance.now() - started);
    const tokens = words.map((): string[] => []);
    for (const row of rows) tokens[row.doc - 1]?.push(row.term);
    return tokens.filter((list) => list.length > 0);
  } finally {
    db.exec(`DROP TABLE IF EXISTS temp.search_word_terms`);
    db.exec(`DROP TABLE IF EXISTS temp.search_words`);
  }
}

/**
 * The expression for `q`, already free of control characters and trimmed on
 * the daemon's thread. Throws `history_query_empty` when no word has a token.
 */
export function buildExpression(
  db: IndexDatabase,
  q: string,
  observe?: SearchObserver,
): SearchExpression {
  const words = q.split(/\s+/u).filter((word) => word !== '');
  const tokens = tokenise(db, words, observe);
  if (tokens.length === 0) throw new HistoryError('history_query_empty');
  const head = tokens.slice(0, -1).map(quote);
  const last = tokens.at(-1)!;
  const token = last.at(-1)!;
  const length = chars(token);
  const and = (phrase: string) => [...head, phrase].join(' AND ');
  if (length < 2) {
    const match = and(quote(last));
    return { strict: match, probes: [match] };
  }
  if (length <= 3) {
    const match = and(`${quote(last)}*`);
    return { strict: match, probes: [match] };
  }
  // Four characters or more: the whole word, then a superset through the
  // prefix index's three characters, which the read-back narrows to `strict`.
  const wide = [...last.slice(0, -1), [...token].slice(0, 3).join('')];
  return {
    strict: and(`${quote(last)}*`),
    probes: [and(quote(last)), and(`${quote(wide)}*`)],
  };
}
