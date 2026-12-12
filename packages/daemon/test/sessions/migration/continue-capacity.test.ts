import { describe, expect, it, vi } from 'vitest';
import { continueCapacitySchema, type Account, type Session } from '@puddle/shared';
import type { AgentAdapter, LiveRateLimits } from '../../../src/agents/adapter.js';
import { claudeUsageScopes } from '../../../src/agents/claude-code/usage-scopes.js';
import { parseUsageOutput } from '../../../src/agents/claude-code/usage-cli.js';
import { continueCapacity } from '../../../src/sessions/migration/capacity.js';

/**
 * What the chat's limit banner offers (K19): each other account's capacity for
 * the session's model, from what Puddle already holds (the usage reader's kept
 * windows and the status line's live ones), counted by the same rule as
 * automatic continue. Every value is synthetic except the window lines, which
 * are the ones seen on real accounts on 2026-12-12.
 */

const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const B = ['Current session: 26% used', 'Current week (Fable): 100% used'];
const A = ['Current week (all models): 99% used', 'Current week (Fable): 83% used'];

let ids = 0;
function account(label: string, change: Partial<Account> = {}): Account {
  ids += 1;
  return {
    id: ids,
    profile_id: 'p1',
    agent_type: 'stub',
    label,
    config_dir: `/nowhere/${label}`,
    logged_in: true,
    skip_permissions_default: false,
    created_at: '2026-12-01T00:00:00.000Z',
    ...change,
  } as Account;
}

function setup(options: {
  accounts: Account[];
  usage?: Record<string, string[] | 'stale'>;
  live?: Record<string, LiveRateLimits>;
  scopes?: boolean;
}) {
  const adapter = {
    id: 'stub',
    ...(options.scopes === false ? {} : { usageScopes: claudeUsageScopes }),
    liveRateLimits: vi.fn((target: Account) => options.live?.[target.label] ?? null),
  } as unknown as AgentAdapter;
  const subscription = vi.fn((_adapter: AgentAdapter, target: Account) => {
    const lines = options.usage?.[target.label];
    if (lines === undefined) return { subscription: null, subscription_state: 'unavailable' };
    const windows = parseUsageOutput((lines === 'stale' ? B : lines).join('\n'))!;
    return {
      subscription: { windows, captured_at: null },
      subscription_state: lines === 'stale' ? 'refreshing' : 'current',
    };
  });
  const deps = {
    accounts: {
      get: (id: number) => options.accounts.find((row) => row.id === id)!,
      list: (profile: string) => options.accounts.filter((row) => row.profile_id === profile),
    },
    adapters: { get: () => adapter },
    subscription: subscription as never,
    now: () => NOW,
  };
  return { deps, adapter, subscription };
}

/** A status line report a minute old, its windows resetting in an hour. */
const statusLine = (now: number, used: Record<string, number>) =>
  ({
    captured_at: new Date(now - 60_000).toISOString(),
    windows: Object.entries(used).map(([key, used_percentage]) => ({
      key,
      used_percentage,
      resets_at: new Date(now + 3_600_000).toISOString(),
    })),
  }) as unknown as LiveRateLimits;

const session = (from: Account, change: Partial<Session> = {}) =>
  ({
    id: 's1',
    kind: 'agent',
    agent_type: 'stub',
    account_id: from.id,
    agent_model: null,
    ...change,
  }) as Session;

