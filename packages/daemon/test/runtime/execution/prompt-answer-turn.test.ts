import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { RuntimeEvent, RuntimePrompt, RuntimeTurnResult } from '@puddle/shared';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import {
  clients,
  fixtureLine,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * An owner prompt answer during an exact ask, through the real owner's
 * `answer-prompt` path in `RuntimeHost` (peer agents X29). An approval types
 * its digit once, retires the prompt and leaves the ask running, so the
 * turn's own reply settles it. A deny ends the ask as human input.
 *
 * The agent terminal runs a small Node script that draws a recorded dialog and
 * then records every byte it receives without echoing it, so the ask's paste,
 * its Enter and the answer's digit are all kept in order and the screen keeps
 * showing the dialog. The main terminal is `/bin/sh` on POSIX and Node's REPL
 * on Windows (`fixtureLine`). On Windows the script runs inside the REPL and
 * detaches the REPL's own key handling first, so nothing else reads the input.
 */
const WIDTH = 70;
const COMMAND = 'npm run build-step';

function dialog(): string {
  const row = (text: string) => `│ ${text.padEnd(WIDTH - 4)} │`;
  return [
    '● Bash(npm run build-step)',
    `╭${'─'.repeat(WIDTH - 2)}╮`,
    row('Bash command'),
    row(''),
    row(`  ${COMMAND}`),
    row(''),
    row('Do you want to proceed?'),
    row('❯ 1. Yes'),
    row("  2. Yes, and don't ask again for npm commands here"),
    row('  3. No, and tell Claude what to do differently (esc)'),
    `╰${'─'.repeat(WIDTH - 2)}╯`,
    '',
  ].join('\n');
}

/** Draw the dialog, then record every byte of input, unechoed, in `received`. */
const SHOW = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const here = process.cwd();',
  "process.stdin.removeAllListeners('keypress');",
  "process.stdin.removeAllListeners('data');",
  'process.stdin.setRawMode(true);',
  "let seen = '';",
  "process.stdin.on('data', (chunk) => {",
  "  seen += chunk.toString('utf8');",
  "  fs.writeFileSync(path.join(here, 'received'), seen);",
  '});',
  'process.stdin.resume();',
  // After the REPL has printed its result line, so the dialog is the last thing drawn.
  'setTimeout(() => {',
  "  process.stdout.write('\\x1b[2J\\x1b[H' + fs.readFileSync(path.join(here, 'screen.txt'), 'utf8'));",
  '}, 200);',
  '',
].join('\n');

