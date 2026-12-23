import { expect, it } from 'vitest';
import { terminalViewFixture as fixture } from '../../helpers/runtime/terminal-view.js';

/**
 * A viewer message that holds only what a terminal sends on its own goes to
 * the runtime owner as `script`, which every owner release already reads as
 * not the owner typing (peer agents X50). Keys, pastes and a report mixed
 * with a key still say `human`. The bytes are forwarded unchanged.
 */
const SCRIPT: Array<[string, string]> = [
  ['a focus-out report, as real run 5 saw it', '\x1b[O'],
  ['a focus-in report', '\x1b[I'],
  ['a colour reply', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'],
  ['a mode report', '\x1b[?2004;1$y'],
  ['a pointer press', '\x1b[<0;11;6M'],
  ['a legacy pointer press', '\x1b[M !!'],
];

const HUMAN: Array<[string, string]> = [
  ['a key', 'x'],
  ['a cursor key', '\x1b[A'],
  ['a paste', '\x1b[200~hello\x1b[201~'],
  ['a report mixed with a key', '\x1b[Ox'],
];

async function sent(data: string) {
  const f = fixture();
  try {
    const start = f.view.start(100, 30);
    f.finish();
    await start;
    await f.view.input(data);
    const inputs = f.client.request.mock.calls
      .map(([request]) => request as { t: string; data?: string; source?: string })
      .filter((request) => request.t === 'input');
    return inputs;
  } finally {
    await f.close();
  }
}

it.each(SCRIPT)('sends %s as script, unchanged', async (_name, data) => {
  expect(await sent(data)).toEqual([expect.objectContaining({ data, source: 'script' })]);
});

it.each(HUMAN)('sends %s as human, unchanged', async (_name, data) => {
  expect(await sent(data)).toEqual([expect.objectContaining({ data, source: 'human' })]);
});
