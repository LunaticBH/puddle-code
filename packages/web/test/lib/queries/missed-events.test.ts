/**
 * A return to the window no longer reads every stale query (roadmap responsiveness D5), so the
 * queries that events keep current must catch up on what the socket missed while it was down.
 * Sessions and project details already read again on reconnect (sessionPromptsOnConnection).
 * The project catalogue's counts and the accounts' login flags read again here.
 */
import { expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { missedEventsOnConnection } from '../../../src/lib/queries/missed-events';

it('reads the catalogue and accounts again only after an outage', () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const onConnection = missedEventsOnConnection(client);
  onConnection(true);
  expect(invalidate).not.toHaveBeenCalled();
  onConnection(false);
  expect(invalidate).not.toHaveBeenCalled();
  onConnection(true);
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    ['project-catalogue'],
    ['accounts'],
  ]);
  onConnection(true);
  expect(invalidate).toHaveBeenCalledTimes(2);
});
