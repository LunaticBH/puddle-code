/**
 * Searching the history index (memory and history M9a, roadmap section 4.4),
 * in the history worker. The daemon's thread never runs an index statement
 * and never reads a transcript or an archive file for a search.
 *
 * - `search/expression.ts` builds the FTS5 expression with the index's own
 *   tokenizer.
 * - `search/probe.ts` finds the matching rows within a bound of work.
 * - `search/read-back.ts` reads every kept hit back from its place and checks
 *   it again before it is returned, with `search/snippet.ts`'s TEMP table.
 *
 * The index is opened through `holdIndex` only, and only inside a window: the
 * daemon's thread hands a search in only after `demand` said a window is open.
 * The whole task has `SEARCH_BUDGET_MS` from the moment the worker starts it,
 * and throws `history_slow` past it. Replies hold ids, counts, roles, times,
 * snippets and cursors: never a path. Nothing of the query goes into an error.
 */
import { loadChatTranscript } from '../../agents/chat-transcripts.js';
import { HistoryError, isHistoryError } from '../errors.js';
import { nodeArchiveFs } from '../files.js';
import { waiting, type IndexQueue } from './catch-up.js';
import { isCorruptIndexError } from './db.js';
import { discardIndex, holdIndex } from './hold.js';
import type { CatchUpContext } from './slice.js';
import { nodeSourceFs } from './sources.js';
import { SearchClock } from './search/clock.js';
import { buildExpression } from './search/expression.js';
import { probe, type Candidate } from './search/probe.js';
import { readBack, type FoundConversation, type SearchDeps } from './search/read-back.js';
import { CheckTable } from './search/snippet.js';
import type { HistorySearchScope } from '@puddle/shared';

export interface SearchInput {
  profilesDir: string;
  profile: string;
  q: string;
  scope: HistorySearchScope;
  /** Catalogue conversation ids as decimal strings, when the search is narrowed to a project. */
  conversations: string[] | null;
  limit: number;
  hits: number;
  /** Catalogue ids as decimal strings whose chat rows are left out (M12b). */
  exclude?: string[] | undefined;
}

export interface SearchOutput {
  conversations: FoundConversation[];
  counts: IndexQueue;
  cut: boolean;
  partial: boolean;
  /** A source was marked for a fresh read: the daemon asks for a pass. */
  reset: boolean;
}

export interface SearchOptions extends Partial<SearchDeps> {
  /** The clock the budget is measured on. Tests jump it. */
  now?: () => number;
}

/** Each source's rows best first, sources ordered by their best row, then the newer source. */
function group(candidates: readonly Candidate[]) {
  const groups = new Map<number, Candidate[]>();
  for (const row of candidates) {
    const list = groups.get(row.source);
    if (list) list.push(row);
    else groups.set(row.source, [row]);
  }
  // `candidates` is already best first, so each source's first row is its best
  // and the sources come in the order of their best rows. Equal best rows (a
  // shared score) fall to the newer source.
  const ordered = [...groups.entries()].map(([source, rows]) => ({ source, rows }));
  const position = new Map(candidates.map((row, at) => [row.id, at]));
  ordered.sort((a, b) => {
    const best = position.get(a.rows[0]!.id)! - position.get(b.rows[0]!.id)!;
    const sa = a.rows[0]!.score;
    const sb = b.rows[0]!.score;
    if (sa !== null && sb !== null && sa === sb) {
      const ua = a.rows[0]!.updated ?? '';
      const ub = b.rows[0]!.updated ?? '';
      if (ua !== ub) return ua < ub ? 1 : -1;
    }
    return best;
  });
  return ordered;
}

export async function searchIndex(
  input: SearchInput,
  context: CatchUpContext,
  options: SearchOptions = {},
): Promise<SearchOutput> {
  const clock = new SearchClock(options.now);
  const deps: SearchDeps = {
    fs: nodeArchiveFs,
    sourceFs: nodeSourceFs,
    platform: process.platform,
    hooks: loadChatTranscript,
    ...options,
  };
  const opened = await holdIndex(
    { profilesDir: input.profilesDir, profile: input.profile },
    { fs: deps.fs },
  );
  if (opened.state !== 'ready') throw new HistoryError('history_unavailable');
  const index = opened.index;
  const db = index.db;
  let check: CheckTable | null = null;
  try {
    context.throwIfCancelled();
    const expression = buildExpression(db, input.q, deps.observe);
    clock.check();
    context.throwIfCancelled();
    const counts = (): IndexQueue => {
      const started = performance.now();
      // An agent's own conversation is left out of the counts as of the hits (F1).
      const queue = waiting(db, input.exclude?.[0]);
      deps.observe?.('counts', performance.now() - started);
      return queue;
    };
    const found = probe(
      db,
      expression.probes,
      {
        scope: input.scope,
        conversations: input.conversations === null ? null : new Set(input.conversations),
        exclude: input.exclude && input.exclude.length > 0 ? new Set(input.exclude) : null,
      },
      clock,
      deps.observe,
      options.now,
    );
    context.throwIfCancelled();
    check = new CheckTable(db, deps.observe);
    const back = await readBack({
      index,
      strict: expression.strict,
      groups: group(found.candidates),
      limit: input.limit,
      hits: input.hits,
      check,
      clock,
      context,
      deps,
    });
    context.throwIfCancelled();
    return {
      conversations: back.conversations,
      counts: counts(),
      cut: found.cut || back.cut,
      partial: back.partial,
      reset: back.reset,
    };
  } catch (error) {
    if (isHistoryError(error)) throw error;
    if (isCorruptIndexError(error)) {
      // SQLite proved the file broken: the next open makes a fresh one.
      check = null;
      await discardIndex(index, { fs: deps.fs });
      throw new HistoryError('history_unavailable');
    }
    if (String((error as { code?: unknown } | null)?.code ?? '').startsWith('SQLITE_'))
      throw new HistoryError('history_unavailable');
    throw error;
  } finally {
    // Dropped also when the task throws, so the connection holds no TEMP table.
    try {
      check?.drop();
    } catch {
      // The connection is closed or broken: nothing is left on it.
    }
  }
}
