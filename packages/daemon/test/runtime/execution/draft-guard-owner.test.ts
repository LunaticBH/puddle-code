import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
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
 * A key that starts no turn closes a chat to asks only while its composer
 * holds text (peer agents X52, D39), through the real owner. Real run 6 read
 * from the code that a bare cursor key set the draft guard until the owner
 * sent a message, so every later ask waited out its readiness deadline.
 *
 * The agent terminal runs a small Node script that draws a Claude Code
 * composer in the shape real run 2 recorded and then records every byte it
 * receives without echoing it, so the screen stays an empty composer. The
 * fixture adapter gives the shared control the owner's screen and Claude
 * Code's own composer rules with a short settle time. The main terminal is
 * `/bin/sh` on POSIX and Node's REPL on Windows (`fixtureLine`).
 *
 * The key the test presses is Left (`ESC [ D`), and it starts nothing only in
 * the composer this test draws. In a real Claude Code 2.1.303 Left in an empty
 * composer opens Claude Code's own agent view (real run 7, 2026-12-29), which
 * Puddle turns off in the chats it launches (peer agents X53). Whether it then
 * starts nothing is XF30 and XM25.
 */
const RULE = '─'.repeat(40);
const COMPOSER = [
  '● A made-up earlier reply.',
  '',
  RULE,
  '❯\u00a0',
  RULE,
  '  example-model',
  '  ⏵⏵ auto mode on (shift+tab to cycle)',
].join('\r\n');

/** Draw the composer, then record every byte of input, unechoed, in `received`. */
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
  'setTimeout(() => {',
  "  process.stdout.write('\\x1b[2J\\x1b[H' + fs.readFileSync(path.join(here, 'screen.txt'), 'utf8'));",
  '}, 200);',
  '',
].join('\n');

async function fixture() {
  const f = prepare('interactive');
  f.launch.main.env.PUDDLE_TEST_NATIVE_TURNS = '1';
  f.launch.main.env.PUDDLE_TEST_COMPOSER_GATE = '1';
  atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
  const owner = launchOwner(f.home, f.launch.identity.runtime_id, 'provider-owner.mjs');
  await waitForOwner(owner, f.directory);
  const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
  clients.push(client);
  const hook = readRuntimeJson(join(f.home, `${f.launch.identity.session_id}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const response = await fetch(hook.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      nonce: hook.nonce,
      event: 'session_start',
      agent_session_ref: `native-${randomUUID()}`,
      cwd: f.home,
      source: 'startup',
    }),
    signal: AbortSignal.timeout(5000),
  });
  await response.arrayBuffer();
  expect(response.status).toBe(204);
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
  writeFileSync(join(f.home, 'screen.txt'), COMPOSER);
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
  await waitForSnapshot(client, generation, 'auto mode on');
  const ready = async () => {
    await client.request({ t: 'inspect' });
    return client.state!.agent?.control_ready ?? false;
  };
  const key = (data: string) =>
    client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation,
      source: 'human',
      data,
    });
  const pasted = join(f.home, 'native-input.json');
  return { f, client, ready, key, pasted };
}

describe('the draft guard after a key that starts no turn (X52)', () => {
  it('admits an ask after a key that starts no turn in the drawn composer (Left) once it is quiet', async () => {
    const t = await fixture();
    // The input gate opens on the settled empty composer.
    await vi.waitFor(async () => expect(await t.ready()).toBe(true), { timeout: 10_000 });
    // Owner input that starts no turn in the drawn composer, which ignores it.
    // Left, not Up: the real CLI recalls the last prompt on Up, so the
    // composer then holds text and keeps the guard (X52 review). Left is not
    // harmless in a real Claude Code: see the file comment (X53).
    await t.key('\x1b[D');
    // The composer stays empty and quiet, so the guard clears again.
    await vi.waitFor(async () => expect(await t.ready()).toBe(true), { timeout: 10_000 });
    expect(existsSync(t.pasted)).toBe(false);
    await t.client.request({
      placement: placement(t.client),
      t: 'start-turn',
      turn: 1,
      expected_ref: t.client.state!.agent!.agent_session_ref!,
      prompt: 'One more question',
    });
    // The ask was admitted: the control pasted it into the composer.
    await vi.waitFor(() => expect(existsSync(t.pasted)).toBe(true), { timeout: 10_000 });
    const { data } = JSON.parse(readFileSync(t.pasted, 'utf8')) as { data: string };
    expect(data).toContain('One more question');
  });
});
