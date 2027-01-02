/**
 * The account change event (protocol 15.1) also says that a background usage read for the
 * account has ended (fork 66, roadmap responsiveness L2). The browser then reads that account's
 * usage again, and only an open view reads: a closed popover reads nothing. The hooks need a
 * React renderer, which this package's tests do not have, so the handler is tested directly.
 */
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { Account } from '@puddle/shared';
import { applyAccountEvent } from '../../../src/lib/queries/account-events';
import { parityQueryKey } from '../../../src/lib/queries/parity-queries';

const profile = 'abcdef0123';
const account = (id: number, logged_in: boolean): Account => ({
  id,
  profile_id: profile,
  agent_type: 'claude-code',
  label: `a${id}`,
  config_dir: `/preview/a${id}`,
  skip_permissions_default: false,
  logged_in,
  created_at: '2026-12-08T10:00:00.000Z',
});

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = [account(1, true), account(2, false)];
  client.setQueryData(['accounts', profile], list);
  client.setQueryData(['account-usage', 1], { account_id: 1 });
  client.setQueryData(['account-usage', 2], { account_id: 2 });
  client.setQueryData(parityQueryKey(profile, 'claude-code'), { accounts: [] });
  return { client, list };
}

describe('applyAccountEvent', () => {
  it('marks only that account’s usage stale, and the parity report without reading it', async () => {
    const { client } = seeded();
    const read = vi.fn(async () => ({ accounts: [] }));
    client.setQueryDefaults(['profile-parity'], { queryFn: read });
    await applyAccountEvent(client, { account_id: 1, profile_id: profile, logged_in: true });
    expect(client.getQueryState(['account-usage', 1])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['account-usage', 2])?.isInvalidated).toBe(false);
    expect(client.getQueryState(parityQueryKey(profile, 'claude-code'))?.isInvalidated).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it('marks every continue capacity read stale, since it counts other accounts (K19)', async () => {
    const { client } = seeded();
    client.setQueryData(['continue-capacity', 's1', null], { model: null, accounts: [] });
    client.setQueryData(['continue-capacity', 's2', 'Fable'], { model: null, accounts: [] });
    await applyAccountEvent(client, { account_id: 2, profile_id: profile, logged_in: true });
    for (const key of [
      ['continue-capacity', 's1', null],
      ['continue-capacity', 's2', 'Fable'],
    ])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('only patches the flag for a login ending, which follows its own flag change (fork 83)', async () => {
    const { client } = seeded();
    await applyAccountEvent(client, {
      account_id: 2,
      profile_id: profile,
      logged_in: true,
      login_state: 'signed_in',
    });
    expect(client.getQueryData<Account[]>(['accounts', profile])?.[1]?.logged_in).toBe(true);
    expect(client.getQueryState(['account-usage', 2])?.isInvalidated).toBe(false);
    expect(client.getQueryState(parityQueryKey(profile, 'claude-code'))?.isInvalidated).toBe(false);
  });

  it('keeps the account list as it is when the login did not change', async () => {
    const { client, list } = seeded();
    await applyAccountEvent(client, { account_id: 1, profile_id: profile, logged_in: true });
    // The same array: nothing that shows the list renders again for a usage refresh.
    expect(client.getQueryData(['accounts', profile])).toBe(list);
  });

  it('updates the login in every list that holds the account', async () => {
    const { client } = seeded();
    client.setQueryData(['accounts', undefined], [account(2, false)]);
    await applyAccountEvent(client, { account_id: 2, profile_id: profile, logged_in: true });
    const lists = client.getQueriesData<Account[]>({ queryKey: ['accounts'] });
    for (const [, data] of lists) {
      expect(data?.find((row) => row.id === 2)?.logged_in).toBe(true);
    }
    expect(
      client.getQueryData<Account[]>(['accounts', profile])?.find((row) => row.id === 1)?.logged_in,
    ).toBe(true);
  });
});
