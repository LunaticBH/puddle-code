import type { SessionStore } from '../../db/stores/sessions.js';
import type { AccountRun } from '../adapter.js';

/** Runtime owners read per synchronous query. */
const PAGE_OWNERS = 500;

/**
 * Every run of the profile's agent, by conversation (K18): the account each
 * runtime owner ran under, from its creation to its end (null while it runs).
 * Read in pages of `pageSize` owners, giving way to the event loop between
 * them, so a long history never holds the daemon in one query. The daemon
 * writes both times as ISO strings. One that does not parse anyway widens its
 * run to the whole history, so its account counts as a writer of every record
 * of that conversation rather than of none.
 */
export async function loadConversationRuns(
  source: Pick<SessionStore, 'conversationRunsPage'>,
  profileId: string,
  agentType: string,
  pageSize = PAGE_OWNERS,
): Promise<Map<string, AccountRun[]>> {
  const runs = new Map<string, AccountRun[]>();
  for (let after = 0; ;) {
    const page = source.conversationRunsPage(profileId, agentType, after, pageSize);
    for (const row of page.rows) {
      const from = Date.parse(row.created_at);
      const until = row.ended_at === null ? null : Date.parse(row.ended_at);
      const readable = Number.isFinite(from) && (until === null || Number.isFinite(until));
      const run: AccountRun = readable
        ? { account: row.account_id, from, until }
        : { account: row.account_id, from: -Infinity, until: null };
      const list = runs.get(row.ref);
      if (list) list.push(run);
      else runs.set(row.ref, [run]);
    }
    if (page.next === null) return runs;
    after = page.next;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
