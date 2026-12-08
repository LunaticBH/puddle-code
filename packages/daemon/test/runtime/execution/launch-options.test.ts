import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  runtimeAgentStateSchema,
  runtimeProviderLaunchSchema,
  type RuntimeLaunch,
} from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * The owner passes the provider launch's model and effort to the agent (chat
 * mode C28) and says so with `launch_options: 1`. A fake `claude` on the
 * launch PATH only, never the real binary.
 */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function prepare(
  adapter: AgentAdapter,
  provider: Partial<NonNullable<RuntimeLaunch['provider']>>,
) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-runtime-launch-options-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const config = join(home, 'account');
  mkdirSync(bin, { mode: 0o700 });
  mkdirSync(config, { mode: 0o700 });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '2.1.300\\n'\n`, { mode: 0o700 });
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
      ...provider,
    },
  };
  mkdirSync(runtimeDirectory(home, launch.identity.runtime_id), { recursive: true, mode: 0o700 });
  const agent = new RuntimeAgent(home, launch, adapter, {
    writeInput() {},
    lifecycle() {},
    state() {},
    collision() {
      throw new Error('Unexpected collision');
    },
  });
  cleanups.push(() => agent.close());
  const command = await agent.prepare();
  return { command, state: runtimeAgentStateSchema.parse(agent.state()) };
}

const pair = (args: string[], flag: string) => {
  const at = args.indexOf(flag);
  return at < 0 ? null : args[at + 1];
};

it('passes the stored model and effort on a resume and reports launch_options', async () => {
  const { command, state } = await prepare(claudeCode, {
    resume_ref: randomUUID(),
    model: 'sonnet',
    effort: 'high',
  });
  expect(pair(command.args, '--model')).toBe('sonnet');
  expect(pair(command.args, '--effort')).toBe('high');
  expect(state.launch_options).toBe(1);
});

it('passes nothing when the launch carries no choice', async () => {
  const { command, state } = await prepare(claudeCode, {});
  expect(command.args).not.toContain('--model');
  expect(command.args).not.toContain('--effort');
  expect(state.launch_options).toBe(1);
});

it('drops the choice for an adapter without a catalogue and does not claim the capability', async () => {
  const bare = Object.assign(Object.create(claudeCode) as AgentAdapter, {
    launchOptions: undefined,
    launchArgs: (opts: Parameters<AgentAdapter['launchArgs']>[0]) => {
      // An adapter without a catalogue never sees the fields.
      expect(opts.model).toBeUndefined();
      expect(opts.effort).toBeUndefined();
      return claudeCode.launchArgs(opts);
    },
  });
  const { command, state } = await prepare(bare, { model: 'sonnet', effort: 'high' });
  expect(command.args).not.toContain('--model');
  expect(state.launch_options).toBeUndefined();
});

it('refuses a model that could be read as an option, and an unknown effort', () => {
  const base = {
    id: 'claude-code',
    config_dir: '/account',
    mode: 'interactive',
    skip_permissions: false,
  };
  expect(runtimeProviderLaunchSchema.safeParse({ ...base, model: 'opus[1m]' }).success).toBe(true);
  for (const model of ['-p', 'son net', 'a\nb', '', '--model'])
    expect(runtimeProviderLaunchSchema.safeParse({ ...base, model }).success, model).toBe(false);
  expect(runtimeProviderLaunchSchema.safeParse({ ...base, effort: 'extreme' }).success).toBe(false);
});
