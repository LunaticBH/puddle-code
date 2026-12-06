/**
 * The parity report is shared by the Settings panel and the move dialog for a minute. A
 * login, an account added or deleted, or a profile settings change makes it stale without
 * reading it again: each read starts the agent for every account, so the next opening reads
 * afresh instead. The hooks that call this need a React renderer, which this package's tests
 * do not have, so the helper is tested directly.
 */
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { markProfileParityStale, parityQueryKey } from '../../../src/lib/queries/parity-queries';

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mine = parityQueryKey('abcdef0123', 'claude-code');
  const other = parityQueryKey('0123456789', 'claude-code');
  client.setQueryData(mine, { accounts: [] });
  client.setQueryData(other, { accounts: [] });
  return { client, mine, other };
}

describe('markProfileParityStale', () => {
  it('marks one profile’s reports stale and reads nothing', async () => {
    const { client, mine, other } = seeded();
    const read = vi.fn(async () => ({ accounts: [] }));
    // An observer that would read on refetch: marking stale must not call it.
    client.setQueryDefaults(['profile-parity'], { queryFn: read });
    await markProfileParityStale(client, 'abcdef0123');
    expect(client.getQueryState(mine)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('marks every profile’s reports stale when the profile is not known', async () => {
    const { client, mine, other } = seeded();
    await markProfileParityStale(client);
    expect(client.getQueryState(mine)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(true);
  });
});
