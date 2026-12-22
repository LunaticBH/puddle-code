import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentTurnSignalSchema, type AgentNativeTurn } from '@puddle/shared';
import { InteractiveControl } from '../../../src/agents/interactive/control.js';
import { CLAUDE_TURN_SOURCE } from '../../../src/agents/claude-code/control.js';
import {
  CLAUDE_PASTED_PROMPT_SOURCE,
  unwrapClaudePastedPrompt,
} from '../../../src/agents/claude-code/pasted-prompt.js';
import { claudeRuntimeAssets } from '../../../src/agents/claude-code/runtime-assets.js';
import { peerFirstMessage } from '../../../src/peers/first-message.js';
import { claudePastedBlock, pinnedTurnHook } from '../../helpers/pinned-turn-hook.js';

/**
 * Peer agents X34 (D26). Claude Code 2.1.303 stored a peer child's first ask,
 * a bracketed paste of 1,174 characters with 26 line feeds, inside one
 * `<pasted_content id="…">` block (real run 1). These tests run a real
 * `InteractiveControl` and the pinned Claude turn helper on that shape.
 */

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-pasted-prompt-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A peer child's first message, the size of real run 1's. */
function runSizedFirstMessage(): string {
  return peerFirstMessage({
    caller: { id: randomUUID(), title: 'Review the parser', provider: 'claude-code', label: 'a' },
    access: 'read',
    folder: 'C:/work/project',
    others: 1,
    mayStart: false,
    task: 'Reply with exactly the single word plum.\nDo not run any tool, read no file and add no words.',
  });
}

/** A control whose turn signals come from a local signal server. */
async function controlled() {
  const write = vi.fn<(text: string) => void>();
  const turns: AgentNativeTurn[] = [];
  const control = new InteractiveControl(write, '\x1b', false, (event) => turns.push(event));
  const ref = randomUUID(),
    nonce = randomUUID();
  control.lifecycle(ref, false);
  cleanups.push(() => control.dispose());
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    control.signal(agentTurnSignalSchema.parse(JSON.parse(raw)));
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const run = pinnedTurnHook(join(temporary(), 'owner'), claudeRuntimeAssets());
  const hook = async (mode: string, input: object) => {
    const result = await run(
      mode,
      { session_id: ref, ...input },
      `http://127.0.0.1:${address.port}`,
      nonce,
    );
    expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
  };
  const written = () => {
    const paste = write.mock.calls.find(([text]) => text.startsWith('\x1b[200~'))![0];
    expect(paste.endsWith('\x1b[201~')).toBe(true);
    return paste.slice(6, -6);
  };
  return { control, turns, hook, written, ref };
}

describe('an exact ask stored inside a Claude paste wrapper', () => {
  it('resolves with the reply and marks the native turn automated', async () => {
    const c = await controlled();
    const pending = c.control.ask(runSizedFirstMessage(), new AbortController().signal);
    const text = c.written();
    const stored = claudePastedBlock(text, '74b3');
    // The shape and size of real run 1's stored prompt.
    expect(stored.startsWith('\n\n<pasted_content id="74b3">\n[Puddle peer chat]\n')).toBe(true);
    expect(stored.endsWith(']\n</pasted_content id="74b3">\n')).toBe(true);
    expect(stored).not.toContain('\r');
    expect(stored.length).toBe(1_174);
    expect(stored.split('\n').length - 1).toBe(26);
    await c.hook('start', { prompt: stored });
    await c.hook('complete', { last_assistant_message: 'plum' });
    await expect(pending).resolves.toBe('plum');
    expect(c.turns.map(({ event, automated }) => ({ event, automated }))).toEqual([
      { event: 'started', automated: true },
      { event: 'completed', automated: true },
    ]);
    expect(c.control.ready).toBe(true);
  });

  it('still fails a wrapped ask followed by other text, and records the turn as external', async () => {
    const c = await controlled();
    const pending = c.control.ask(runSizedFirstMessage(), new AbortController().signal);
    const rejected = expect(pending).rejects.toThrow('Another prompt replaced the automated turn');
    await c.hook('start', { prompt: `${claudePastedBlock(c.written())}and one more thing` });
    await rejected;
    await c.hook('complete', { last_assistant_message: 'plum' });
    expect(c.turns.map(({ event, automated }) => ({ event, automated }))).toEqual([
      { event: 'started', automated: false },
      { event: 'completed', automated: false },
    ]);
  });
});

