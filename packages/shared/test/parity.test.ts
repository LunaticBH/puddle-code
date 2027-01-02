import { describe, expect, it } from 'vitest';
import {
  connectorsCheckResponseSchema,
  profileParityQuerySchema,
  profileParitySchema,
  sharedConfigCategorySchema,
} from '../src/index.js';

/**
 * Profile parity (fork protocol 54): per account, the live login state, usage,
 * effective transcript retention, shared config states and claude.ai
 * connectors. Names, states and digests only, so every object is strict.
 */

const sha = 'b'.repeat(64);

function categories(checked: boolean) {
  return Object.fromEntries(
    sharedConfigCategorySchema.options.map((category) => [category, { checked, items: [] }]),
  );
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    account_id: 1,
    label: 'work',
    logged_in: true,
    login_check: 'checked',
    retention_days: 3650,
    usage: {
      windows: [{ key: 'session', label: 'session', used_percentage: 40, resets: '4am' }],
      captured_at: '2026-12-06T10:00:00.000Z',
      live_report: {
        captured_at: '2026-12-06T10:01:00.000Z',
        windows: [{ key: 'five_hour', used_percentage: 45, resets_at: '2026-12-06T14:00:00.000Z' }],
      },
      remaining_percentage: 55,
      source: 'both',
    },
    config: {
      shared_config: true,
      error: null,
      categories: {
        ...categories(false),
        claude_md: {
          checked: true,
          items: [{ name: 'CLAUDE.md', state: 'in_sync', account_sha256: sha, shared_sha256: sha }],
        },
      },
    },
    connectors: { state: 'not_checked', names: [], missing: [] },
    ...overrides,
  };
}

describe('profile parity schemas', () => {
  it('accepts a full report', () => {
    const report = { agent_type: 'claude-code', connectors_url: null, accounts: [account()] };
    expect(profileParitySchema.parse(report)).toEqual(report);
  });

  it('requires every shared config category, so later packages need no wire change', () => {
    const missing = account();
    const config = missing.config as { categories: Record<string, unknown> };
    delete config.categories['memory'];
    expect(() =>
      profileParitySchema.parse({ agent_type: 'x', connectors_url: null, accounts: [missing] }),
    ).toThrow();
  });

  it('refuses a field that could carry a value', () => {
    const leaky = account();
    (
      leaky.config as { categories: { claude_md: { items: object[] } } }
    ).categories.claude_md.items = [{ name: 'CLAUDE.md', state: 'in_sync', content: '# rules' }];
    expect(() =>
      profileParitySchema.parse({ agent_type: 'x', connectors_url: null, accounts: [leaky] }),
    ).toThrow();
    expect(() =>
      profileParitySchema.parse({
        agent_type: 'x',
        connectors_url: null,
        accounts: [account({ command: 'claude mcp list' })],
      }),
    ).toThrow();
  });

  it('reports an account whose checks could not run with nulls', () => {
    const unknown = account({
      logged_in: null,
      login_check: 'retention_unconfirmed',
      retention_days: null,
      usage: {
        windows: null,
        captured_at: null,
        live_report: null,
        remaining_percentage: null,
        source: null,
      },
      config: { shared_config: false, error: null, categories: categories(false) },
    });
    expect(
      profileParitySchema.parse({ agent_type: 'x', connectors_url: null, accounts: [unknown] })
        .accounts[0]!.login_check,
    ).toBe('retention_unconfirmed');
  });

  it('accepts a connectors check with names and what each account lacks', () => {
    const reply = {
      agent_type: 'claude-code',
      connectors_url: 'https://claude.ai/customize/connectors',
      accounts: [
        {
          account_id: 1,
          connectors: { state: 'checked', names: ['claude.ai Gmail'], missing: [] },
        },
        {
          account_id: 2,
          connectors: { state: 'not_listed', names: [], missing: ['claude.ai Gmail'] },
        },
      ],
    };
    expect(connectorsCheckResponseSchema.parse(reply)).toEqual(reply);
  });

  it('needs an agent in the query', () => {
    expect(profileParityQuerySchema.parse({ agent: 'claude-code' }).agent).toBe('claude-code');
    expect(() => profileParityQuerySchema.parse({})).toThrow();
  });
});
