/**
 * The probe of a search (memory and history M9a): which indexed messages
 * match, bounded in work as well as rows.
 *
 * Its statements are run by `scan.ts`, each bounded by its shape so the clock
 * can stop it between rows. They ask FTS5 for the matching rowids highest
 * first, which streams, and join each to its `messages` and `sources` rows on
 * their keys with NO `WHERE` on a joined column. The scope, the state and the
 * project are checked in code.
 *
 * A long last word gives two probes (`expression.ts`): they run in turn under
 * the same bounds, and the rows of the first come first.
 *
 * `bm25()` does all its work before its first row, and that work grows with
 * every row the expression matches in the whole table. So it runs, as one
 * more statement per probe, only when every probe ran its expression whole,
 * ended, and yielded at most `SEARCH_CANDIDATES` rows in all. Otherwise the
 * kept rows are ordered by time, newest first. The hidden `rank` column is
 * never used.
 */
import type { IndexDatabase } from '../db.js';
import type { SearchClock, SearchObserver } from './clock.js';
import type { ProbeSpec } from './expression.js';
import { Scan, SEARCH_CANDIDATES, type Candidate, type ProbeFilter } from './scan.js';

export {
  SEARCH_CANDIDATES,
  SEARCH_CLOCK_ROWS,
  SEARCH_PROBE_MS,
  SEARCH_RARE_ROWS,
  type Candidate,
  type ProbeFilter,
} from './scan.js';

export interface ProbeResult {
  /** Best first: by score when ranked, else by time, newest first. */
  candidates: Candidate[];
  /** Not every matching row was looked at. */
  cut: boolean;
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

/**
 * Runs `probes` in order, sharing one candidate bound and one time share, and
 * keeps each row once, tagged with the first probe that found it. Rows of an
 * earlier probe come first: they are better matches.
 */
export function probe(
  db: IndexDatabase,
  probes: readonly ProbeSpec[],
  filter: ProbeFilter,
  clock: SearchClock,
  observe?: SearchObserver,
  now: () => number = () => performance.now(),
): ProbeResult {
  const scan = new Scan(db, filter, now, observe);
  let ended = true;
  for (const [at, spec] of probes.entries()) {
    ended = scan.probe(spec, at);
    // A probe that stopped on the clock means the time and the next check agree.
    clock.check();
    if (!ended) break;
  }
  if (observe) {
    observe('stride', scan.longest);
    observe('probe', now() - scan.started);
  }
  const kept = scan.kept;
  if (ended && !scan.windowed && scan.yielded <= SEARCH_CANDIDATES) {
    for (const [at, spec] of probes.entries()) {
      const rankStarted = now();
      const scores = new Map<number, number>();
      const wanted = new Set(kept.filter((row) => row.probe === at).map((row) => row.id));
      if (wanted.size === 0) continue;
      for (const row of db
        .prepare(
          `SELECT rowid AS id, bm25(message_text) AS score FROM message_text WHERE message_text MATCH ?`,
        )
        .iterate(spec.match) as Iterable<{ id: number; score: number }>) {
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
