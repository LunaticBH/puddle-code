import { describe, expect, it } from 'vitest';
import { agentTypeSchema } from '../src/index.js';

const agent = {
  id: 'a',
  display_name: 'A',
  capabilities: { resume: true, skip_permissions: true },
};

describe('account import on the agent list (K22, 28.74)', () => {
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
