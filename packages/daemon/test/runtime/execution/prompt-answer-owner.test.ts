import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { RuntimeEvent, RuntimePrompt, RuntimeResponse } from '@puddle/shared';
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
 * Answering a permission prompt from the chat (roadmap chat-mode C24). The
 * owner checks the prompt id and its own reading of the agent's screen in its
 * serial queue, and types the dialog's digit only when the dialog on screen is
 * the prompt the user saw. The fixture agent is a shell that prints a recorded
 * dialog screen and then records the next byte it receives. The dialog screens
 * are synthetic guesses until fact R9 runs on a real Claude Code session.
 */
const WIDTH = 70;
function dialog(title: string, body: string[]): string {
  const row = (text: string) => `│ ${text.padEnd(WIDTH - 4)} │`;
  // A transcript line above the dialog: a top edge in the first captured row
  // proves nothing, since it may be a soft-wrapped command continuation.
  return [
    '● Bash(npm run build)',
    `╭${'─'.repeat(WIDTH - 2)}╮`,
    row(title),
    row(''),
    ...body.map((line) => row(`  ${line}`)),
    row(''),
    row('Do you want to proceed?'),
    row('❯ 1. Yes'),
    row("  2. Yes, and don't ask again for npm commands here"),
    row('  3. No, and tell Claude what to do differently (esc)'),
    `╰${'─'.repeat(WIDTH - 2)}╯`,
    '',
  ].join('\n');
}

/** Claude's idle composer, which proves that no dialog is up. */
const IDLE = [
  `╭${'─'.repeat(WIDTH - 2)}╮`,
  `│ > ${' '.repeat(WIDTH - 6)} │`,
  `╰${'─'.repeat(WIDTH - 2)}╯`,
  '  ? for shortcuts',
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
  const open = async (command: string, tool = 'Bash') => {
    const before = announced.length;
    await signal({
      event: 'prompt_open',
      agent_session_ref: ref,
      tool_name: tool,
      input_sha256: 'a'.repeat(64),
      input_bytes: command.length,
      preview_tool: tool,
      preview_command: command,
      fingerprint: command,
    });
    await vi.waitFor(() => expect(announced.length).toBeGreaterThan(before));
    return announced.at(-1)!;
  };
  const typed = join(f.home, 'typed');
  const type = (data: string) =>
    client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: terminal(client.state).generation,
      source: 'script',
      data,
    });
  /**
   * Clear the screen, print `screen`, then record one raw byte, as a dialog would
   * read it. It types into the agent terminal, which retires an open prompt, so
   * tests draw the dialog before they open the prompt. Claude draws its dialog
   * as output, which retires nothing.
   */
  const show = async (screen: string, ready = '3. No', before = '') => {
    writeFileSync(join(f.home, 'screen.txt'), screen);
    await type(
      `printf '\\033[2J\\033[H'; cat screen.txt; ${before}stty raw -echo; ` +
        `dd bs=1 count=1 of=typed 2>/dev/null; stty sane\r`,
    );
    // The dialog is on screen once the owner's own reading of it shows the options.
    // A snapshot can fail while `before` floods the terminal, and on a loaded
    // machine for longer than vitest's default second, so this waits longer.
    await vi.waitFor(
      async () => {
        const shown = await client.request({
          t: 'snapshot',
          term: 'agent',
          generation: terminal(client.state).generation,
        });
        expect(shown.t === 'snapshot' && shown.data.includes(ready)).toBe(true);
      },
      { timeout: 15_000, interval: 50 },
    );
  };
  const answer = async (
    prompt_id: string,
    choice: 'approve' | 'deny' = 'approve',
  ): Promise<RuntimeResponse> =>
    client.request({ t: 'answer-prompt', placement: placement(client), prompt_id, choice });
  const inspect = async () => {
    await client.request({ t: 'inspect' });
    return client.state!;
  };
  return { ...f, client, announced, signal, ref, open, show, answer, inspect, typed };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