describe('the unwrap function and the spliced source', () => {
  const marker = `[puddle-turn:${randomUUID()}]`;
  const text = `[Puddle peer chat]\nTask:\nReply with plum.\n\n${marker}`;
  const block = (id: string, inner: string) =>
    `<pasted_content id="${id}">\n${inner}\n</pasted_content id="${id}">`;
  const nested = (id: string) => `Review this:\n${block(id, 'quoted')}\nThanks.\n\n${marker}`;
  /** [name, prompt, expected result]. */
  const fixtures: Array<[string, string, string]> = [
    ["the run's shape", claudePastedBlock(text), text],
    ['no line feeds around the block', block('a1', text), text],
    ['many line feeds around the block', `\n\n\n${block('a1', text)}\n\n\n`, text],
    ['the longest id', claudePastedBlock(text, 'A'.repeat(64)), text],
    ['a nested block with the same id', claudePastedBlock(nested('74b3')), nested('74b3')],
    ['a nested block with another id', claudePastedBlock(nested('x9_Q-2')), nested('x9_Q-2')],
    [
      'two blocks with the same id, matched to the last close tag',
      `\n\n${block('a1', 'first')}\n${block('a1', text)}\n`,
      `first\n</pasted_content id="a1">\n<pasted_content id="a1">\n${text}`,
    ],
    ['a bare prompt', text, text],
    ['an empty prompt', '', ''],
  ];
  const unchanged: Array<[string, string]> = [
    [
      'different open and close ids',
      `\n\n<pasted_content id="a1">\n${text}\n</pasted_content id="b2">\n`,
    ],
    ['two blocks with different ids', `\n\n${block('a1', 'first')}\n${block('b2', text)}\n`],
    ['text before the block', `Before\n${claudePastedBlock(text)}`],
    ['a space before the block', ` ${claudePastedBlock(text)}`],
    ['text after the block', `${claudePastedBlock(text)}after`],
    ['a space after the block', `${claudePastedBlock(text)} `],
    ['no marker inside', claudePastedBlock('[Puddle peer chat]\nReply with plum.')],
    ['a marker followed by a line feed inside', claudePastedBlock(`${text}\n`)],
    ['a marker before the block', `${marker}\n\n${block('a1', 'plain')}\n`],
    ['a marker after the block', `\n\n${block('a1', 'plain')}\n${marker}`],
    ['a CRLF variant', claudePastedBlock(text).replaceAll('\n', '\r\n')],
    [
      'CRLF inside the tags',
      `\n\n<pasted_content id="a1">\r\n${text}\r\n</pasted_content id="a1">\n`,
    ],
    ['an id outside the bounded set', claudePastedBlock(text, 'a b')],
    ['an id longer than 64 characters', claudePastedBlock(text, 'a'.repeat(65))],
    ['an empty id', claudePastedBlock(text, '')],
    [
      'an open tag with no line feed after it',
      `<pasted_content id="a1">${text}\n</pasted_content id="a1">`,
    ],
    ['an open tag only', `\n\n<pasted_content id="a1">\n${text}`],
    ['an empty block', `<pasted_content id="a1">\n</pasted_content id="a1">`],
  ];
  const all: Array<[string, string, string]> = [
    ...fixtures,
    ...unchanged.map(([name, prompt]): [string, string, string] => [name, prompt, prompt]),
  ];

  it.each(all)('unwraps %s as expected', (_name, prompt, expected) => {
    expect(unwrapClaudePastedPrompt(prompt)).toBe(expected);
  });

  it('agrees with the source spliced into the pinned turn helper on every fixture', async () => {
    expect(CLAUDE_TURN_SOURCE).toContain(CLAUDE_PASTED_PROMPT_SOURCE);
    expect(CLAUDE_TURN_SOURCE).toContain('prompt: unwrapClaudePastedPrompt(input.prompt) }');
    const file = join(temporary(), 'unwrap.mjs');
    writeFileSync(file, `${CLAUDE_PASTED_PROMPT_SOURCE}\nexport { unwrapClaudePastedPrompt };\n`);
    const spliced = (await import(pathToFileURL(file).href)) as {
      unwrapClaudePastedPrompt: (prompt: unknown) => unknown;
    };
    for (const [name, prompt, expected] of all)
      expect([name, spliced.unwrapClaudePastedPrompt(prompt)]).toEqual([name, expected]);
    // The helper's own type check still sees a value that is not a string.
    expect(spliced.unwrapClaudePastedPrompt(undefined)).toBeUndefined();
    expect(spliced.unwrapClaudePastedPrompt(7)).toBe(7);
  });
});
