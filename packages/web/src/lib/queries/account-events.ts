import type { QueryClient } from '@tanstack/react-query';
import type { Account } from '@puddle/shared';
import type { AccountEvent } from '../transport/ws';
import { markProfileParityStale } from './parity-queries';

/**
 * The account change event. It lands when a login is verified after its login PTY exits
 * (15.1): the flag flips once the dialog is already closed, and the push is what turns the
 * settings badge green without a reload. It also lands when a background usage read for the
 * account has ended (fork 66): the account's usage is marked stale, so an open view reads it
 * again and a closed one reads nothing. A list whose login did not change keeps its identity,
 * so nothing that shows it renders again. Every continue capacity read (fork 81, K19) counts
 * other accounts, so each is marked stale too, and a shown limit banner reads it again.
 */
export async function applyAccountEvent(client: QueryClient, event: AccountEvent): Promise<void> {
  for (const [key, data] of client.getQueriesData<Account[]>({ queryKey: ['accounts'] })) {
    if (!data?.some((row) => row.id === event.account_id && row.logged_in !== event.logged_in)) {
      continue;
    }
    client.setQueryData(
      key,
      data.map((row) =>
        row.id === event.account_id ? { ...row, logged_in: event.logged_in } : row,
      ),
    );
  }
  // A login's ending (fork 83) follows its own flag change event, which marks the reads stale.
  if (event.login_state !== undefined) return;
  await Promise.all([
    client.invalidateQueries({ queryKey: ['account-usage', event.account_id] }),
    client.invalidateQueries({ queryKey: ['continue-capacity'] }),
    // The parity report shows the login too. Marked stale only: a read starts the agent.
    markProfileParityStale(client, event.profile_id),
  ]);
}
