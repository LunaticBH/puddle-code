/**
 * The statements of a search's probe (memory and history M9a), each bounded
 * by its shape so the clock can stop it between rows.
 *
 * SQLite cannot stop a statement, so a statement must never walk far without
 * yielding a row. FTS5 walks a term's list one row per row it yields, so a
 * statement of one term is always safe. FTS5's AND, and a phrase of several
 * tokens, walk their lists until the tokens meet in a row, and they ignore a
 * rowid range while doing so (`fts5ExprNodeTest_AND` in SQLite 3.53): two
 * common words that never meet would hold one statement over both lists
 * (M9a review). So:
 *
 * - One term: one statement over the whole index, newest rowid first.
 * - Several terms, one of them in at most `SEARCH_RARE_ROWS` rows: one
 *   statement of the whole expression, whose walk is bounded by that term.
 *   Each term is counted first, by a one-term statement that stops one row
 *   past the bound.
 * - Several common terms: rowid windows, newest first. In each window each
 *   term is one statement with a rowid range, which FTS5 serves, and the rows
 *   all terms share are kept. The range is bound as integers: FTS5 honours a
 *   rowid bound only when its value is an INTEGER, and better-sqlite3 binds a
 *   JavaScript number as a REAL. Bound as a REAL, the range was ignored and
 *   each window walked the term's whole list (measured 180 to 220 ms for a
 *   term in 1.8 million of 2 million rows, against 1 to 5 ms as integers). A word of several tokens is matched by its
 *   tokens there, wider than its phrase: the read-back checks the phrase.
 *
 * The clock is looked at every `SEARCH_CLOCK_ROWS` rows of every statement.
 * No statement has a `WHERE` on a joined column: the scope, the state and
 * the project are checked here, row by row.
 */
import type { HistorySearchScope } from '@puddle/shared';
import type { IndexDatabase } from '../db.js';
import type { SearchObserver, SearchStep } from './clock.js';
import type { ProbeSpec } from './expression.js';

/** Matching rows kept, at most. */
export const SEARCH_CANDIDATES = 20_000;
/** The probe's share of the budget. */
export const SEARCH_PROBE_MS = 500;
/** Rows between two looks at the clock, in every probe statement. */
export const SEARCH_CLOCK_ROWS = 64;
/** A term in at most this many rows bounds FTS5's own AND of it with others. */
export const SEARCH_RARE_ROWS = 10_000;
/** Rowids in a probe window at first, and its least and greatest. */
export const SEARCH_WINDOW_ROWIDS = 1 << 14;
const WINDOW_MIN = 1 << 10;
const WINDOW_MAX = 1 << 18;
/** A window faster than this doubles the next, slower halves it. */
const WINDOW_FAST_MS = 8;
const WINDOW_SLOW_MS = 32;

export interface Candidate {
  id: number;
  source: number;
  kind: 'chat' | 'archive';
  key: string;
  updated: string | null;
  role: 'user' | 'assistant' | 'command' | 'artifact';
  at: string | null;
  offset: number | null;
  length: number | null;
  number: number | null;
  uuid: string | null;
  /** Which of the search's probes found it first. */
  probe: number;
  /** The expression that found it: a text read back that matches only this was never a hit. */
  held: string;
  /**
   * Found by an expression wider than the strict one, so its text may hold
   * only the wider expression and never be a hit (the read-back's `wide`).
   */
  wide: boolean;
  /** bm25's score, lower is better, or null when the rows are ordered by time. */
  score: number | null;
}

type ProbeRow = Omit<Candidate, 'score' | 'probe' | 'held' | 'wide'> & {
  state: 'live' | 'reset' | 'gone';
};

export interface ProbeFilter {
  scope: HistorySearchScope;
  /** Catalogue conversation ids as decimal strings, or null for every conversation. */
  conversations: ReadonlySet<string> | null;
  /** Catalogue ids as decimal strings whose chat rows are left out, or null (M12b). */
  exclude: ReadonlySet<string> | null;
}

