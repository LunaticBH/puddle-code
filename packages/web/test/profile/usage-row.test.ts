/**
 * The profile popover's account rows keep one height while their usage arrives (roadmap
 * responsiveness L2). The usage reply now comes at once, from what the host last read, and
 * the subscription windows can follow seconds later. So a row reserves its lines from what it
 * knows before the reply (the account's login) and from what the reply says the agent reports,
 * and values fill reserved lines without moving anything.
 */
import { describe, expect, it } from 'vitest';
import type { AccountUsage } from '@puddle/shared';
import { USAGE_WINDOW_SLOTS, usageRowLayout } from '../../src/features/profile/usage-row';

const NOW = Date.parse('2026-12-08T10:10:00.000Z');
const reply = (extra: Partial<AccountUsage> = {}): AccountUsage => ({
  account_id: 1,
  logged_in: true,
  session_count: 1,
  active_session_count: 0,
  last_activity_at: null,
  agent_usage: null,
  agent_usage_at: null,
  live_usage: null,
  subscription: null,
  subscription_state: 'refreshing',
  ...extra,
});
const windows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    key: `w${i}`,
    label: `window ${i}`,
    used_percentage: 10 * (i + 1),
    resets: i === 0 ? '4am' : null,
  }));
/** The lines a row takes, which is what must not change while values arrive. */
const lines = (layout: ReturnType<typeof usageRowLayout>) =>
  Number(layout.tokens.slot) + Number(layout.context.slot) + layout.windows.slots.length;

describe('usage row layout', () => {
  it('keeps a logged-in row the same height before the reply, at the reply and once the windows arrive', () => {
    const before = usageRowLayout({ logged_in: true }, undefined, NOW);
    const replied = usageRowLayout({ logged_in: true }, reply(), NOW);
    const arrived = usageRowLayout(
      { logged_in: true },
      reply({
        subscription_state: 'current',
        agent_usage: {
          input_tokens: 12_345,
          output_tokens: 600,
          cache_read_input_tokens: 4_200_000,
          cache_creation_input_tokens: 0,
          message_count: 7,
        },
        agent_usage_at: '2026-12-08T10:09:00.000Z',
        live_usage: {
          captured_at: '2026-12-08T10:09:00.000Z',
          context_used_percentage: 41,
          total_cost_usd: null,
          model: null,
        },
        subscription: { windows: windows(3), captured_at: '2026-12-08T10:09:30.000Z' },
      }),
      NOW,
    );
    expect(lines(before)).toBe(2 + USAGE_WINDOW_SLOTS);
    expect(lines(replied)).toBe(lines(before));
    expect(lines(arrived)).toBe(lines(before));
    expect(arrived.tokens.text).toBe('12.3k in · 600 out · 4.2M cached · 7 msgs');
    expect(arrived.context.percentage).toBe(41);
    expect(arrived.windows.slots.map((slot) => slot.kind)).toEqual(['bar', 'bar', 'bar']);
  });

  it('says the windows are being read, then that they are unavailable, in the first free line', () => {
    expect(usageRowLayout({ logged_in: true }, undefined, NOW).windows.slots[0]).toEqual({
      kind: 'note',
      text: 'Reading usage',
    });
    expect(usageRowLayout({ logged_in: true }, reply(), NOW).windows.slots[0]).toEqual({
      kind: 'note',
      text: 'Reading usage',
    });
    const failed = usageRowLayout(
      { logged_in: true },
      reply({ subscription_state: 'unavailable' }),
      NOW,
    );
    expect(failed.windows.slots.map((slot) => slot.kind)).toEqual(['note', 'empty', 'empty']);
    expect(failed.windows.slots[0]).toEqual({ kind: 'note', text: 'Usage unavailable' });
  });

  it('dates the windows it shows, and says when they are being read again', () => {
    const shown = usageRowLayout(
      { logged_in: true },
      reply({
        subscription_state: 'refreshing',
        subscription: { windows: windows(2), captured_at: '2026-12-08T10:06:00.000Z' },
      }),
      NOW,
    );
    expect(shown.windows.slots.map((slot) => slot.kind)).toEqual(['bar', 'bar', 'empty']);
    expect(shown.windows.title).toBe('Read 4m ago, reading again');
    const failed = usageRowLayout(
      { logged_in: true },
      reply({
        subscription_state: 'unavailable',
        subscription: { windows: windows(1), captured_at: '2026-12-08T09:10:00.000Z' },
      }),
      NOW,
    );
    // Unavailable covers a failed read and one the host could not start.
    expect(failed.windows.title).toBe('Read 1h ago, not read again since');
  });

  it('keeps every window the agent reports, beyond the reserved lines', () => {
    const many = usageRowLayout(
      { logged_in: true },
      reply({
        subscription_state: 'current',
        subscription: { windows: windows(4), captured_at: null },
      }),
      NOW,
    );
    expect(many.windows.slots.map((slot) => slot.kind)).toEqual(['bar', 'bar', 'bar', 'bar']);
    expect(many.windows.title).toBeNull();
  });

  it('reserves no window lines for a logged-out account, before or after the reply', () => {
    const before = usageRowLayout({ logged_in: false }, undefined, NOW);
    const after = usageRowLayout(
      { logged_in: false },
      reply({ logged_in: false, subscription_state: undefined }),
      NOW,
    );
    expect(before.windows.slots).toEqual([]);
    expect(after.windows.slots).toEqual([]);
    expect(lines(after)).toBe(lines(before));
  });

  it('gives back the reserved lines when the reply shows the agent reports none of them', () => {
    // An agent with no history, live signal or windows, or a host from before fork 66.
    const bare = usageRowLayout(
      { logged_in: true },
      reply({ agent_usage_at: undefined, subscription_state: undefined }),
      NOW,
    );
    expect(bare.tokens.slot).toBe(false);
    expect(bare.context.slot).toBe(false);
    expect(bare.windows.slots).toEqual([]);
  });

  it('shows the windows an older host sends, without reserving lines for them', () => {
    const old = usageRowLayout(
      { logged_in: true },
      reply({
        agent_usage_at: undefined,
        subscription_state: undefined,
        subscription: { windows: windows(2) },
      }),
      NOW,
    );
    expect(old.windows.slots.map((slot) => slot.kind)).toEqual(['bar', 'bar']);
    expect(old.windows.title).toBeNull();
  });
});

