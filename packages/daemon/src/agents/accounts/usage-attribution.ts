import type { AccountRun, FileCredit, UsageAttribution, UsageCredit } from '../adapter.js';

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
 * with the host's clock when it writes it. So a record written while owners
 * held the conversation belongs to their account.
 *
 * - A record written while owners held its conversation is their account's
 *   own, or shared when owners of several accounts held it then.
 * - A record no owner held at its time (before the conversation's first owner,
 *   between two, after the last: history from before runtime owners, turns
 *   written outside Puddle, a fork's copied turns) is not placed. It is shared.
 *   A record without a time is the own of the conversation's one account, and
 *   shared when several accounts held it.
 * - A conversation no owner held is the account's own in its own folder, and
 *   shared through a link into the shared store, where every account reads it.
 * - An account that never held a conversation skips its file unread.
 * - `accounts` are the profile's accounts of this agent. When the asking
 *   account is the only one, nothing it reads is shared with anybody: a record
 *   no other account answered is its own. An empty list never means alone.
 *
 * A shared record counts for the accounts that held its conversation (or, for
 * a conversation no owner held, for every account reading it) and in no
 * account's own totals, so no record is ever the own of two accounts.
 */
export function usageAttribution(
  account: number,
  runs: ReadonlyMap<string, readonly AccountRun[]>,
  accounts: readonly number[],
): UsageAttribution {
  const alone = accounts.length > 0 && accounts.every((id) => id === account);
  return {
    file(ref, linked) {
      const list = ref === null ? undefined : runs.get(ref);
      if (!list?.length) return linked && !alone ? SHARED : OWN;
      const holders = new Set(list.map((run) => run.account));
      if (!holders.has(account)) return OTHER;
      // Only this account held it, and no other account could have written it.
      if (alone && holders.size === 1) return OWN;
      const sorted = [...list].sort(
        (x, y) => x.from - y.from || (x.until ?? Infinity) - (y.until ?? Infinity),
      );
      return {
        key: `runs:${alone ? 'alone' : 'profile'}:${JSON.stringify(
          sorted.map((run) => [run.account, run.from, run.until]),
        )}`,
        at: (time) => {
          const credit = creditFor(account, writersAt(sorted, time));
          return alone && credit === 'shared' ? 'own' : credit;
        },
      };
    },
  };
}

const OWN: FileCredit = { whole: 'own', key: 'own' };
const OTHER: FileCredit = { whole: 'other', key: 'other' };
const SHARED: FileCredit = { whole: 'shared', key: 'shared' };

/** No known writer is shared. Otherwise the account's own when it alone may have written it. */
function creditFor(account: number, writers: ReadonlySet<number> | null): UsageCredit {
  if (writers === null) return 'shared';
  if (!writers.has(account)) return 'other';
  return writers.size === 1 ? 'own' : 'shared';
}

/**
 * The accounts that may have written a record of a conversation at `time` (ms):
 * those whose runs held the conversation then, or every account that held it
 * when the record has no time. Null when no run held it at that time: something
 * Puddle did not record wrote it, and any account may have.
 */
export function writersAt(runs: readonly AccountRun[], time: number | null): Set<number> | null {
  if (time === null || !Number.isFinite(time)) return new Set(runs.map((run) => run.account));
  const holding = runs.filter(
    (run) => run.from <= time && (run.until === null || time <= run.until),
  );
  return holding.length ? new Set(holding.map((run) => run.account)) : null;
}