const JOINED = `SELECT message_text.rowid AS id, m.source AS source, s.kind AS kind, s.key AS key,
            s.state AS state, s.updated AS updated, m.role AS role, m.at AS at,
            m.offset AS offset, m.length AS length, m.number AS number, m.record_uuid AS uuid
       FROM message_text
       CROSS JOIN messages m ON m.id = message_text.rowid
       CROSS JOIN sources s ON s.id = m.source
      WHERE message_text MATCH ?`;

function keep(row: ProbeRow, filter: ProbeFilter): boolean {
  if (row.kind === 'chat' && filter.exclude?.has(row.key)) return false;
  if (row.state !== 'live') return false;
  if (filter.scope === 'chats' && row.kind !== 'chat') return false;
  if (filter.scope === 'archive' && row.kind !== 'archive') return false;
  // With a project, archive chats are left out: no archive chat has one.
  if (filter.conversations !== null)
    return row.kind === 'chat' && filter.conversations.has(row.key);
  return true;
}

/** Runs one iterator to its end or until `each` answers false, and always closes it. */
function drain<T>(rows: IterableIterator<T>, each: (row: T) => boolean): boolean {
  try {
    for (const row of rows) if (!each(row)) return false;
    return true;
  } finally {
    // Closed before any other statement: better-sqlite3 refuses one while it is open.
    rows.return?.();
  }
}

/** One probe's work: what it kept, and the clock it looks at. */
export class Scan {
  readonly kept: Candidate[] = [];
  private readonly seen = new Set<number>();
  /** Matching rows yielded, before the filter: what bm25 would rank. */
  yielded = 0;
  private rows = 0;
  private stride: number;
  /** The longest the thread went without a look at the clock. */
  longest = 0;
  /** A probe ran in rowid windows: its expression was never run whole, so bm25 must not be. */
  windowed = false;
  private readonly counts = new Map<string, { rows: number; whole: boolean }>();
  readonly started: number;

  constructor(
    private readonly db: IndexDatabase,
    private readonly filter: ProbeFilter,
    readonly now: () => number,
    private readonly observe: SearchObserver | undefined,
  ) {
    this.started = now();
    this.stride = this.started;
  }

  /** Counts a row and, every `SEARCH_CLOCK_ROWS`, looks at the clock. False once the share has passed. */
  private look(): boolean {
    this.rows += 1;
    if (this.rows % SEARCH_CLOCK_ROWS !== 0) return true;
    const time = this.now();
    this.longest = Math.max(this.longest, time - this.stride);
    this.stride = time;
    return time - this.started <= SEARCH_PROBE_MS;
  }

  private timed<T>(step: SearchStep, run: () => T): T {
    const begun = this.now();
    this.stride = begun;
    try {
      return run();
    } finally {
      const end = this.now();
      this.longest = Math.max(this.longest, end - this.stride);
      this.stride = end;
      this.observe?.(step, end - begun);
    }
  }

  /** Keeps `row` when it fits. False once `SEARCH_CANDIDATES` rows are kept. */
  private consider(row: ProbeRow, probe: number, held: string, wide: boolean): boolean {
    this.yielded += 1;
    if (this.seen.has(row.id) || !keep(row, this.filter)) return true;
    this.seen.add(row.id);
    this.kept.push({
      id: row.id,
      source: row.source,
      kind: row.kind,
      key: row.key,
      updated: row.updated,
      role: row.role,
      at: row.at,
      offset: row.offset,
      length: row.length,
      number: row.number,
      uuid: row.uuid,
      probe,
      held,
      wide,
      score: null,
    });
    return this.kept.length < SEARCH_CANDIDATES;
  }

