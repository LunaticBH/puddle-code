import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * Prompt hook signals reaching an owner (roadmap chat-mode C21). The owner
 * holds no prompt state before C22, so it accepts the signal and changes
 * nothing. A fake `claude` on the launch PATH only, never the real binary.
 */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function claudeAgent(version: string) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-runtime-prompt-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const config = join(home, 'account');
  mkdirSync(bin, { mode: 0o700 });
  mkdirSync(config, { mode: 0o700 });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '${version}\\n'\n`, { mode: 0o700 });
  await claudeCode.prepareConfigDir?.(config);
  vi.stubEnv('PATH', '/usr/bin:/bin');
  const launch: RuntimeLaunch = {
    format: 1,
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      session_id: randomUUID(),
      canonical_worktree_path: home,
    },
    secret: 'a'.repeat(64),
    main: { file: 'claude', args: [], cwd: home, env: { PATH: bin }, cols: 80, rows: 24 },
    provider: {
      id: 'claude-code',
      config_dir: config,
      mode: 'interactive',
      skip_permissions: false,
    },
  };
  mkdirSync(runtimeDirectory(home, launch.identity.runtime_id), { recursive: true, mode: 0o700 });
  const agent = new RuntimeAgent(home, launch, claudeCode, {
    writeInput() {},
    lifecycle() {},
    state() {},
    limit() {},
    collision() {
      throw new Error('Unexpected collision');
    },
  });
  cleanups.push(() => agent.close());
  const command = await agent.prepare();
  const send = async (body: Record<string, unknown>) => {
    const response = await fetch(command.env.PUDDLE_AGENT_SIGNAL_URL!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: command.env.PUDDLE_AGENT_SIGNAL_NONCE, ...body }),
    });
    await response.arrayBuffer();
    return response.status;
  };
  const settings = () =>
    JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')) as {
      hooks?: Record<string, unknown>;
    };
  return { agent, send, settings };
}

describe('runtime owner prompt signals', () => {
  it('installs no prompt hooks while no checked version is pinned (fact R12)', async () => {
    const { settings } = await claudeAgent('2.1.303');
    const hooks = settings().hooks ?? {};
    expect(hooks['Stop']).toBeDefined();
    expect(hooks['PermissionRequest']).toBeUndefined();
    expect(hooks['PermissionDenied']).toBeUndefined();
    expect(hooks['PostToolUseFailure']).toBeUndefined();
  });

  it('accepts a prompt signal without changing status', async () => {
    const { agent, send } = await claudeAgent('2.1.303');
    const ref = randomUUID();
    expect(
      await send({ event: 'session_start', agent_session_ref: ref, cwd: '/x', source: 'startup' }),
    ).toBe(204);
    const before = agent.state().status;
    expect(
      await send({
        event: 'prompt_open',
        agent_session_ref: ref,
        tool_name: 'Bash',
        preview_tool: 'Bash',
        preview_command: 'ls',
        fingerprint: 'ls',
      }),
    ).toBe(204);
    expect(await send({ event: 'prompt_notice', agent_session_ref: ref })).toBe(204);
    expect(agent.state().status).toBe(before);
    // A malformed prompt signal is refused like any other.
    expect(await send({ event: 'prompt_open', agent_session_ref: ref, reason: 'x' })).toBe(400);
  });
});
