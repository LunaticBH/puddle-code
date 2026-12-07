import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentPromptSignal, RuntimeLaunch } from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { prepareClaudeInteractive } from '../../../src/agents/claude-code/control.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * Prompt hook signals reaching an owner (roadmap chat-mode C21 and C22). The
 * agent forwards a prompt signal for its own conversation, and reports the end
 * of every prompt at a turn boundary or a native switch. A fake `claude` on the
 * launch PATH only, never the real binary.
 */
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Claude with a prompt hook gate the fake version passes, as a checked R12 would set. */
const gatedClaude: AgentAdapter = {
  ...claudeCode,
  prepareLifecycleLaunch: (context) => prepareClaudeInteractive(context, [2, 1, 300]),
};

async function claudeAgent(version: string, adapter: AgentAdapter = claudeCode) {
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
  const prompts: Array<AgentPromptSignal | null> = [];
  const agent = new RuntimeAgent(home, launch, adapter, {
    writeInput() {},
    lifecycle() {},
    state() {},
    limit() {},
    prompt: (signal) => prompts.push(signal),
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
  const ref = randomUUID();
  expect(
    await send({ event: 'session_start', agent_session_ref: ref, cwd: home, source: 'startup' }),
  ).toBe(204);
  return { agent, send, settings, prompts, ref, home };
}

const bash = {
  event: 'prompt_open',
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  preview_tool: 'Bash',
  preview_command: 'ls',
  fingerprint: 'ls',
};

describe('runtime owner prompt signals', () => {
  it('installs no prompt hooks and keeps no prompt while no checked version is pinned (fact R12)', async () => {
    const { agent, send, settings, prompts, ref } = await claudeAgent('2.1.303');
    const hooks = settings().hooks ?? {};
    expect(hooks['Stop']).toBeDefined();
    expect(hooks['PermissionRequest']).toBeUndefined();
    expect(hooks['PermissionDenied']).toBeUndefined();
    expect(hooks['PostToolUseFailure']).toBeUndefined();
    // Without its hooks the owner cannot know prompts, so it says nothing about them.
    expect(agent.state().prompt_events).toBeUndefined();
    const before = agent.state().status;
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    expect(await send({ event: 'prompt_notice', agent_session_ref: ref })).toBe(204);
    expect(agent.state().status).toBe(before);
    expect(prompts).toEqual([]);
    // A malformed prompt signal is refused like any other.
    expect(await send({ event: 'prompt_open', agent_session_ref: ref, reason: 'x' })).toBe(400);
  });

  it('forwards prompt signals for its own conversation once the hooks are installed', async () => {
    const { agent, send, settings, prompts, ref } = await claudeAgent('2.1.303', gatedClaude);
    expect(settings().hooks?.['PermissionRequest']).toBeDefined();
    expect(agent.state().prompt_events).toBe(1);
    const before = agent.state().status;
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    expect(prompts).toEqual([expect.objectContaining({ event: 'prompt_open', fingerprint: 'ls' })]);
    // A prompt does not change the status: the notification hook does that.
    expect(agent.state().status).toBe(before);
    // A late hook from another conversation says nothing about this one.
    expect(await send({ ...bash, agent_session_ref: 'other-conversation' })).toBe(204);
    const elsewhere = { event: 'prompt_notice', agent_session_ref: 'other-conversation' };
    expect(await send(elsewhere)).toBe(204);
    expect(prompts).toHaveLength(1);
    expect(await send({ event: 'prompt_notice', agent_session_ref: ref })).toBe(204);
    expect(
      await send({
        event: 'prompt_close',
        agent_session_ref: ref,
        tool_name: 'Bash',
        input_sha256: 'a'.repeat(64),
        reason: 'done',
      }),
    ).toBe(204);
    expect(prompts.map((signal) => signal?.event)).toEqual([
      'prompt_open',
      'prompt_notice',
      'prompt_close',
    ]);
  });

  it('forwards a subagent open it cannot attribute, never its close', async () => {
    const { send, prompts, ref } = await claudeAgent('2.1.303', gatedClaude);
    const sub = {
      tool_name: 'Bash',
      input_sha256: 'd'.repeat(64),
      subagent: true,
    };
    // Which session id a subagent's request carries is unconfirmed (R32). The
    // nonce proves it comes from this runtime, and its dialog may be up here,
    // so its open still reaches the owner, which can only make prompts unanswerable.
    expect(
      await send({ ...sub, event: 'prompt_open', agent_session_ref: 'subagent-session' }),
    ).toBe(204);
    // A close it cannot attribute could end a prompt that is still up, so it is dropped.
    expect(
      await send({
        ...sub,
        event: 'prompt_close',
        agent_session_ref: 'subagent-session',
        reason: 'done',
      }),
    ).toBe(204);
    // An ordinary open from elsewhere is still dropped.
    expect(await send({ ...bash, agent_session_ref: 'subagent-session' })).toBe(204);
    expect(prompts).toEqual([expect.objectContaining({ event: 'prompt_open', subagent: true })]);
    // The turn boundary ends what it opened.
    const turn = { agent_session_ref: ref, turn_id: randomUUID() };
    expect(await send({ ...turn, event: 'turn_start', prompt_hash: 'a'.repeat(64) })).toBe(204);
    expect(prompts.at(-1)).toBeNull();
  });

  it('ends the prompt on UserPromptSubmit and Stop, never on PreToolUse or a notification', async () => {
    const { send, prompts, ref } = await claudeAgent('2.1.303', gatedClaude);
    const events = () => prompts.map((signal) => signal?.event ?? null);
    // Nothing was open, so a turn boundary reports nothing.
    const first = { agent_session_ref: ref, turn_id: randomUUID() };
    expect(await send({ ...first, event: 'turn_start', prompt_hash: 'a'.repeat(64) })).toBe(204);
    expect(prompts).toEqual([]);
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    // Status hooks carry no event name: PreToolUse and UserPromptSubmit both say
    // `working`, and Stop and the permission notification both say
    // `waiting_input`, so neither may end a prompt.
    expect(await send({ state: 'working' })).toBe(204);
    expect(await send({ state: 'waiting_input' })).toBe(204);
    expect(events()).toEqual(['prompt_open']);
    // Stop ends it.
    expect(await send({ ...first, event: 'turn_complete', reply: 'Done' })).toBe(204);
    expect(events()).toEqual(['prompt_open', null]);
    // UserPromptSubmit ends it.
    expect(await send({ event: 'prompt_notice', agent_session_ref: ref })).toBe(204);
    const failed = { agent_session_ref: ref, turn_id: randomUUID() };
    expect(await send({ ...failed, event: 'turn_start', prompt_hash: 'c'.repeat(64) })).toBe(204);
    expect(events()).toEqual(['prompt_open', null, 'prompt_notice', null]);
    // StopFailure ends it.
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    expect(await send({ ...failed, event: 'turn_failed', error: 'Cancelled' })).toBe(204);
    expect(events()).toEqual(['prompt_open', null, 'prompt_notice', null, 'prompt_open', null]);
    // A turn of another conversation leaves this one's prompt alone.
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    expect(
      await send({
        agent_session_ref: 'other-conversation',
        turn_id: randomUUID(),
        event: 'turn_complete',
        reply: 'Late',
      }),
    ).toBe(204);
    expect(events().at(-1)).toBe('prompt_open');
  });

  it('ends the prompt on a native switch and at the end of its conversation', async () => {
    const { send, prompts, ref, home } = await claudeAgent('2.1.303', gatedClaude);
    const events = () => prompts.map((signal) => signal?.event ?? null);
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    // The end of another conversation changes nothing here.
    expect(
      await send({
        event: 'session_end',
        agent_session_ref: 'previous',
        cwd: home,
        source: 'exit',
      }),
    ).toBe(204);
    expect(events()).toEqual(['prompt_open']);
    const next = randomUUID();
    expect(
      await send({ event: 'session_start', agent_session_ref: next, cwd: home, source: 'clear' }),
    ).toBe(204);
    expect(events()).toEqual(['prompt_open', null]);
    // A prompt from the conversation that was switched away from is no longer forwarded.
    expect(await send({ ...bash, agent_session_ref: ref })).toBe(204);
    expect(events()).toEqual(['prompt_open', null]);
    expect(await send({ ...bash, agent_session_ref: next })).toBe(204);
    expect(
      await send({ event: 'session_end', agent_session_ref: next, cwd: home, source: 'exit' }),
    ).toBe(204);
    expect(events()).toEqual(['prompt_open', null, 'prompt_open', null]);
  });
});