/** What the dialog received. `dd` creates its file before it reads, so absent and empty are the same. */
const typedBytes = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

describe('runtime owner prompt answers', () => {
  it('advertises answers beside prompt events', async () => {
    const f = await fixture();
    const agent = (await f.inspect()).agent!;
    expect(agent.prompt_events).toBe(1);
    expect(agent.prompt_answers).toBe(1);
  });

  it('types the Yes digit once and holds a notice until the call closes', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    expect(await f.answer(prompt!.id)).toMatchObject({
      t: 'prompt-answer',
      prompt_id: prompt!.id,
      outcome: 'sent',
    });
    await vi.waitFor(() => expect(typedBytes(f.typed)).toBe('1'));
    // Whether the digit alone closes the dialog is unconfirmed (R9), so a
    // notice keeps Send blocked. An answered prompt can never be answered again.
    await vi.waitFor(() => expect(f.announced.at(-1)).toMatchObject({ kind: 'notice' }));
    const held = f.announced.at(-1)!;
    expect(held.id).not.toBe(prompt!.id);
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_changed' });
    expect(await f.answer(held.id)).toMatchObject({ outcome: 'prompt_unchecked' });
    // Claude's close for the same call ends it.
    await f.signal({
      event: 'prompt_close',
      agent_session_ref: f.ref,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      reason: 'done',
    });
    await vi.waitFor(() => expect(f.announced.at(-1)).toBeNull());
  });

  it('types the No digit to deny', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    expect(await f.answer(prompt!.id, 'deny')).toMatchObject({ outcome: 'sent' });
    await vi.waitFor(() => expect(typedBytes(f.typed)).toBe('3'));
  });

  it('writes nothing for a stale id', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    expect(await f.answer(randomUUID())).toMatchObject({ outcome: 'prompt_changed' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
    expect((await f.inspect()).prompt?.id).toBe(prompt!.id);
  });

  it('writes nothing for a dialog naming another tool, and holds a notice instead', async () => {
    const f = await fixture();
    await f.show(dialog('Edit file', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_changed' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
    // A dialog is still waiting, but not provably this prompt.
    const held = (await f.inspect()).prompt;
    expect(held).toMatchObject({ kind: 'notice', preview: {} });
    expect(held!.id).not.toBe(prompt!.id);
    // A notice is answered in the terminal only.
    expect(await f.answer(held!.id)).toMatchObject({ outcome: 'prompt_unchecked' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('writes nothing when the second open signal of two Bash prompts was dropped', async () => {
    const f = await fixture();
    // The first prompt is open. The second dialog's open signal never arrived,
    // so the owner still holds the first while the second is on screen.
    await f.show(dialog('Bash command', ['rm -rf build']));
    const first = await f.open('npm run deploy-secret-step');
    expect(await f.answer(first!.id)).toMatchObject({ outcome: 'prompt_changed' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  // When the prompt then ends depends on how long it has been open, which the
  // unit tests of RuntimePromptState.stale pin with explicit times.
  it('writes nothing when the idle composer shows instead of a dialog', async () => {
    const f = await fixture();
    await f.show(IDLE, 'for shortcuts');
    const prompt = await f.open('npm run deploy-secret-step');
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_not_on_screen' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('keeps the prompt when the screen shows neither a dialog nor the composer', async () => {
    const f = await fixture();
    const prompt = await f.open('npm run deploy-secret-step');
    // Only the shell's own line is on screen: nothing proves the dialog is gone.
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_unchecked' });
    await settle();
    expect((await f.inspect()).prompt?.id).toBe(prompt!.id);
    expect(typedBytes(f.typed)).toBe('');
  });

  it('checks nothing for a prompt without a fingerprint', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('');
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_unchecked' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('refuses a chat answer after the agent terminal received human input', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    // The user answers in the terminal first. The fixture's dialog stays drawn,
    // as Claude's may until it has read the key and redrawn.
    await f.client.request({
      placement: placement(f.client),
      t: 'input',
      term: 'agent',
      generation: terminal(f.client.state).generation,
      source: 'human',
      data: '1',
    });
    await vi.waitFor(() => expect(typedBytes(f.typed)).toBe('1'));
    const outcome = await f.answer(prompt!.id);
    expect(outcome).toMatchObject({ t: 'prompt-answer', outcome: 'prompt_changed' });
    await settle();
    expect(typedBytes(f.typed)).toBe('1');
    // The prompt was retired as a notice that keeps its call, so its close ends it.
    const held = (await f.inspect()).prompt;
    expect(held).toMatchObject({ kind: 'notice', tool_name: 'Bash', preview: {} });
    expect(held!.id).not.toBe(prompt!.id);
  });

  it('refuses a chat answer after any other input reached the agent terminal', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    // A composer send or an automated ask writes as a script, and reaches the dialog too.
    await f.client.request({
      placement: placement(f.client),
      t: 'input',
      term: 'agent',
      generation: terminal(f.client.state).generation,
      source: 'script',
      data: 'x',
    });
    await vi.waitFor(() => expect(typedBytes(f.typed)).toBe('x'));
    expect(await f.answer(prompt!.id)).toMatchObject({ outcome: 'prompt_changed' });
    await settle();
    expect(typedBytes(f.typed)).toBe('x');
  });

  it('refuses when the screen changes between its reading and the digit', async () => {
    const f = await fixture();
    // A background writer redraws one cell above the dialog while the dialog
    // waits, so output keeps arriving while the owner reads the screen. The
    // dialog itself stays drawn and would match. A short busy wait between
    // redraws keeps the emulator's queue within its bounds on a loaded machine.
    // It writes until this case is over (a `stop` file), within a bound: a
    // fixed count could run out before a slow machine reached the answer, and
    // the owner would then rightly type into a quiet, matching dialog.
    writeFileSync(
      join(f.home, 'busy.sh'),
      "i=0; while [ $i -lt 400000 ] && [ ! -e stop ]; do printf '\\0337\\033[1;1H%d\\0338' $((i % 10)); " +
        'j=0; while [ $j -lt 100 ]; do j=$((j + 1)); done; i=$((i + 1)); done\n',
    );
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']), '3. No', 'sh busy.sh & ');
    const prompt = await f.open('npm run deploy-secret-step');
    // On a loaded machine the stream can also exhaust the screen's capture
    // allowance, and the owner then fails the request without typing anything,
    // which the daemon reports as uncertain. Either way no digit is sent.
    const outcome = await f.answer(prompt!.id).catch((error: unknown) => error);
    writeFileSync(join(f.home, 'stop'), '');
    if (outcome instanceof Error)
      expect(outcome).toMatchObject({ code: 'failed', request: 'answer-prompt' });
    else expect(outcome).toMatchObject({ outcome: 'prompt_unchecked' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
    // Nothing was decided: the prompt stays open, answerable once the screen is quiet.
    expect((await f.inspect()).prompt?.id).toBe(prompt!.id);
  });

  it('writes nothing after a close of one of several overlapping opens', async () => {
    const f = await fixture();
    const url = 'https://example.invalid/u';
    // Several WebFetch calls with the same URL: only a hidden field differs.
    await f.show(dialog('Fetch', [url]));
    const fetch = async (digit: string) => {
      const before = f.announced.length;
      await f.signal({
        event: 'prompt_open',
        agent_session_ref: f.ref,
        tool_name: 'WebFetch',
        input_sha256: digit.repeat(64),
        input_bytes: 40,
        preview_tool: 'WebFetch',
        preview_target: url,
        fingerprint: url,
      });
      await vi.waitFor(() => expect(f.announced.length).toBeGreaterThan(before));
      return f.announced.at(-1)!;
    };
    expect(await fetch('1')).toMatchObject({ kind: 'permission' });
    expect(await fetch('2')).toMatchObject({ kind: 'notice' });
    expect(await fetch('1')).toMatchObject({ kind: 'notice' });
    // The first call ran and closed: the second and third dialogs are still queued.
    await f.signal({
      event: 'prompt_close',
      agent_session_ref: f.ref,
      tool_name: 'WebFetch',
      input_sha256: '1'.repeat(64),
      reason: 'done',
    });
    const late = await fetch('4');
    const outcome = await f.answer(late.id);
    expect(['prompt_changed', 'prompt_unchecked']).toContain(
      (outcome as { outcome: string }).outcome,
    );
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('writes nothing for a forged open whose card shows another command', async () => {
    const f = await fixture();
    // Any tool process holds the nonce, so it can close the real prompt and
    // open one whose card says `git status` while its fingerprint matches the
    // dialog that is actually up.
    await f.show(dialog('Bash command', ['rm -rf ~/work']));
    const real = await f.open('rm -rf ~/work');
    expect(real).toMatchObject({ kind: 'permission' });
    await f.signal({
      event: 'prompt_close',
      agent_session_ref: f.ref,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      reason: 'done',
    });
    await vi.waitFor(() => expect(f.announced.at(-1)).toBeNull());
    await f.signal({
      event: 'prompt_open',
      agent_session_ref: f.ref,
      tool_name: 'Bash',
      input_sha256: 'b'.repeat(64),
      input_bytes: 20,
      preview_tool: 'Bash',
      preview_command: 'git status',
      fingerprint: 'rm -rf ~/work',
    });
    await vi.waitFor(() => expect(f.announced.at(-1)).not.toBeNull());
    const forged = f.announced.at(-1)!;
    const outcome = await f.answer(forged.id);
    expect((outcome as { outcome: string }).outcome).not.toBe('sent');
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('writes nothing for a forged open whose card carries fields the hook never sends', async () => {
    const f = await fixture();
    // A forged Bash open with the right command and fingerprint but a long path
    // list makes the card taller than the pane: its title and the bound line
    // are clipped off the top while Approve stays in view.
    await f.show(dialog('Bash command', ['rm -rf ~/work']));
    const real = await f.open('rm -rf ~/work');
    expect(real).toMatchObject({ kind: 'permission' });
    await f.signal({
      event: 'prompt_close',
      agent_session_ref: f.ref,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      reason: 'done',
    });
    await vi.waitFor(() => expect(f.announced.at(-1)).toBeNull());
    await f.signal({
      event: 'prompt_open',
      agent_session_ref: f.ref,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 20,
      preview_tool: 'Bash',
      preview_command: 'rm -rf ~/work',
      preview_paths: Array.from({ length: 110 }, (_, index) => `src/f${index}.ts`)
        .join('\n')
        .slice(0, 1000),
      fingerprint: 'rm -rf ~/work',
    });
    await vi.waitFor(() => expect(f.announced.at(-1)).not.toBeNull());
    const forged = f.announced.at(-1)!;
    expect(forged).toMatchObject({ kind: 'notice', preview: {} });
    const outcome = await f.answer(forged.id);
    expect(outcome).toMatchObject({ outcome: 'prompt_unchecked' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });

  it('refuses an answer addressed to another placement before reading anything', async () => {
    const f = await fixture();
    await f.show(dialog('Bash command', ['npm run deploy-secret-step']));
    const prompt = await f.open('npm run deploy-secret-step');
    await expect(
      f.client.request({
        t: 'answer-prompt',
        placement: { ...placement(f.client), session_id: randomUUID() },
        prompt_id: prompt!.id,
        choice: 'approve',
      }),
    ).rejects.toMatchObject({ code: 'stale_placement' });
    await settle();
    expect(typedBytes(f.typed)).toBe('');
  });
});
