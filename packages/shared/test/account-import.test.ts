import { describe, expect, it } from 'vitest';
import { agentTypeSchema } from '../src/index.js';

const agent = {
  id: 'a',
  display_name: 'A',
  capabilities: { resume: true, skip_permissions: true },
};

describe('account import on the agent list (K22, fork 84)', () => {
  it('names an importing agent and its example folder, and keeps older replies readable', () => {
    expect(agentTypeSchema.parse(agent)).not.toHaveProperty('account_import');
    expect(
      agentTypeSchema.parse({ ...agent, account_import: { example: '~/.claude' } }).account_import,
    ).toEqual({ example: '~/.claude' });
    // An agent that imports without a usual folder to show.
    expect(agentTypeSchema.parse({ ...agent, account_import: {} }).account_import).toEqual({});
    for (const example of ['', 'x'.repeat(201), 'a\nb'])
      expect(
        agentTypeSchema.safeParse({ ...agent, account_import: { example } }).success,
        example,
      ).toBe(false);
  });
});

describe('the checked downgrade on the agent list (K25 review, fork 86)', () => {
  it('marks an agent whose switch the host may refuse, and keeps older replies readable', () => {
    expect(agentTypeSchema.parse(agent)).not.toHaveProperty('skip_downgrade_check');
    expect(
      agentTypeSchema.parse({ ...agent, skip_downgrade_check: true }).skip_downgrade_check,
    ).toBe(true);
    expect(agentTypeSchema.safeParse({ ...agent, skip_downgrade_check: false }).success).toBe(
      false,
    );
  });
});

describe('the one-account rule on the agent list (K23, fork 85)', () => {
  it('carries the adapter note, and keeps older replies readable', () => {
    expect(agentTypeSchema.parse(agent)).not.toHaveProperty('single_account');
    const note = 'One sign-in for this computer user.';
    expect(agentTypeSchema.parse({ ...agent, single_account: { note } }).single_account).toEqual({
      note,
    });
    for (const bad of [{}, { note: '' }, { note: 'x'.repeat(401) }, { note: 'a\nb' }])
      expect(agentTypeSchema.safeParse({ ...agent, single_account: bad }).success).toBe(false);
  });
});
