import type { QueryClient } from '@tanstack/react-query';

/**
 * Events keep the project catalogue's counts (status) and the accounts' login flags (account)
 * current, and a return to the window reads neither (roadmap responsiveness D5). An event sent
 * while the socket was down is lost, so the first connection after an outage marks both stale:
 * an open view reads them again and a closed one reads nothing. Sessions and project details do
 * the same in `sessionPromptsOnConnection`.
 */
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
  };
}
