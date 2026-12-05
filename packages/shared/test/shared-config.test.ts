import { describe, expect, it } from 'vitest';
import {
  sharedConfigApplyResponseSchema,
  sharedConfigCategorySchema,
  sharedConfigItemRequestSchema,
  sharedConfigItemStateSchema,
} from '../src/index.js';

/**
 * Shared profile config routes (protocol 28.39): apply, adopt and reset. The
 * replies carry names and states only, never file content.
 */
describe('shared config schemas', () => {
  it('lists every category and state from the first version', () => {
    expect(sharedConfigCategorySchema.options).toEqual([
      'claude_md',
      'skills',
      'agents',
      'output_styles',
      'settings',
      'mcp_servers',
      'memory',
    ]);
    expect(sharedConfigItemStateSchema.options).toEqual([
      'in_sync',
      'missing',
      'local_change',
      'extra',
      'conflict',
      'not_checked',
    ]);
  });

  it('accepts an item request and refuses unknown categories, bad ids and empty names', () => {
    const request = { account_id: 3, category: 'claude_md', name: 'CLAUDE.md' };
    expect(sharedConfigItemRequestSchema.parse(request)).toEqual(request);
    for (const bad of [
      { ...request, category: 'credentials' },
      { ...request, account_id: 0 },
      { ...request, account_id: '3' },
      { ...request, name: '' },
      { ...request, name: 'x'.repeat(256) },
      { account_id: 3, category: 'claude_md' },
    ]) {
      expect(sharedConfigItemRequestSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('parses a report and refuses an item that carries content', () => {
    const report = {
      accounts: [
        {
          account_id: 1,
          agent_type: 'claude-code',
          items: [{ category: 'claude_md', name: 'CLAUDE.md', state: 'in_sync', changed: true }],
          error: null,
        },
        { account_id: 2, agent_type: 'claude-code', items: [], error: 'not applied' },
      ],
    };
    expect(sharedConfigApplyResponseSchema.parse(report)).toEqual(report);
    const leaky = structuredClone(report);
    (leaky.accounts[0]!.items[0] as Record<string, unknown>).content = '# rules';
    expect(sharedConfigApplyResponseSchema.safeParse(leaky).success).toBe(false);
  });
});