  /**
   * Rows of `term`, counted up to `cap + 1`. Null when the clock stopped the
   * count. A whole count is kept for later calls.
   */
  count(term: string, cap: number): number | null {
    const known = this.counts.get(term);
    if (known && (known.whole || known.rows > cap)) return known.rows;
    let rows = 0;
    const whole = this.timed('count', () =>
      drain(
        this.db
          .prepare(`SELECT rowid AS id FROM message_text WHERE message_text MATCH ?`)
          .iterate(term) as IterableIterator<{ id: number }>,
        () => {
          rows += 1;
          return rows <= cap && this.look();
        },
      ),
    );
    if (!whole && rows <= cap) return null;
    this.counts.set(term, { rows, whole });
    return rows;
  }

  /** One probe, by the rules above. True when every row it matches was looked at. */
  probe(spec: ProbeSpec, at: number): boolean {
    // A phrase of one repeated token (`"the the"`) walks that token's list
    // between rows like an AND, so it is counted like one.
    if (spec.terms.length === 1 && !spec.phrased)
      return this.whole(spec.match, at, spec.match, spec.wide);
    for (const term of spec.terms) {
      const rows = this.count(term, SEARCH_RARE_ROWS);
      if (rows === null) return false;
      if (rows <= SEARCH_RARE_ROWS) return this.whole(spec.match, at, spec.match, spec.wide);
    }
    return this.windows(spec, at);
  }

  /** The whole expression, newest rowid first, in one statement. */
  private whole(match: string, at: number, held: string, wide: boolean): boolean {
    return this.timed('scan', () =>
      drain(
        this.db
          .prepare(`${JOINED} ORDER BY message_text.rowid DESC`)
          .iterate(match) as IterableIterator<ProbeRow>,
        (row) => this.consider(row, at, held, wide) && this.look(),
      ),
    );
  }

  /** Rowid windows, newest first: in each, the rows every term shares. */
  private windows(spec: ProbeSpec, at: number): boolean {
    this.windowed = true;
    const top = this.db.prepare(`SELECT max(id) AS id FROM messages`).get() as {
      id: number | null;
    };
    const ids = this.db.prepare(
      `SELECT rowid AS id FROM message_text WHERE message_text MATCH ? AND rowid BETWEEN ? AND ?`,
    );
    const joined = this.db.prepare(
      `${JOINED} AND message_text.rowid BETWEEN ? AND ? ORDER BY message_text.rowid DESC`,
    );
    const others = spec.terms.slice(0, -1);
    const last = spec.terms.at(-1)!;
    // The tokens of a phrase found apart: the read-back tells them from the phrase.
    const held = spec.terms.join(' AND ');
    const wide = spec.wide || spec.phrased;
    let span = SEARCH_WINDOW_ROWIDS;
    for (let hi = top.id ?? 0; hi >= 1;) {
      const lo = Math.max(1, hi - span + 1);
      const begun = this.now();
      let shared: Set<number> | null = null;
      for (const term of others) {
        const next = new Set<number>();
        const before: Set<number> | null = shared;
        const ended = this.timed('window', () =>
          drain(
            ids.iterate(term, BigInt(lo), BigInt(hi)) as IterableIterator<{ id: number }>,
            (row) => {
              if (before === null || before.has(row.id)) next.add(row.id);
              return this.look();
            },
          ),
        );
        if (!ended) return false;
        shared = next;
        if (shared.size === 0) break;
      }
      if (shared === null || shared.size > 0) {
        const within: Set<number> | null = shared;
        const ended = this.timed('window', () =>
          drain(
            joined.iterate(last, BigInt(lo), BigInt(hi)) as IterableIterator<ProbeRow>,
            (row) => {
              if (within !== null && !within.has(row.id)) return this.look();
              return this.consider(row, at, held, wide) && this.look();
            },
          ),
        );
        if (!ended) return false;
      }
      if (this.now() - this.started > SEARCH_PROBE_MS) return lo === 1;
      const took = this.now() - begun;
      if (took < WINDOW_FAST_MS) span = Math.min(span * 2, WINDOW_MAX);
      else if (took > WINDOW_SLOW_MS) span = Math.max(span / 2, WINDOW_MIN);
      hi = lo - 1;
    }
    return true;
  }
}