describe('continueCapacity', () => {
  it('reads b as able to run a Haiku session and a as able with 1% (the seen case)', () => {
    const a = account('a');
    const b = account('b');
    const { deps } = setup({ accounts: [a, b], usage: { a: A, b: B } });

    const fromA = continueCapacity(deps, session(a, { agent_model: 'haiku' }));
    expect(continueCapacitySchema.parse(fromA)).toEqual({
      model: 'Haiku',
      accounts: [{ account_id: b.id, remaining_percentage: 74 }],
    });
    const fromB = continueCapacity(deps, session(b, { agent_model: 'haiku' }));
    expect(fromB.accounts).toEqual([{ account_id: a.id, remaining_percentage: 1 }]);
  });

  it('reads b as spent for a Fable session', () => {
    const a = account('a');
    const b = account('b');
    const { deps } = setup({ accounts: [a, b], usage: { a: A, b: B } });

    expect(continueCapacity(deps, session(a, { agent_model: 'fable' }))).toEqual({
      model: 'Fable',
      accounts: [{ account_id: b.id, remaining_percentage: 0 }],
    });
  });

  it('counts every window for an unknown model and when the limit names another one', () => {
    const a = account('a');
    const b = account('b');
    const { deps } = setup({ accounts: [a, b], usage: { a: A, b: B } });
    const spent = { model: null, accounts: [{ account_id: b.id, remaining_percentage: 0 }] };

    expect(continueCapacity(deps, session(a))).toEqual(spent);
    expect(continueCapacity(deps, session(a, { agent_model: 'opusplan' }))).toEqual(spent);
    expect(continueCapacity(deps, session(a, { agent_model: 'haiku' }), 'Fable')).toEqual(spent);
    expect(continueCapacity(deps, session(a), 'Haiku')).toEqual(spent);
    expect(continueCapacity(deps, session(a, { agent_model: 'haiku' }), 'Haiku').accounts).toEqual([
      { account_id: b.id, remaining_percentage: 74 },
    ]);
  });

  it('counts every window for an adapter that cannot place models', () => {
    const a = account('a');
    const b = account('b');
    const { deps } = setup({ accounts: [a, b], usage: { b: B }, scopes: false });
    expect(continueCapacity(deps, session(a, { agent_model: 'haiku' }))).toEqual({
      model: null,
      accounts: [{ account_id: b.id, remaining_percentage: 0 }],
    });
  });

  it('knows nothing of an account signed out, without current windows or whose read throws', () => {
    const source = account('source');
    const out = account('out', { logged_in: false });
    const stale = account('stale');
    const none = account('none');
    const broken = account('broken');
    const other = account('other', { agent_type: 'else' });
    const elsewhere = account('elsewhere', { profile_id: 'p2' });
    const { deps, adapter, subscription } = setup({
      accounts: [source, out, stale, none, broken, other, elsewhere],
      usage: { out: B, stale: 'stale', broken: B },
    });
    (adapter.liveRateLimits as ReturnType<typeof vi.fn>).mockImplementation((target: Account) => {
      if (target.label === 'broken') throw new Error('unreadable');
      return null;
    });

    const reply = continueCapacity(deps, session(source, { agent_model: 'haiku' }));
    expect(reply.accounts).toEqual([
      { account_id: out.id, remaining_percentage: null },
      { account_id: stale.id, remaining_percentage: null },
      { account_id: none.id, remaining_percentage: null },
      { account_id: broken.id, remaining_percentage: null },
    ]);
    // A signed-out account is not read at all.
    expect(subscription.mock.calls.map(([, target]) => target.label)).not.toContain('out');
  });

  it('counts fresh status line windows too, the higher use winning', () => {
    const source = account('source');
    const live = account('live');
    const { deps } = setup({
      accounts: [source, live],
      usage: { live: ['Current session: 10% used'] },
      live: { live: statusLine(NOW, { five_hour: 40 }) },
    });
    expect(continueCapacity(deps, session(source, { agent_model: 'haiku' })).accounts).toEqual([
      { account_id: live.id, remaining_percentage: 60 },
    ]);
  });

  it('counts a fresh status line alone for an adapter whose windows all hold every model', () => {
    const source = account('source');
    const live = account('live');
    const { deps } = setup({
      accounts: [source, live],
      live: { live: statusLine(NOW, { five_hour: 40 }) },
      scopes: false,
    });
    expect(continueCapacity(deps, session(source, { agent_model: 'haiku' })).accounts).toEqual([
      { account_id: live.id, remaining_percentage: 60 },
    ]);
  });

  it('knows nothing of an account whose /usage reading is not current, however fresh its status line (K19 review)', () => {
    // b's last /usage read showed its Fable week full, and it is now past its
    // lifetime. b's status line is fresh, and it carries no model window.
    const a = account('a');
    const b = account('b');
    const line = { b: statusLine(NOW, { five_hour: 26, seven_day: 40 }) };
    const stale = setup({ accounts: [a, b], usage: { b: 'stale' }, live: line });
    const none = setup({ accounts: [a, b], live: line });

    for (const { deps } of [stale, none])
      for (const model of ['fable', 'haiku', null])
        expect(continueCapacity(deps, session(a, { agent_model: model })).accounts).toEqual([
          { account_id: b.id, remaining_percentage: null },
        ]);
  });

  it('answers no accounts for a session without an account', () => {
    const a = account('a');
    const { deps } = setup({ accounts: [a] });
    expect(
      continueCapacity(deps, { ...session(a), kind: 'terminal', account_id: null } as Session),
    ).toEqual({ model: null, accounts: [] });
  });

  it('answers at most the bound the schema allows, in the list order, reading no more', () => {
    const from = account('from');
    const others = Array.from({ length: 70 }, (_, index) => account(`other${index}`));
    const { deps, subscription } = setup({ accounts: [from, ...others] });
    const reply = continueCapacity(deps, session(from));
    expect(reply.accounts.map((row) => row.account_id)).toEqual(
      others.slice(0, 64).map((row) => row.id),
    );
    expect(continueCapacitySchema.safeParse(reply).success).toBe(true);
    expect(subscription).toHaveBeenCalledTimes(64);
  });
});
