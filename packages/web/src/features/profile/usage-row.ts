import type { Account, AccountUsage } from '@puddle/shared';

/**
 * The lines of one account row in the profile popover (roadmap responsiveness L2). The usage
 * reply comes at once from what the host last read (fork 66), and the subscription windows can
 * follow seconds later. A row reserves its lines from what it knows before the reply (the
 * account's login) and from what the reply says the agent reports, so values fill reserved
 * lines and nothing in the popover moves when they arrive.
 */

/** Window lines kept for a logged-in account. Claude Code reports up to three. */
export const USAGE_WINDOW_SLOTS = 3;

export type UsageWindowSlot =
  | { kind: 'bar'; key: string; label: string; percentage: number; hint?: string }
  | { kind: 'note'; text: string }
  | { kind: 'empty' };

export interface UsageRowLayout {
  /**
   * The token totals line: reserved when `slot`, filled when `text` is set. `title`, for a
   * hover, spells out the turns shared with another account when there are any (fork 82).
   */
  tokens: { slot: boolean; text: string | null; title: string | null };
  /** The context fill line. */
  context: { slot: boolean; percentage: number | null };
  /** One entry per window line, and the age of the windows for a hover. */
  windows: { slots: UsageWindowSlot[]; title: string | null };
}

/** Compact token count: 12345 → 12.3k, 4200000 → 4.2M. */
export function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

type UsageTotals = NonNullable<AccountUsage['agent_usage']>;

function totalsText(totals: UsageTotals): string {
  return `${compactCount(totals.input_tokens)} in · ${compactCount(totals.output_tokens)} out · ${compactCount(totals.cache_read_input_tokens)} cached · ${totals.message_count} msgs`;
}

/** "just now", "4m ago", "2h ago", "3d ago"; a time in the future reads as just now. */
export function relativeAge(iso: string | null, now: number): string {
  if (iso === null) return 'never';
  const secs = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function usageRowLayout(
  account: Pick<Account, 'logged_in'>,
  usage: AccountUsage | undefined,
  now: number,
): UsageRowLayout {
  // Before the reply, a row is laid out as for an agent that reports everything.
  const pending = usage === undefined;
  const history = pending || usage.agent_usage_at !== undefined || usage.agent_usage !== null;
  const windowsKnown = pending || usage.subscription_state !== undefined;
  const live = usage?.live_usage?.context_used_percentage ?? null;
  const agentUsage = usage?.agent_usage ?? null;

  const bars: UsageWindowSlot[] = (usage?.subscription?.windows ?? []).map((window) => ({
    kind: 'bar',
    key: window.key,
    label: window.label,
    percentage: window.used_percentage,
    ...(window.resets != null ? { hint: `resets ${window.resets}` } : {}),
  }));
  const reserved = account.logged_in && windowsKnown ? USAGE_WINDOW_SLOTS : 0;
  const slots = [...bars];
  const state = usage?.subscription_state;
  if (bars.length === 0 && reserved > 0) {
    if (pending || state === 'refreshing') slots.push({ kind: 'note', text: 'Reading usage' });
    else if (state === 'unavailable') slots.push({ kind: 'note', text: 'Usage unavailable' });
  }
  while (slots.length < reserved) slots.push({ kind: 'empty' });

  const captured = usage?.subscription?.captured_at ?? null;
  const title =
    bars.length > 0 && captured
      ? `Read ${relativeAge(captured, now)}${
          state === 'refreshing'
            ? ', reading again'
            : state === 'unavailable'
              ? ', not read again since'
              : ''
        }`
      : null;

  // Turns this account or another of the profile answered, where the host cannot tell which
  // (fork 82, K18). Counted apart from this account's own, never in them.
  const shared = usage?.agent_usage_shared?.message_count ? usage.agent_usage_shared : null;
  const own = agentUsage && totalsText(agentUsage);

  return {
    tokens: {
      slot: history,
      text: own && (shared ? `${own} · ${compactCount(shared.message_count)} shared` : own),
      title:
        own && shared
          ? `This account: ${own}\nShared with another account of this profile: ${totalsText(shared)}. Puddle cannot tell which account answered them.`
          : null,
    },
    context: {
      slot: history || windowsKnown || live !== null,
      percentage: live,
    },
    windows: { slots, title },
  };
}
