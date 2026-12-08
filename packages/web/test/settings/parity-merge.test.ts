import { describe, expect, it } from 'vitest';
import {
  sharedConfigCategorySchema,
  type ParityAccount,
  type ParityConfigCategory,
  type ProfileParity,
  type SharedConfigAccountReport,
  type SharedConfigCategory,
} from '@puddle/shared';
import { mergeParityConfig } from '../../src/features/settings/sections/parity/merge';

/**
 * After Apply or an item action the panel folds the reply into the cached
 * parity report (roadmap responsiveness L3): reading the report again would
 * start the agent's login check for every account. A reply it cannot place
 * answers null, and the caller reads the report again.
 */

const digest = (digit: string) => digit.repeat(64);

function categories(
  checked: readonly SharedConfigCategory[],
  items: Partial<Record<SharedConfigCategory, ParityConfigCategory['items']>> = {},
): Record<SharedConfigCategory, ParityConfigCategory> {
  return Object.fromEntries(
    sharedConfigCategorySchema.options.map((category) => [
      category,
      { checked: checked.includes(category), items: items[category] ?? [] },
    ]),
  ) as Record<SharedConfigCategory, ParityConfigCategory>;
}

function entry(id: number, config: ParityAccount['config']): ParityAccount {
  return {
    account_id: id,
    label: `a${id}`,
    logged_in: true,
    login_check: 'checked',
    retention_days: 3650,
    usage: {
      windows: null,
      captured_at: null,
      live_report: null,
      remaining_percentage: 70,
      source: 'usage',
    },
    config,
    connectors: { state: 'not_checked', names: [], missing: [] },
  };
}

const CHECKED = ['claude_md', 'agents'] as const;

function report(): ProfileParity {
  return {
    agent_type: 'claude-code',
    connectors_url: null,
    accounts: [
      entry(1, {
        shared_config: true,
        error: null,
        categories: categories(CHECKED, {
          claude_md: [
            {
              name: 'CLAUDE.md',
              state: 'local_change',
              account_sha256: digest('b'),
              shared_sha256: digest('a'),
            },
          ],
          agents: [{ name: 'old.md', state: 'extra', account_sha256: digest('c') }],
        }),
      }),
      entry(2, {
        shared_config: true,
        error: null,
        categories: categories(CHECKED, {
          claude_md: [{ name: 'CLAUDE.md', state: 'missing', account_sha256: null }],
        }),
      }),
    ],
  };
}

const applied = (
  id: number,
  items: SharedConfigAccountReport['items'],
  error: string | null = null,
  agent = 'claude-code',
): SharedConfigAccountReport => ({ account_id: id, agent_type: agent, items, error });

describe('mergeParityConfig', () => {
  it('replaces each account’s items after Apply and keeps login, usage and connectors', () => {
    const before = report();
    const merged = mergeParityConfig(before, [
      applied(1, [
        {
          category: 'claude_md',
          name: 'CLAUDE.md',
          state: 'in_sync',
          changed: true,
          account_sha256: digest('a'),
          shared_sha256: digest('a'),
        },
      ]),
      applied(2, [{ category: 'claude_md', name: 'CLAUDE.md', state: 'in_sync', changed: true }]),
    ]);

    expect(merged).not.toBeNull();
    const [first, second] = merged!.accounts;
    expect(first!.config.categories.claude_md.items).toEqual([
      {
        name: 'CLAUDE.md',
        state: 'in_sync',
        account_sha256: digest('a'),
        shared_sha256: digest('a'),
      },
    ]);
    // The whole account was compared again: the item no longer listed is gone.
    expect(first!.config.categories.agents).toEqual({ checked: true, items: [] });
    expect(second!.config.categories.claude_md.items).toEqual([
      { name: 'CLAUDE.md', state: 'in_sync' },
    ]);
    expect(first!.usage).toEqual(before.accounts[0]!.usage);
    expect(first!.login_check).toBe('checked');
    expect(first!.connectors).toEqual(before.accounts[0]!.connectors);
    // The cached report itself is not changed.
    expect(before.accounts[0]!.config.categories.claude_md.items[0]!.state).toBe('local_change');
  });

  it('marks a category checked when the reply lists it', () => {
    const merged = mergeParityConfig(report(), [
      applied(1, [{ category: 'skills', name: 'review', state: 'missing', changed: false }]),
    ]);
    expect(merged!.accounts[0]!.config.categories.skills).toEqual({
      checked: true,
      items: [{ name: 'review', state: 'missing' }],
    });
  });

  it('replaces one item after Use shared and leaves the account’s others', () => {
    const merged = mergeParityConfig(
      report(),
      [
        applied(1, [
          {
            category: 'claude_md',
            name: 'CLAUDE.md',
            state: 'in_sync',
            changed: true,
            account_sha256: digest('a'),
            shared_sha256: digest('a'),
          },
        ]),
      ],
      { only: 'items' },
    );
    const config = merged!.accounts[0]!.config;
    expect(config.categories.claude_md.items).toEqual([
      expect.objectContaining({ name: 'CLAUDE.md', state: 'in_sync' }),
    ]);
    expect(config.categories.agents.items).toEqual([
      { name: 'old.md', state: 'extra', account_sha256: digest('c') },
    ]);
  });

  it('ignores accounts of another agent in the reply', () => {
    const merged = mergeParityConfig(report(), [applied(9, [], null, 'codex')]);
    expect(merged).toEqual(report());
  });

  it('answers null when an account failed or is not in the report', () => {
    expect(mergeParityConfig(report(), [applied(1, [], 'no space left')])).toBeNull();
    expect(mergeParityConfig(report(), [applied(3, [])])).toBeNull();
  });
});
