import { describe, expect, it } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { geminiCli } from '../../../src/agents/gemini-cli/index.js';
import { providerLaunchOpts } from '../../../src/runtime/execution/agent.js';

/**
 * The owner launches an interactive agent with the conversation id it claims
 * (K22): a new id in place of a chat that could not resume reaches the agent's
 * arguments, never the placement id it would refuse.
 */
function launch(provider: Record<string, unknown>): RuntimeLaunch {
  return {
    identity: { session_id: 'placement-id', canonical_worktree_path: '/wt' },
    provider: {
      id: 'gemini-cli',
      config_dir: '/cfg',
      mode: 'interactive',
      skip_permissions: false,
      ...provider,
    },
  } as unknown as RuntimeLaunch;
}

describe('providerLaunchOpts', () => {
  it('passes the initial ref as the native id', () => {
    const opts = providerLaunchOpts(launch({ initial_ref: 'new-id' }), geminiCli);
    expect(opts).toMatchObject({ sessionId: 'placement-id', nativeSessionId: 'new-id' });
    expect(geminiCli.launchArgs(opts)).toEqual(['--session-id', 'new-id']);
  });

  it('passes none without an initial ref, so the placement id is used', () => {
    const opts = providerLaunchOpts(launch({}), geminiCli);
    expect(opts).not.toHaveProperty('nativeSessionId');
    expect(geminiCli.launchArgs(opts)).toEqual(['--session-id', 'placement-id']);
  });

  it('leaves an agent that reads no native id as it was', () => {
    const opts = providerLaunchOpts(launch({ initial_ref: 'placement-id' }), claudeCode);
    expect(claudeCode.launchArgs(opts)).toEqual(
      claudeCode.launchArgs({ ...opts, nativeSessionId: undefined }),
    );
  });
});
