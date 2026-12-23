import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import {
  clients,
  fixtureLine,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * The screen a real runtime owner gives an interactive launch's agent control
 * (peer agents X49 review). The X49 unit tests cover the screen reads and the
 * observer helper on their own. This test runs the owner itself, so it fails if
 * the owner stops passing the screen to its agent, or passes the joined read.
 * The fixture adapter records each capture that holds the marker. The byte
 * stream has the recorded shape at the fixture's 80 columns: a full-width rule
 * followed with no line break by the prompt mark, U+00A0 and made-up text.
 */
const COLS = 80;
const RULE = '─'.repeat(COLS);
const MARKER = 'made-up probe composer text';
const at = (row: number) => `\u001b[${row};1H`;
const STREAM = [
  '\u001b[?1049h\u001b[2J\u001b[H',
  '● A made-up earlier reply.',
  at(18),
  `${RULE}❯\u00a0${MARKER}`,
  at(20),
  RULE,
  at(21),
  '  example-model  ctx 3%',
  at(22),
  '  ⏵⏵ auto mode on (shift+tab to cycle)',
  at(24),
].join('');

describe('the runtime owner gives the agent control the rows as drawn (X49)', () => {
  it('captures the composer row apart from the full-width rule above it', async () => {
    const f = prepare('interactive');
    f.launch.main.env.PUDDLE_TEST_SCREEN_PROBE = MARKER;
    atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
    const owner = launchOwner(f.home, f.launch.identity.runtime_id, 'provider-owner.mjs');
    await waitForOwner(owner, f.directory);
    const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
    clients.push(client);
    const probe = join(f.home, 'screen-probe.json');
    // A launch given no screen records that at once.
    expect(existsSync(probe) ? readRuntimeJson(probe) : {}).not.toMatchObject({ missing: true });

    writeFileSync(join(f.home, 'probe.txt'), STREAM);
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: terminal(client.state).generation,
      source: 'human',
      data: fixtureLine(
        'cat probe.txt\n',
        "process.stdout.write(require('fs').readFileSync('probe.txt', 'utf8'))",
      ),
    });

    await vi.waitFor(
      () => {
        expect(existsSync(probe)).toBe(true);
        const recorded = readRuntimeJson(probe) as { text?: string; missing?: true };
        expect(recorded.missing).toBeUndefined();
        const rows = recorded.text!.split('\n').map((row) => row.trimEnd());
        expect(rows).toContain(RULE);
        expect(rows).toContain(`❯\u00a0${MARKER}`);
        expect(rows.some((row) => row.includes(`${RULE}❯`))).toBe(false);
      },
      { timeout: 15_000, interval: 50 },
    );
  });
});
