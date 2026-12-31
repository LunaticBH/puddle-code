import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { system32Path } from '@puddle/shared/node/platform';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import type { RuntimeLimitSource } from '../../../src/runtime/state/limit.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const WINDOWS = process.platform === 'win32';

/**
 * A Claude owner with a fake `claude` on the launch PATH only, never the real
 * binary. POSIX writes a `/bin/sh` script, as before. Windows cannot start
 * one, so it writes the fake as Node with a `.cmd` launcher (`form`: an npm
 * shim, which the launch unwraps into `node`, or a plain batch file, which
 * runs through cmd.exe), with Node's own folder after it on the launch PATH
 * and nothing but System32 on this process's PATH.
 */
async function claudeAgent(form: 'npm' | 'batch' = 'npm') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-runtime-limit-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const config = join(home, 'account');
  mkdirSync(bin, { mode: 0o700 });
  mkdirSync(config, { mode: 0o700 });
  let launchPath = bin;
  if (WINDOWS) {
    writeFakeExecutable(bin, 'claude', "process.stdout.write('2.1.300\\n');\n", { form });
    launchPath = [bin, dirname(process.execPath)].join(';');
    assertFakeExecutable('claude', launchPath, bin);
    vi.stubEnv('PATH', dirname(system32Path('cmd.exe')));
  } else {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '2.1.300\\n'\n`, { mode: 0o700 });
    vi.stubEnv('PATH', '/usr/bin:/bin');
  }
  await claudeCode.prepareConfigDir?.(config);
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
    main: { file: 'claude', args: [], cwd: home, env: { PATH: launchPath }, cols: 80, rows: 24 },
    provider: {
      id: 'claude-code',
      config_dir: config,
      mode: 'interactive',
      skip_permissions: false,
    },
  };
  mkdirSync(runtimeDirectory(home, launch.identity.runtime_id), { recursive: true, mode: 0o700 });
  const limits: Array<RuntimeLimitSource | null> = [];
  const agent = new RuntimeAgent(home, launch, claudeCode, {
    writeInput() {},
    lifecycle() {},
    state() {},
    limit: (source) => limits.push(source),
    collision() {
      throw new Error('Unexpected collision');
    },
  });
  cleanups.push(() => agent.close());
  const command = await agent.prepare();
  // Upstream (a2413fbd): synchronisation is full once the session start hook binds.
  expect(agent.state().native_sync).toBe('fallback');
  const send = async (body: Record<string, unknown>) => {
    const response = await fetch(command.env.PUDDLE_AGENT_SIGNAL_URL!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: command.env.PUDDLE_AGENT_SIGNAL_NONCE, ...body }),
    });
    await response.arrayBuffer();
    expect(response.status).toBe(204);
  };
  const ref = randomUUID();
  await send({ event: 'session_start', agent_session_ref: ref, cwd: home, source: 'startup' });
  expect(agent.state().native_sync).toBe('full');
  const turn = async (end: Record<string, unknown>, conversation = ref) => {
    const id = randomUUID();
    await send({
      agent_session_ref: conversation,
      turn_id: id,
      event: 'turn_start',
      prompt_hash: 'b'.repeat(64),
    });
    if (Object.keys(end).length > 0)
      await send({ agent_session_ref: conversation, turn_id: id, ...end });
  };
  return { home, agent, limits, send, ref, turn };
}

describe('runtime owner limit detection', () => {
  it('marks limit text in the PTY as a screen condition and fires again after a working signal', async () => {
    const { agent, limits, turn } = await claudeAgent();
    agent.output('\x1b[31mUsage limit reached · wrapping up\x1b[0m');
    expect(agent.limitSource()).toBe('screen');
    expect(limits).toEqual(['screen']);

    // The same text is still in the detector's tail and must not fire twice.
    agent.output('redraw of the same screen');
    expect(limits).toEqual(['screen']);

    // The next turn clears it, and the old text left in the tail stays spent.
    await turn({});
    expect(agent.limitSource()).toBeNull();
    agent.output('more output');
    expect(limits).toEqual(['screen', null]);

    // A second limit in the same owner fires again.
    agent.output("You've hit your weekly limit");
    expect(agent.limitSource()).toBe('screen');
    expect(limits).toEqual(['screen', null, 'screen']);
  });

  it('classifies a failed turn whose error matches limitFailure as a hook condition', async () => {
    const { agent, limits, turn } = await claudeAgent();
    await turn({ event: 'turn_failed', error: 'Cancelled' });
    expect(agent.limitSource()).toBeNull();
    await turn({ event: 'turn_failed', error: 'rate_limit' });
    expect(agent.limitSource()).toBe('hook');
    expect(agent.state().status).toBe('waiting_input');
    // A later screen match is weaker evidence and never replaces it.
    agent.output('Usage limit reached · limit resets 3:45pm');
    expect(agent.limitSource()).toBe('hook');
    expect(limits).toEqual(['hook']);

    await turn({});
    expect(agent.limitSource()).toBeNull();
    await turn({ event: 'turn_failed', error: 'overloaded' });
    expect(agent.limitSource()).toBeNull();
    await turn({ event: 'turn_failed', error: "You've hit your session limit" });
    expect(agent.limitSource()).toBe('hook');
    expect(limits).toEqual(['hook', null, 'hook']);
  });

  it('upgrades a screen condition when the hook confirms it', async () => {
    const { agent, limits, send, ref } = await claudeAgent();
    const id = randomUUID();
    await send({
      agent_session_ref: ref,
      turn_id: id,
      event: 'turn_start',
      prompt_hash: 'c'.repeat(64),
    });
    // Claude prints the limit while the turn is still wrapping up.
    agent.output('Usage limit reached · wrapping up');
    expect(agent.limitSource()).toBe('screen');
    await send({ agent_session_ref: ref, turn_id: id, event: 'turn_failed', error: 'rate_limit' });
    expect(agent.limitSource()).toBe('hook');
    expect(limits).toEqual(['screen', 'hook']);
  });

  it('keeps a limit through tool calls while the limited turn wraps up', async () => {
    const { agent, limits, send, ref } = await claudeAgent();
    const id = randomUUID();
    await send({
      agent_session_ref: ref,
      turn_id: id,
      event: 'turn_start',
      prompt_hash: 'd'.repeat(64),
    });
    agent.output('Usage limit reached · wrapping up');
    expect(agent.limitSource()).toBe('screen');
    // Each PreToolUse sends a working status mid-turn. It is not new work.
    await send({ state: 'working' });
    expect(agent.limitSource()).toBe('screen');
    expect(agent.state().status).toBe('running');
    // The TUI repaints the banner as new PTY bytes.
    agent.output('\x1b[2KUsage limit reached · wrapping up');
    expect(agent.limitSource()).toBe('screen');
    // A repeated start for the turn already running is not new work either.
    await send({
      agent_session_ref: ref,
      turn_id: id,
      event: 'turn_start',
      prompt_hash: 'd'.repeat(64),
    });
    expect(agent.limitSource()).toBe('screen');
    await send({ agent_session_ref: ref, turn_id: id, event: 'turn_failed', error: 'rate_limit' });
    expect(agent.limitSource()).toBe('hook');
    expect(limits).toEqual(['screen', 'hook']);
  });

  it('ignores a failed turn for another conversation and clears on a native switch', async () => {
    const { home, agent, limits, send, turn } = await claudeAgent();
    await turn({ event: 'turn_failed', error: 'rate_limit' }, 'previous-conversation');
    expect(agent.limitSource()).toBeNull();
    agent.output('Usage limit reached');
    expect(agent.limitSource()).toBe('screen');
    await send({
      event: 'session_start',
      agent_session_ref: randomUUID(),
      cwd: home,
      source: 'clear',
    });
    expect(agent.limitSource()).toBeNull();
    expect(limits).toEqual(['screen', null]);
  });

  // Windows only: a `claude` that resolves to a plain batch file is checked
  // through cmd.exe, and its version still gives full native sync and the
  // hook limit. POSIX has no batch files.
  it.runIf(WINDOWS)(
    'classifies a hook limit when claude is a batch file run through cmd.exe',
    async () => {
      const { agent, limits, turn } = await claudeAgent('batch');
      await turn({ event: 'turn_failed', error: 'rate_limit' });
      expect(agent.limitSource()).toBe('hook');
      expect(limits).toEqual(['hook']);
    },
  );

  it('keeps a limit after the agent exits on its own', async () => {
    const { agent } = await claudeAgent();
    agent.output('Usage limit reached');
    await agent.close('detach');
    expect(agent.limitSource()).toBe('screen');
  });
});