async function fixture() {
  const f = prepare('interactive');
  f.launch.main.env.PUDDLE_TEST_NATIVE_TURNS = '1';
  f.launch.main.env.PUDDLE_TEST_PROMPTS = '1';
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
  const received = join(f.home, 'received');
  const input = () => (existsSync(received) ? readFileSync(received, 'utf8') : '');
  // Draw the dialog first: typing into the agent terminal retires an open
  // prompt, so the prompt opens only after every write of this setup.
  writeFileSync(join(f.home, 'screen.txt'), dialog());
  writeFileSync(join(f.home, 'show.js'), SHOW);
  const generation = terminal(client.state).generation;
  await client.request({
    placement: placement(client),
    t: 'input',
    term: 'agent',
    generation,
    source: 'script',
    data: fixtureLine('"$PUDDLE_AGENT_HELPER_NODE" show.js\n', "require('./show.js')"),
  });
  await waitForSnapshot(client, generation, '3. No');
  // The exact ask: the owner pastes it and presses Enter 50 ms later, and the
  // script records both. The agent accepts it as its turn_start hook does.
  await client.request({
    placement: placement(client),
    t: 'start-turn',
    turn: 1,
    expected_ref: ref,
    prompt: 'Run the build',
  });
  const { data } = readRuntimeJson(join(f.home, 'native-input.json')) as { data: string };
  await vi.waitFor(() => expect(input()).toBe(`${data}\r`), { timeout: 10_000 });
  const text = data.slice(6, -6);
  const turn_id = /\[puddle-turn:([0-9a-f-]{36})\]$/.exec(text)![1]!;
  await signal({
    event: 'turn_start',
    agent_session_ref: ref,
    turn_id,
    prompt_hash: createHash('sha256').update(text).digest('hex'),
  });
  const result = async (): Promise<RuntimeTurnResult> => {
    const response = await client.request({ t: 'turn-result', turn: 1 });
    if (response.t !== 'turn') throw new Error('Expected turn result');
    return response.result;
  };
  expect(await result()).toMatchObject({ status: 'running' });
  const before = announced.length;
  await signal({
    event: 'prompt_open',
    agent_session_ref: ref,
    tool_name: 'Bash',
    input_sha256: 'a'.repeat(64),
    input_bytes: COMMAND.length,
    preview_tool: 'Bash',
    preview_command: COMMAND,
    fingerprint: COMMAND,
  });
  await vi.waitFor(() => expect(announced.length).toBeGreaterThan(before));
  const prompt = announced.at(-1)!;
  expect(prompt).toMatchObject({ kind: 'permission' });
  const answer = (choice: 'approve' | 'deny') =>
    client.request({
      t: 'answer-prompt',
      placement: placement(client),
      prompt_id: prompt.id,
      choice,
    });
  const inspect = async () => {
    await client.request({ t: 'inspect' });
    return client.state!;
  };
  return { client, signal, ref, turn_id, data, input, result, prompt, answer, inspect };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('an owner prompt answer during an exact ask', () => {
  it('approves inside the running turn, and the turn reply settles the ask', async () => {
    const f = await fixture();
    expect(await f.answer('approve')).toMatchObject({
      t: 'prompt-answer',
      prompt_id: f.prompt.id,
      outcome: 'sent',
    });
    await vi.waitFor(() => expect(f.input()).toBe(`${f.data}\r1`));
    // The prompt was retired: it can never be answered again.
    const held = (await f.inspect()).prompt;
    expect(held).toMatchObject({ kind: 'notice' });
    expect(held!.id).not.toBe(f.prompt.id);
    // The ask is still running after the answer.
    await settle();
    expect(await f.result()).toMatchObject({ status: 'running' });
    expect(f.input()).toBe(`${f.data}\r1`);
    await f.signal({
      event: 'turn_complete',
      agent_session_ref: f.ref,
      turn_id: f.turn_id,
      reply: 'built',
    });
    await vi.waitFor(async () =>
      expect(await f.result()).toMatchObject({ status: 'completed', reply: 'built' }),
    );
  });

  it('ends the ask as human input for a deny', async () => {
    const f = await fixture();
    expect(await f.answer('deny')).toMatchObject({ outcome: 'sent' });
    await vi.waitFor(() => expect(f.input()).toBe(`${f.data}\r3`));
    await vi.waitFor(async () =>
      expect(await f.result()).toMatchObject({
        status: 'interrupted',
        error: 'Human input interrupted the automated turn',
      }),
    );
    // A later reply of that native turn no longer settles the ended ask.
    await f.signal({
      event: 'turn_complete',
      agent_session_ref: f.ref,
      turn_id: f.turn_id,
      reply: 'late',
    });
    await settle();
    expect(await f.result()).toMatchObject({ status: 'interrupted' });
    expect(await f.result()).not.toHaveProperty('reply');
  });
});

/**
 * A message that holds only what the viewer's terminal sent on its own is not
 * the owner typing (peer agents X50). Real run 5 saw one message of exactly
 * `ESC [ O`, a focus-out report, end an ask as human input when the terminal
 * view was opened. The owner applies the test itself, so a daemon that still
 * says `human` is covered too.
 */
describe('a terminal report during an exact ask (X50)', () => {
  /** What the agent reads of a focus-out report: nothing under ConPTY (see below). */
  const FOCUS_SEEN = process.platform === 'win32' ? '' : '\x1b[O';
  const report = async (f: Awaited<ReturnType<typeof fixture>>, data: string) =>
    f.client.request({
      placement: placement(f.client),
      t: 'input',
      term: 'agent',
      generation: terminal(f.client.state).generation,
      source: 'human',
      data,
    });

  it('keeps the ask and the open prompt for a lone focus-out report that says human', async () => {
    const f = await fixture();
    await report(f, '\x1b[O');
    // The bytes reach the PTY unchanged. ConPTY takes a focus report as a
    // console focus event and passes no bytes of it to the application, so
    // on Windows the agent reads nothing more.
    await vi.waitFor(() => expect(f.input()).toBe(`${f.data}\r${FOCUS_SEEN}`));
    await settle();
    expect((await f.inspect()).prompt).toMatchObject({ id: f.prompt.id, kind: 'permission' });
    expect(await f.result()).toMatchObject({ status: 'running' });
    await f.signal({
      event: 'turn_complete',
      agent_session_ref: f.ref,
      turn_id: f.turn_id,
      reply: 'built',
    });
    await vi.waitFor(async () =>
      expect(await f.result()).toMatchObject({ status: 'completed', reply: 'built' }),
    );
  });

  it('still ends the ask and retires the prompt for a key', async () => {
    const f = await fixture();
    await report(f, '\x1b[Ox');
    await vi.waitFor(() => expect(f.input()).toBe(`${f.data}\r${FOCUS_SEEN}x`));
    await vi.waitFor(async () =>
      expect(await f.result()).toMatchObject({
        status: 'interrupted',
        error: 'Human input interrupted the automated turn',
      }),
    );
    expect((await f.inspect()).prompt?.id).not.toBe(f.prompt.id);
  });
});
