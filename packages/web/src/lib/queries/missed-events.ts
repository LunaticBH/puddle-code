import type { QueryClient } from '@tanstack/react-query';

/**
 * Events keep the project catalogue's counts (status) and the accounts' login flags (account)
 * current, and a return to the window reads neither (roadmap responsiveness D5). An event sent
 * while the socket was down is lost, so the first connection after an outage marks both stale.
 * A daemon replaced meanwhile (a host update) may answer the agents list, compilation
 * capabilities and config differently, and no event says so, so those are marked too. A read that
 * failed during the outage left its query in error, and nothing else reads it again, so every
 * query in error is marked as well, apart from one whose meta is `NO_RECONNECT_READ`. Only an open view reads: a closed one reads nothing. Sessions
 * and project details do the same in `sessionPromptsOnConnection`.
 */
/**
 * The meta of a query whose failure stands until its view mounts again, so the first connection
 * after an outage leaves it in error (memory and history M17b, the continued read).
 */
export const NO_RECONNECT_READ = { noReconnectRead: true } as const;

export function missedEventsOnConnection(client: QueryClient): (connected: boolean) => void {
  let lost = false;
  return (connected) => {
    if (!connected) {
      lost = true;
      return;
    }
    if (!lost) return;
    lost = false;
    void client.invalidateQueries({ queryKey: ['project-catalogue'] });
    void client.invalidateQueries({ queryKey: ['accounts'] });
    void client.invalidateQueries({ queryKey: ['agents'] });
    void client.invalidateQueries({ queryKey: ['compilation-capabilities'] });
    void client.invalidateQueries({ queryKey: ['config'] });
    void client.invalidateQueries({
      predicate: (query) => query.state.status === 'error' && query.meta?.noReconnectRead !== true,
    });
  };
}
