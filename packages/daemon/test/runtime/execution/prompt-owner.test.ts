import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { RuntimeEvent, RuntimePrompt } from '@puddle/shared';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import {
  clients,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * The owner holds the one open permission prompt (roadmap chat-mode C22). The
 * fixture provider reports prompt events only when asked to, as Claude does
 * only when its prompt hooks were installed for the launch.
 */
async function fixture(prompts = true) {
  const f = prepare('interactive');
  f.launch.main.env.PUDDLE_TEST_NATIVE_TURNS = '1';
  if (prompts) f.launch.main.env.PUDDLE_TEST_PROMPTS = '1';
  atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
  const owner = launchOwner(f.home, f.launch.identity.runtime_id, 'provider-owner.mjs');
  await waitForOwner(owner, f.directory);
  const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
  clients.push(client);
  const announced: Array<RuntimePrompt | null> = [];
  client.on('event', (event: RuntimeEvent) => {
    if (event.t === 'prompt-state') announced.push(event.prompt);
  });
  const hook = readRuntimeJson(join(f.home, `${f.launch.identity.session_id}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const signal = async (event: object) => {
    const response = await fetch(hook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: hook.nonce, ...event }),
      signal: AbortSignal.timeout(5000),
    });
    await response.arrayBuffer();
    expect(response.status).toBe(204);
  };
  const ref = `native-${randomUUID()}`;
  await signal({ event: 'session_start', agent_session_ref: ref, cwd: f.home, source: 'startup' });
  // Commit the conversation's segment, as the controller does, so placement-addressed
  // requests reach the owner.
  await client.request({ t: 'inspect' });
  if (!client.state!.binding) {
    const replay = await client.request({ t: 'events', after: 0 });
    if (replay.t !== 'events') throw new Error('Expected retained events');
    await client.request({
      t: 'bind-placement',
      binding: {
        segment_id: client.state!.history.current.id,
        session_id: f.launch.identity.session_id,
        through: replay.page.through,
      },
    });
  }
  const open = (fields: object = {}) =>
    signal({
      event: 'prompt_open',
      agent_session_ref: ref,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 30,
      preview_tool: 'Bash',
      preview_command: 'npm run deploy-secret-step',
      fingerprint: 'npm run deploy-secret-step',
      ...fields,
    });
  const inspect = async () => {
    await client.request({ t: 'inspect' });
    return client.state!;
  };
  return { ...f, owner, client, announced, signal, ref, open, inspect };
}

describe('runtime owner prompt state', () => {
  it('reports the open prompt in owner state and announces every change', async () => {
    const f = await fixture();
    let state = await f.inspect();
    expect(state.agent?.prompt_events).toBe(1);
    expect(state.prompt).toBeNull();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    state = await f.inspect();
    expect(state.prompt).toEqual(f.announced[0]);
    expect(state.prompt).toMatchObject({
      kind: 'permission',
      tool_name: 'Bash',
      segment_id: state.history.current.id,
      fingerprint: 'npm run deploy-secret-step',
      preview: { tool: 'Bash', command: 'npm run deploy-secret-step' },
    });
    const close = (digit: string) =>
      f.signal({
        event: 'prompt_close',
        agent_session_ref: f.ref,
        tool_name: 'Bash',
        input_sha256: digit.repeat(64),
        reason: 'denied',
      });
    // A close for another call leaves it, the matching close clears it.
    await close('b');
    expect((await f.inspect()).prompt).toEqual(f.announced[0]);
    await close('a');
    await vi.waitFor(() => expect(f.announced).toHaveLength(2));
    expect(f.announced[1]).toBeNull();
    expect((await f.inspect()).prompt).toBeNull();
    // A second open while one is held is a notice under a new id that keeps its call.
    await f.open();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(4));
    expect(f.announced[3]!.id).not.toBe(f.announced[2]!.id);
    expect(f.announced[3]).toMatchObject({ kind: 'notice', tool_name: 'Bash', preview: {} });
    expect(f.announced[3]).not.toHaveProperty('fingerprint');
    // Two calls with one input share a digest, so no close ends it: only a turn boundary.
    await close('a');
    expect((await f.inspect()).prompt).toEqual(f.announced[3]);
  });

  it('holds the prompt in memory only, never in the journal or the state file', async () => {
    const f = await fixture();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    // A theme report rewrites the owner's state file while the prompt is open.
    await f.client.request({
      t: 'theme',
      placement: placement(f.client),
      colours: { fg: '#ffffff', bg: '#000000' },
    });
    const file = readFileSync(join(f.directory, 'state.json'), 'utf8');
    expect(file).not.toContain('deploy-secret-step');
    expect(JSON.parse(file)).not.toHaveProperty('prompt');
    expect(JSON.parse(file).agent.prompt_events).toBe(1);
    const page = await f.client.request({ t: 'events', after: 0 });
    if (page.t !== 'events') throw new Error('Expected retained events');
    expect(JSON.stringify(page.page.events)).not.toContain('deploy-secret-step');
  });

  it('clears at a turn boundary and keeps the prompt through PreToolUse', async () => {
    const f = await fixture();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    await f.signal({ state: 'working' });
    await f.signal({ state: 'waiting_input' });
    expect((await f.inspect()).prompt).toEqual(f.announced[0]);
    const turn = { agent_session_ref: f.ref, turn_id: randomUUID() };
    await f.signal({ ...turn, event: 'turn_start', prompt_hash: 'c'.repeat(64) });
    await vi.waitFor(() => expect(f.announced).toEqual([expect.anything(), null]));
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(3));
    await f.signal({ ...turn, event: 'turn_complete', reply: 'Done' });
    await vi.waitFor(() => expect(f.announced).toHaveLength(4));
    expect(f.announced[3]).toBeNull();
  });

  it('opens a notice when none is open and clears on a native switch', async () => {
    const f = await fixture();
    await f.signal({ event: 'prompt_notice', agent_session_ref: f.ref });
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    expect(f.announced[0]).toMatchObject({ kind: 'notice', preview: {} });
    await f.signal({
      event: 'session_start',
      agent_session_ref: `native-${randomUUID()}`,
      cwd: f.home,
      source: 'clear',
    });
    await vi.waitFor(() => expect(f.announced).toEqual([expect.anything(), null]));
    expect((await f.inspect()).prompt).toBeNull();
  });

  it('clears when the agent terminal is killed', async () => {
    const f = await fixture();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    await f.client.request({
      placement: placement(f.client),
      t: 'kill-terminal',
      term: 'agent',
      generation: terminal(f.client.state).generation,
    });
    await vi.waitFor(() => expect(f.announced).toEqual([expect.anything(), null]));
  });

  it('clears when the agent exits on its own', async () => {
    const f = await fixture();
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    const exited = once(f.owner.child, 'exit');
    await f.client.request({
      placement: placement(f.client),
      t: 'input',
      term: 'agent',
      generation: terminal(f.client.state).generation,
      source: 'human',
      data: 'exit\n',
    });
    // The typed input first retires the prompt to a notice, then the exit ends it.
    await vi.waitFor(() =>
      expect(f.announced).toEqual([
        expect.objectContaining({ kind: 'permission' }),
        expect.objectContaining({ kind: 'notice' }),
        null,
      ]),
    );
    await exited;
  });

  it('says nothing about prompts when its provider installed no prompt hooks', async () => {
    const f = await fixture(false);
    expect((await f.inspect()).agent?.prompt_events).toBeUndefined();
    await f.open();
    await f.signal({ event: 'prompt_notice', agent_session_ref: f.ref });
    // Absent, never null: null would claim no dialog is open.
    expect(await f.inspect()).not.toHaveProperty('prompt');
    expect(f.announced).toEqual([]);
  });

  it('keeps the prompt through a turn signal the turn control does not accept', async () => {
    const f = await fixture();
    const turn = { agent_session_ref: f.ref, turn_id: randomUUID() };
    await f.signal({ ...turn, event: 'turn_start', prompt_hash: 'c'.repeat(64) });
    await f.open();
    await vi.waitFor(() => expect(f.announced).toHaveLength(1));
    // A late end of an unknown or earlier turn says nothing about this dialog.
    await f.signal({
      agent_session_ref: f.ref,
      turn_id: randomUUID(),
      event: 'turn_complete',
      reply: 'Old',
    });
    // A repeated start of the running turn is not a new turn either.
    await f.signal({ ...turn, event: 'turn_start', prompt_hash: 'c'.repeat(64) });
    expect((await f.inspect()).prompt).toEqual(f.announced[0]);
    expect(f.announced).toHaveLength(1);
    await f.signal({ ...turn, event: 'turn_complete', reply: 'Done' });
    await vi.waitFor(() => expect(f.announced).toEqual([expect.anything(), null]));
  });
});
