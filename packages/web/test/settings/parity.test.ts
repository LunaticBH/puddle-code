import { describe, expect, it } from 'vitest';
import type { ParityAccount, ParityConfigItem } from '@puddle/shared';
import {
  parityActionDescription,
  parityCapacity,
  parityConfigReview,
  parityItemActions,
  parityLogin,
  parityPanelBusy,
  parityTargetCapacity,
  supportsProfileParity,
} from '../../src/features/settings/sections/parity/parity';

import { forkPeer } from '../../../shared/test/helpers/version';
const digest = (digit: string) => digit.repeat(64);
const item = (fields: Partial<ParityConfigItem>): ParityConfigItem => ({
  name: 'CLAUDE.md',
  state: 'in_sync',
  account_sha256: digest('a'),
  shared_sha256: digest('a'),
  ...fields,
});

/**
 * The parity panel (SPEC §5, "Profile parity"; fork 54) reads the report and offers
 * only the owner actions the daemon accepts for an item.
 */
describe('profile parity support', () => {
  it('is offered from fork 54 only', () => {
    expect(supportsProfileParity(forkPeer(54))).toBe(true);
    expect(supportsProfileParity(forkPeer(60))).toBe(true);
    expect(supportsProfileParity(forkPeer(53))).toBe(false);
    expect(supportsProfileParity(undefined)).toBe(false);
  });
});

describe('parity item actions', () => {
  it('offers both actions for a local change of a copied file', () => {
    const changed = item({ state: 'local_change', account_sha256: digest('b') });
    for (const category of ['claude_md', 'agents', 'output_styles'] as const) {
      expect(parityItemActions(category, changed)).toEqual(['reset', 'adopt']);
    }
  });

  it('offers Use shared for a missing copy, even with no account file', () => {
    expect(parityItemActions('agents', item({ state: 'missing', account_sha256: null }))).toEqual([
      'reset',
    ]);
  });

  it('offers Make this the shared version for an account-only file, even with no shared file', () => {
    expect(
      parityItemActions('output_styles', item({ state: 'extra', shared_sha256: null })),
    ).toEqual(['adopt']);
  });

  it('offers nothing for skills, settings and other categories the daemon refuses', () => {
    const changed = item({ state: 'local_change', account_sha256: digest('b') });
    for (const category of ['skills', 'settings', 'memory'] as const) {
      expect(parityItemActions(category, changed)).toEqual([]);
    }
  });

  it('offers only Make this the shared version for an MCP server', () => {
    // Use shared would write .claude.json while a session may run on the account (404).
    const changed = item({ name: 'docs', state: 'local_change', account_sha256: digest('b') });
    expect(parityItemActions('mcp_servers', changed)).toEqual(['adopt']);
    const own = item({ name: 'own', state: 'extra', shared_sha256: null });
    expect(parityItemActions('mcp_servers', own)).toEqual(['adopt']);
    const missing = item({ name: 'docs', state: 'missing', account_sha256: null });
    expect(parityItemActions('mcp_servers', missing)).toEqual([]);
  });

  it('offers nothing in sync, in conflict or not checked', () => {
    for (const state of ['in_sync', 'conflict', 'not_checked'] as const) {
      expect(parityItemActions('claude_md', item({ state }))).toEqual([]);
    }
  });

  it('offers nothing without the digests to send back', () => {
    // A digest left out means the daemon did not read that side (a link or a large file).
    const { account_sha256: _account, ...noAccount } = item({ state: 'local_change' });
    const { shared_sha256: _shared, ...noShared } = item({ state: 'local_change' });
    expect(parityItemActions('claude_md', noAccount)).toEqual([]);
    expect(parityItemActions('claude_md', noShared)).toEqual([]);
    // Use shared needs a shared file, and Make this the shared version needs an account file.
    expect(
      parityItemActions('claude_md', item({ state: 'local_change', shared_sha256: null })),
    ).toEqual(['adopt']);
    expect(
      parityItemActions('claude_md', item({ state: 'local_change', account_sha256: null })),
    ).toEqual(['reset']);
  });
});

const account = (fields: Partial<ParityAccount>): ParityAccount => ({
  account_id: 1,
  label: 'work',
  logged_in: true,
  login_check: 'checked',
  retention_days: 3650,
  usage: {
    windows: null,
    captured_at: null,
    live_report: null,
    remaining_percentage: 62,
    source: 'usage',
  },
  config: {
    shared_config: true,
    error: null,
    categories: {
      claude_md: { checked: true, items: [item({})] },
      skills: { checked: true, items: [] },
      agents: { checked: true, items: [] },
      output_styles: { checked: true, items: [] },
      settings: { checked: true, items: [] },
      mcp_servers: { checked: false, items: [] },
      memory: { checked: false, items: [] },
    },
  },
  connectors: { state: 'not_checked', names: [], missing: [] },
  ...fields,
});

