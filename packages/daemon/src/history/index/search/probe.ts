/**
 * The probe of a search (memory and history M9a): which indexed messages
 * match, bounded in work as well as rows.
 *
 * One statement, run through `iterate()`, asks FTS5 for the matching rowids
 * highest first, which streams (the M9 attack measured 40 ms for 20,001 rows
 * of 1.2 million, joined). It joins each to its `messages` and `sources` rows
 * on their keys and has NO `WHERE` on a joined column: a filter inside the
 * statement could reject many rows between two it yields, and then the clock
 * could not stop it. The scope, the state and the project are checked here.
 *
 * A long last word gives two expressions (`expression.ts`): they run in turn
 * under the same bounds, and the rows of the first come first.
 *
 * `bm25()` does all its work before its first row, and that work grows with
 * every row the expression matches in the whole table. So it runs, as one
 * more statement per expression, only when every probe statement ended with
 * at most `SEARCH_CANDIDATES` rows yielded in all. Otherwise the kept rows are
 * ordered by time, newest first. The hidden `rank` column is never used.
 */
import type { HistorySearchScope } from '@puddle/shared';
import type { IndexDatabase } from '../db.js';
import type { SearchClock, SearchObserver } from './clock.js';

/** Matching rows kept, at most. */
export const SEARCH_CANDIDATES = 20_000;
/** The probe's share of the budget. */
export const SEARCH_PROBE_MS = 500;
/** Rows between two looks at the clock. */
export const SEARCH_CLOCK_ROWS = 1_000;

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
  /** Which of the search's probe expressions found it first. */
  probe: number;
  /** bm25's score, lower is better, or null when the rows are ordered by time. */
  score: number | null;
}

interface ProbeRow extends Omit<Candidate, 'score' | 'probe'> {
  state: 'live' | 'reset' | 'gone';
}

export interface ProbeFilter {
  scope: HistorySearchScope;
  /** Catalogue conversation ids as decimal strings, or null for every conversation. */
  conversations: ReadonlySet<string> | null;
}

export interface ProbeResult {
  /** Best first: by score when ranked, else by time, newest first. */
  candidates: Candidate[];
  /** Not every matching row was looked at. */
  cut: boolean;
}

function keep(row: ProbeRow, filter: ProbeFilter): boolean {
  if (row.state !== 'live') return false;
  if (filter.scope === 'chats' && row.kind !== 'chat') return false;
  if (filter.scope === 'archive' && row.kind !== 'archive') return false;
  // With a project, archive chats are left out: no archive chat has one.
  if (filter.conversations !== null)
    return row.kind === 'chat' && filter.conversations.has(row.key);
  return true;
}

const time = (at: string | null) => {
  if (at === null) return null;
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? null : parsed;
};

/** Newest first, rows with no time last, then the higher rowid. */
export function byTime(a: Candidate, b: Candidate): number {
  const ta = time(a.at);
  const tb = time(b.at);
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  return b.id - a.id;
}

/** By score when both have one, else by time. */
export function byRank(a: Candidate, b: Candidate): number {
  if (a.score !== null && b.score !== null && a.score !== b.score) return a.score - b.score;
  return byTime(a, b);
}

/** One expression's rows, newest rowid first, into `kept`. Returns whether its statement ended. */
function scan(
  db: IndexDatabase,
  match: string,
  at: number,
  filter: ProbeFilter,
  kept: Candidate[],
  seen: Set<number>,
  limits: { started: number; yielded: number },
  observe: SearchObserver | undefined,
  now: () => number,
): boolean {
  const statement = db.prepare(
    `SELECT message_text.rowid AS id, m.source AS source, s.kind AS kind, s.key AS key,
            s.state AS state, s.updated AS updated, m.role AS role, m.at AS at,
            m.offset AS offset, m.length AS length, m.number AS number, m.record_uuid AS uuid
       FROM message_text
       CROSS JOIN messages m ON m.id = message_text.rowid
       CROSS JOIN sources s ON s.id = m.source
      WHERE message_text MATCH ?
      ORDER BY message_text.rowid DESC`,
  );
  const started = now();
  let yielded = 0;
  let ended = true;
  // The longest SQLite holds the thread without a row: before the first, and
  // over each stride of `SEARCH_CLOCK_ROWS` rows (an upper bound on one step).
  let stride = started;
  let longest = 0;
  const rows = statement.iterate(match) as IterableIterator<ProbeRow>;
  try {
    for (const row of rows) {
      yielded += 1;
      limits.yielded += 1;
      if (yielded === 1 && observe) {
        stride = now();
        observe('first', stride - started);
      }
      if (!seen.has(row.id) && keep(row, filter)) {
        seen.add(row.id);
        kept.push({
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
          probe: at,
          score: null,
        });
        if (kept.length >= SEARCH_CANDIDATES) {
          ended = false;
          break;
        }
      }
      if (yielded % SEARCH_CLOCK_ROWS === 0) {
        const time = now();
        longest = Math.max(longest, time - stride);
        stride = time;
        if (time - limits.started > SEARCH_PROBE_MS) {
          ended = false;
          break;
        }
      }
    }
  } finally {
    // Closed before any other statement: better-sqlite3 refuses one while it is open.
    rows.return?.();
  }
  if (observe) {
    const time = now();
    if (yielded === 0) observe('first', time - started);
    observe('stride', Math.max(longest, time - stride));
    observe('probe', time - started);
  }
  return ended;
}

/**
 * Runs `probes` in order, sharing one candidate bound and one time share, and
 * keeps each row once, tagged with the first expression that found it. Rows
 * of an earlier expression come first: they are better matches.
 */
export function probe(
  db: IndexDatabase,
  probes: readonly string[],
  filter: ProbeFilter,
  clock: SearchClock,
  observe?: SearchObserver,
  now: () => number = () => performance.now(),
): ProbeResult {
  const kept: Candidate[] = [];
  const seen = new Set<number>();
  const limits = { started: now(), yielded: 0 };
  let ended = true;
  for (const [at, match] of probes.entries()) {
    ended = scan(db, match, at, filter, kept, seen, limits, observe, now);
    // A probe that stopped on the clock means the time and the next check agree.
    clock.check();
    if (!ended) break;
  }
  if (ended && limits.yielded <= SEARCH_CANDIDATES) {
    for (const [at, match] of probes.entries()) {
      const rankStarted = now();
      const scores = new Map<number, number>();
      const wanted = new Set(kept.filter((row) => row.probe === at).map((row) => row.id));
      if (wanted.size === 0) continue;
      for (const row of db
        .prepare(
          `SELECT rowid AS id, bm25(message_text) AS score FROM message_text WHERE message_text MATCH ?`,
        )
        .iterate(match) as Iterable<{ id: number; score: number }>) {
        if (wanted.has(row.id)) scores.set(row.id, row.score);
      }
      observe?.('rank', now() - rankStarted);
      for (const row of kept) if (row.probe === at) row.score = scores.get(row.id) ?? null;
    }
    kept.sort((a, b) => a.probe - b.probe || byRank(a, b));
  } else {
    kept.sort((a, b) => a.probe - b.probe || byTime(a, b));
  }
  return { candidates: kept, cut: !ended };
}
