/**
 * Folding a shared config reply or a connectors check into the cached parity report changes
 * only those parts (roadmap responsiveness L3). The login and usage parts keep the age and the
 * stale mark of the read that produced them, so the panel and the move dialog never show an
 * old login or capacity as current after an item action.
 */
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { ProfileParity, SharedConfigAccountReport } from '@puddle/shared';
import { parityQueryKey } from '../../src/lib/queries/parity-queries';
import {
  foldIntoParityReport,
  settleConfigReply,
} from '../../src/features/settings/sections/parity/settle';

const READ_AT = 1_000_000;

function report(): ProfileParity {
  return {
    agent_type: 'claude-code',
    connectors_url: null,
    accounts: [
      {
        account_id: 1,
        label: 'a1',
        logged_in: false,
        login_check: 'checked',
        retention_days: 3650,
        usage: {
          windows: null,
          captured_at: null,
          live_report: null,
          remaining_percentage: 40,
          source: 'usage',
        },
        config: { shared_config: true, error: null, categories: {} as never },
        connectors: { state: 'not_checked', names: [], missing: [] },
      },
    ],
  };
}

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = parityQueryKey('abcdef0123', 'claude-code');
  client.setQueryData(key, report(), { updatedAt: READ_AT });
  return { client, key };
}

const reply = (): { accounts: SharedConfigAccountReport[] } => ({
  accounts: [{ account_id: 1, agent_type: 'claude-code', items: [], error: null }],
});

describe('settleConfigReply', () => {
  it('keeps the age of the read that produced the report', async () => {
    const { client, key } = seeded();
    await settleConfigReply(client, key, reply(), 'items');
    const state = client.getQueryState(key);
    expect(state?.dataUpdatedAt).toBe(READ_AT);
    expect(state?.isInvalidated).toBe(false);
  });

  it('keeps a stale mark and reads nothing', async () => {
    const { client, key } = seeded();
    const read = vi.fn(async () => report());
    client.setQueryDefaults(['profile-parity'], { queryFn: read });
    await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    await settleConfigReply(client, key, reply(), 'items');
    const state = client.getQueryState(key);
    expect(state?.isInvalidated).toBe(true);
    expect(state?.dataUpdatedAt).toBe(READ_AT);
    expect(read).not.toHaveBeenCalled();
  });

  it('marks the report for a read when the reply cannot be placed', async () => {
    const { client, key } = seeded();
    await settleConfigReply(client, key, undefined);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

describe('foldIntoParityReport', () => {
  it('keeps the age and the stale mark of a connectors fold', async () => {
    const { client, key } = seeded();
    await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    await foldIntoParityReport(client, key, (cached) => ({ ...cached, connectors_url: 'x' }));
    const state = client.getQueryState(key);
    expect(client.getQueryData<ProfileParity>(key)?.connectors_url).toBe('x');
    expect(state?.dataUpdatedAt).toBe(READ_AT);
    expect(state?.isInvalidated).toBe(true);
  });
});