describe('parity login and capacity', () => {
  it('reads the live login check', () => {
    expect(parityLogin(account({}))).toEqual({ text: 'Logged in', tone: 'success' });
    expect(parityLogin(account({ logged_in: false }))).toEqual({
      text: 'Not logged in',
      tone: 'warning',
    });
    expect(parityLogin(account({ logged_in: null, login_check: 'not_installed' })).tone).toBe(
      'warning',
    );
    expect(
      parityLogin(account({ logged_in: null, login_check: 'retention_unconfirmed' })).text,
    ).toMatch(/retention/i);
    expect(parityLogin(account({ logged_in: null, login_check: 'unsupported' }))).toEqual({
      text: 'Login not checked',
      tone: 'muted',
    });
    expect(parityLogin(account({ logged_in: null, login_check: 'failed' })).tone).toBe('warning');
  });

  it('rounds down the remaining capacity and says when it is unknown', () => {
    expect(parityCapacity(account({}).usage)).toBe('62% left');
    expect(parityCapacity({ ...account({}).usage, remaining_percentage: 7.9 })).toBe('7% left');
    expect(parityCapacity({ ...account({}).usage, remaining_percentage: null })).toBe(
      'Capacity unknown',
    );
  });
});

describe('move dialog capacity', () => {
  it('names the target and its remaining capacity, or why it is not known', () => {
    expect(parityTargetCapacity('personal', account({}))).toEqual({
      text: 'personal has 62% left in its tightest usage window.',
      tone: 'muted',
    });
    expect(
      parityTargetCapacity(
        'personal',
        account({ usage: { ...account({}).usage, remaining_percentage: null } }),
      ),
    ).toEqual({ text: 'The remaining capacity of personal is unknown.', tone: 'muted' });
    expect(parityTargetCapacity('personal', account({ logged_in: false }))).toEqual({
      text: 'personal is not logged in to a subscription. Log it in under Settings → Accounts.',
      tone: 'warning',
    });
    expect(parityTargetCapacity('personal', undefined)).toBeNull();
  });
});

describe('parity config review', () => {
  it('lists items that need a look, counts the rest and names categories not compared', () => {
    const review = parityConfigReview(
      account({
        config: {
          ...account({}).config,
          categories: {
            ...account({}).config.categories,
            claude_md: { checked: true, items: [item({ state: 'local_change' })] },
            agents: { checked: true, items: [item({ name: 'agents/review.md' })] },
            skills: { checked: true, items: [item({ name: 'deploy', state: 'conflict' })] },
          },
        },
      }).config,
    );
    expect(review.inSync).toBe(1);
    expect(review.attention.map((entry) => [entry.category, entry.item.name])).toEqual([
      ['claude_md', 'CLAUDE.md'],
      ['skills', 'deploy'],
    ]);
    expect(review.unchecked).toEqual(['mcp_servers', 'memory']);
  });

  it('lists nothing as unchecked while shared config is off', () => {
    const off = parityConfigReview({ ...account({}).config, shared_config: false });
    expect(off.unchecked).toEqual([]);
  });
});

describe('parity action description', () => {
  it('warns that a changed account copy is lost when it is replaced', () => {
    const changed = item({ state: 'local_change', account_sha256: digest('b') });
    expect(parityActionDescription('reset', 'personal', changed)).toBe(
      'The copy in personal is replaced with the shared version, and what was changed there is lost.',
    );
  });

  it('says the shared version is only added when the account has no copy', () => {
    const missing = item({ state: 'missing', account_sha256: null });
    expect(parityActionDescription('reset', 'personal', missing)).toBe(
      'The shared version is added to personal.',
    );
  });

  it('warns that the shared file is replaced when there is one', () => {
    const changed = item({ state: 'local_change', account_sha256: digest('b') });
    expect(parityActionDescription('adopt', 'personal', changed)).toBe(
      'It replaces the shared file and is applied to every account of this profile that has not changed its own copy.',
    );
  });

  it('says the file is only added to the shared folder when there is none', () => {
    const extra = item({ state: 'extra', shared_sha256: null });
    expect(parityActionDescription('adopt', 'personal', extra)).toBe(
      'It is added to the shared folder and applied to every account of this profile.',
    );
  });

  it('says an MCP server reaches a busy account only once no session runs there', () => {
    const own = item({ name: 'own', state: 'extra', shared_sha256: null });
    expect(parityActionDescription('adopt', 'personal', own, 'mcp_servers')).toBe(
      'It is added to the shared MCP servers. Each account of this profile receives it once no session runs on that account.',
    );
    const changed = item({ name: 'docs', state: 'local_change', account_sha256: digest('b') });
    expect(parityActionDescription('adopt', 'personal', changed, 'mcp_servers')).toBe(
      'It replaces the shared server. Each account of this profile that has not changed its own copy receives it once no session runs on that account.',
    );
  });
});

describe('parity panel busy', () => {
  const idle = { reading: false, itemAction: false, applying: false, checkingConnectors: false };

  it('is idle when nothing is running', () => {
    expect(parityPanelBusy(idle)).toBe(false);
  });

  it('holds every action while a connectors check runs, so a read cannot drop its answer', () => {
    expect(parityPanelBusy({ ...idle, checkingConnectors: true })).toBe(true);
  });

  it('holds every action while a read, an item action or Apply runs', () => {
    expect(parityPanelBusy({ ...idle, reading: true })).toBe(true);
    expect(parityPanelBusy({ ...idle, itemAction: true })).toBe(true);
    expect(parityPanelBusy({ ...idle, applying: true })).toBe(true);
  });
});