describe('usage shared between accounts (fork 82, K18)', () => {
  const totals = (input: number, output: number, cached: number, messages: number) => ({
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    message_count: messages,
  });

  it('counts the turns Puddle cannot place on the same line, and says what they are on hover', () => {
    const layout = usageRowLayout(
      { logged_in: true },
      reply({
        agent_usage: totals(12_345, 600, 4_200_000, 33),
        agent_usage_shared: totals(1_500, 20, 0, 5),
      }),
      NOW,
    );
    expect(layout.tokens.text).toBe('12.3k in · 600 out · 4.2M cached · 33 msgs · 5 shared');
    expect(layout.tokens.title).toBe(
      'This account: 12.3k in · 600 out · 4.2M cached · 33 msgs\n' +
        'Shared with another account of this profile: 1.5k in · 20 out · 0 cached · 5 msgs. ' +
        'Puddle cannot tell which account answered them.',
    );
    // Still one reserved line: the row keeps its height.
    expect(lines(layout)).toBe(lines(usageRowLayout({ logged_in: true }, undefined, NOW)));
  });

  it('reads as before when nothing is shared or the host is older', () => {
    for (const extra of [{ agent_usage_shared: totals(0, 0, 0, 0) }, {}]) {
      const layout = usageRowLayout(
        { logged_in: true },
        reply({ agent_usage: totals(10, 2, 0, 1), ...extra }),
        NOW,
      );
      expect(layout.tokens.text).toBe('10 in · 2 out · 0 cached · 1 msgs');
      expect(layout.tokens.title).toBeNull();
    }
  });
});
