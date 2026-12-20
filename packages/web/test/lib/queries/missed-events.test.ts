/**
 * A return to the window no longer reads every stale query (roadmap responsiveness D5), so the
 * queries that events keep current must catch up on what the socket missed while it was down.
 * Sessions and project details already read again on reconnect (sessionPromptsOnConnection).
 * The project catalogue's counts and the accounts' login flags read again here, with the host
 * facts a replaced daemon may answer differently and every query whose read failed meanwhile.
 */
import { expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  missedEventsOnConnection,
  NO_RECONNECT_READ,
} from '../../../src/lib/queries/missed-events';

it('reads the catalogue, accounts and host facts again only after an outage', () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const onConnection = missedEventsOnConnection(client);
  onConnection(true);
  expect(invalidate).not.toHaveBeenCalled();
  onConnection(false);
  expect(invalidate).not.toHaveBeenCalled();
  onConnection(true);
  const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey).filter(Boolean);
  expect(keys).toEqual([
    ['project-catalogue'],
    ['accounts'],
    ['agents'],
    ['compilation-capabilities'],
    ['config'],
  ]);
  const calls = invalidate.mock.calls.length;
  onConnection(true);
  expect(invalidate).toHaveBeenCalledTimes(calls);
});

it('reads again a mounted query whose read failed, and leaves a good one alone', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const reads = { repos: 0, layouts: 0 };
  const failing = new QueryObserver(client, {
    queryKey: ['repos'],
    queryFn: () => {
      reads.repos++;
      return Promise.reject(new Error('down'));
    },
  });
  const good = new QueryObserver(client, {
    queryKey: ['layouts', 'p1', 'none'],
    queryFn: () => {
      reads.layouts++;
      return Promise.resolve([]);
    },
  });
  const offFailing = failing.subscribe(() => undefined);
  const offGood = good.subscribe(() => undefined);
  await vi.waitFor(() => expect(client.getQueryState(['repos'])?.status).toBe('error'));
  await vi.waitFor(() =>
    expect(client.getQueryState(['layouts', 'p1', 'none'])?.status).toBe('success'),
  );
  expect(reads).toEqual({ repos: 1, layouts: 1 });
  const onConnection = missedEventsOnConnection(client);
  onConnection(false);
  onConnection(true);
  await vi.waitFor(() => expect(reads.repos).toBe(2));
  expect(reads.layouts).toBe(1);
  offFailing();
  offGood();
});

it('leaves a failed query alone when it asks to keep its failure', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  let reads = 0;
  const kept = new QueryObserver(client, {
    queryKey: ['kept'],
    queryFn: () => {
      reads++;
      return Promise.reject(new Error('down'));
    },
    meta: NO_RECONNECT_READ,
  });
  const off = kept.subscribe(() => undefined);
  await vi.waitFor(() => expect(client.getQueryState(['kept'])?.status).toBe('error'));
  const onConnection = missedEventsOnConnection(client);
  onConnection(false);
  onConnection(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reads).toBe(1);
  off();
});
