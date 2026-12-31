import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { pathListDelimiter, system32Path } from '@puddle/shared/node/platform';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';

/**
 * K15: on 2026-12-11 a session moved by hand, with nothing sent, showed
 * `running` while the resumed Claude Code sat idle at its prompt. Nothing but
 * the screen set its status: Claude's 2.1.x composer never matches the
 * adapter's idle pattern, and an idle resume fires no status hook. The
 * launch's own `SessionStart` hook, with no prompt given and the turn control
 * ready, says the agent waits for input.
 */

const windows = process.platform === 'win32';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function owner(options: { prompt?: string; resume?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-resume-status-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const config = join(home, 'account');
  mkdirSync(bin, { mode: 0o700 });
  mkdirSync(config, { mode: 0o700 });
  const launchPath = windows
    ? [bin, dirname(process.execPath), dirname(system32Path('cmd.exe'))].join(pathListDelimiter())
    : bin;
  // A fake that only answers --version, with the hook contract's version.
  if (windows) writeFakeExecutable(bin, claudeCode.binary, `process.stdout.write('2.1.303\\n');\n`);
  else
    writeFileSync(join(bin, claudeCode.binary), `#!/bin/sh\nprintf '2.1.303\\n'\n`, {
      mode: 0o700,
    });
  assertFakeExecutable(claudeCode.binary, launchPath, bin);
  await claudeCode.prepareConfigDir?.(config);
  vi.stubEnv('PATH', windows ? dirname(system32Path('cmd.exe')) : '/usr/bin:/bin');
  const ref = randomUUID();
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
    main: {
      file: claudeCode.binary,
      args: [],
      cwd: home,
      env: { PATH: launchPath },
      cols: 80,
      rows: 24,
    },
    provider: {
      id: claudeCode.id,
      config_dir: config,
      mode: 'interactive',
      skip_permissions: false,
      ...(options.resume === false ? {} : { resume_ref: ref }),
      ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
    },
  };
  mkdirSync(runtimeDirectory(home, launch.identity.runtime_id), { recursive: true, mode: 0o700 });
  const agent = new RuntimeAgent(home, launch, claudeCode, {
    writeInput() {},
    lifecycle() {},
    state() {},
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
  const start = (source: 'resume' | 'startup', agentRef = ref) =>
    send({ event: 'session_start', agent_session_ref: agentRef, cwd: home, source });
  return { agent, send, start, ref };
}

/** The resumed TUI drawing its screen: the 2.1.x composer, then the interruption question. */
function draw(agent: RuntimeAgent) {
  agent.output('\x1b[2J\x1b[H Interrupted · What should Claude do instead?\r\n');
  agent.output('────────────────\r\n❯ \r\n────────────────\r\n');
}

describe('the status of a launch that sent no prompt (K15)', () => {
  it('waits for input once the resumed agent starts, and keeps waiting through redraws', async () => {
    const { agent, start } = await owner({});
    draw(agent);
    // Before the hook only the screen speaks, and any output reads as running.
    expect(agent.state().status).toBe('running');
    await start('resume');
    expect(agent.state().native_sync).toBe('full');
    expect(agent.state().status).toBe('waiting_input');
    draw(agent);
    expect(agent.state().status).toBe('waiting_input');
  });

  it('runs again when the owner submits a prompt', async () => {
    const { agent, start, send, ref } = await owner({});
    await start('resume');
    expect(agent.state().status).toBe('waiting_input');
    await send({
      agent_session_ref: ref,
      turn_id: randomUUID(),
      event: 'turn_start',
      prompt_hash: 'b'.repeat(64),
    });
    expect(agent.state().status).toBe('running');
  });

  it('waits for input after a new conversation starts with no prompt too', async () => {
    const { agent, start } = await owner({ resume: false });
    draw(agent);
    await start('startup', randomUUID());
    expect(agent.state().status).toBe('waiting_input');
  });

  it('never waits on the start of a launch that carries a prompt', async () => {
    // The continue message: its turn starts after the hook, so the status follows the screen
    // until UserPromptSubmit arrives.
    const { agent, start } = await owner({ prompt: 'Continue.' });
    draw(agent);
    await start('resume');
    expect(agent.state().status).toBe('running');
  });

  it('never waits after a status hook already spoke', async () => {
    const { agent, start, send } = await owner({});
    await send({ state: 'working' });
    expect(agent.state().status).toBe('running');
    await start('resume');
    expect(agent.state().status).toBe('running');
  });

  it('never waits when the owner typed before the hook', async () => {
    const { agent, start } = await owner({});
    draw(agent);
    agent.control()?.input?.();
    await start('resume');
    expect(agent.state().status).toBe('running');
  });
});
