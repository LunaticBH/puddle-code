/**
 * Peer agents X9: the peer helper is a core runtime asset, so a Codex launch,
 * whose adapter pins no helper of its own, now gets the three helper variables.
 * Nothing else about the launch changes. The Codex lifecycle bridge is replaced
 * by a recorder that refuses, so no Codex binary runs: the owner then falls back
 * to the plain interactive launch, as it does when the bridge cannot start.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentAdapter, LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { mergeAgentEnv } from '../../src/agents/agent-process.js';
import { codex } from '../../src/agents/codex/index.js';
import { PEER_HELPER_ASSET, PEER_HELPER_TEXT } from '../../src/peers/helper/assets.js';
import { RuntimeAgent, providerLaunchOpts } from '../../src/runtime/execution/agent.js';
import { prepare } from '../helpers/runtime-fixture.js';

const HELPER_KEYS = [
  'PUDDLE_AGENT_HELPER_DIR',
  'PUDDLE_AGENT_HELPER_NODE',
  'PUDDLE_AGENT_TURN_STATE_DIR',
];

it('gives a Codex launch the three helper variables and changes nothing else', async () => {
  const { home, launch, directory } = prepare('interactive');
  launch.provider = { ...launch.provider!, id: 'codex' };
  const bridged: Record<string, string>[] = [];
  const adapter: AgentAdapter = {
    ...codex,
    prepareLifecycleLaunch: async (context: LifecycleLaunchContext) => {
      bridged.push({ ...(context.env ?? {}) });
      throw new Error('no Codex bridge in this test');
    },
  };
  const before = readFileSync(join(directory, 'launch.json'));
  const agent = new RuntimeAgent(home, launch, adapter, {
    writeInput: vi.fn(),
    lifecycle: vi.fn(),
    collision: vi.fn(),
    state: vi.fn(),
  });
  try {
    const command = await agent.prepare();
    const helpers = join(directory, 'helpers');
    expect(command.env['PUDDLE_AGENT_HELPER_DIR']).toBe(helpers);
    expect(command.env['PUDDLE_AGENT_HELPER_NODE']).toBeTruthy();
    expect(command.env['PUDDLE_AGENT_TURN_STATE_DIR']).toBe(join(directory, 'hook-state'));
    expect(readFileSync(join(helpers, PEER_HELPER_ASSET), 'utf8')).toBe(PEER_HELPER_TEXT);
    const assets = JSON.parse(readFileSync(join(directory, 'assets.json'), 'utf8')) as {
      files: Record<string, string>;
    };
    expect(Object.keys(assets.files)).toEqual([PEER_HELPER_ASSET]);
    // The bridge was offered the same helper variables.
    expect(bridged).toHaveLength(1);
    for (const key of HELPER_KEYS) expect(bridged[0]![key]).toBe(command.env[key]);

    // Otherwise the launch is what the adapter alone makes of it.
    const opts = providerLaunchOpts(launch, adapter);
    expect(command.file).toBe(codex.binary);
    expect(command.args).toEqual(codex.launchArgs(opts));
    expect(command.cwd).toBe(opts.worktreePath);
    const withoutHelpers = mergeAgentEnv([
      { ...launch.main.env },
      codex.env({ config_dir: launch.provider.config_dir }),
    ]);
    const expected = Object.keys(withoutHelpers)
      .concat(HELPER_KEYS, ['PUDDLE_AGENT_SIGNAL_URL', 'PUDDLE_AGENT_SIGNAL_NONCE'])
      .sort();
    expect(Object.keys(command.env).sort()).toEqual(expected);
    for (const [key, value] of Object.entries(withoutHelpers)) expect(command.env[key]).toBe(value);
    // The launch record on disk is the same bytes.
    expect(readFileSync(join(directory, 'launch.json')).equals(before)).toBe(true);
  } finally {
    await agent.close();
  }
});
