import type { AccountRun, FileCredit, UsageAttribution } from '../adapter.js';

/**
 * Which account a transcript record is counted for (K18, SPEC §5 "Account usage").
 * Every account of a profile reads the shared store's transcripts through its
 * links, so a count of "this account's files" counts the same turns for every
 * account. Provider-neutral: the adapter reads each record's time.
 *
 * The evidence is Puddle's own record of the runtime owners that held each
 * conversation, with the account each ran under and when (`AccountRun`). An
 * owner's account never changes, a switch starts a new owner on the target
 * only after the source's owner has exited, and the agent stamps each record
 * with the host's clock when it writes it. So a record belongs to the account
 * whose run held the conversation at its time.
 *
 * - A conversation with no run (never run by Puddle's owners, or older than
 *   them) is the account's own in its own folder, as before, and shared through
 *   a link into the shared store, where every account reads it.
 * - A conversation whose runs were all one account's is wholly that account's,
 *   whatever its records' times: a conversation that never moved counts as before.
 * - Otherwise each record goes to the accounts that may have written it: the
 *   runs holding the conversation at its time, or outside every run the runs
 *   beside it (before the first, its account). One account owns it. Several
 *   share it, and it is counted as shared for each of them and for no other.
 *   A record without a time is shared by every account that ran the conversation.
 */
export function usageAttribution(
  account: number,
  runs: ReadonlyMap<string, readonly AccountRun[]>,
): UsageAttribution {
  return {
    file(ref, linked) {
      const list = ref === null ? undefined : runs.get(ref);
      if (!list?.length) return linked ? SHARED : OWN;
      const accounts = new Set(list.map((run) => run.account));
      if (!accounts.has(account)) return OTHER;
      if (accounts.size === 1) return OWN;
      const sorted = [...list].sort(
        (x, y) => x.from - y.from || (x.until ?? Infinity) - (y.until ?? Infinity),
      );
      return {
        key: `runs:${JSON.stringify(sorted.map((run) => [run.account, run.from, run.until]))}`,
        at: (time) => {
          const writers = writersAt(sorted, time);
          if (!writers.has(account)) return 'other';
          return writers.size === 1 ? 'own' : 'shared';
        },
      };
    },
  };
}

const OWN: FileCredit = { whole: 'own', key: 'own' };
const OTHER: FileCredit = { whole: 'other', key: 'other' };
const SHARED: FileCredit = { whole: 'shared', key: 'shared' };

/** The accounts that may have written a record of a conversation at `time` (ms). */
export function writersAt(runs: readonly AccountRun[], time: number | null): Set<number> {
  if (time === null || !Number.isFinite(time)) return new Set(runs.map((run) => run.account));
  const holding = runs.filter(
    (run) => run.from <= time && (run.until === null || time <= run.until),
  );
  if (holding.length) return new Set(holding.map((run) => run.account));
  // Outside every run: the latest run that ended before it and the first after it.
  let ended = -Infinity;
  let next = Infinity;
  for (const run of runs) {
    if (run.until !== null && run.until < time) ended = Math.max(ended, run.until);
    if (run.from > time) next = Math.min(next, run.from);
  }
  return new Set(
    runs
      .filter((run) => (run.until !== null && run.until === ended) || run.from === next)
      .map((run) => run.account),
  );
}
