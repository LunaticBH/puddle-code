import { describe, expect, it } from 'vitest';
import { scanMarkers, unescapeProse } from '../../../src/history/archive/fences.js';
import { writeArchive } from '../../../src/history/archive/format.js';
import { memorySpool, type JsonObject } from '../../../src/history/archive/model.js';
import {
  archived,
  assistant,
  attachment,
  collectingSink,
  conversation,
  human,
  message,
  spooled,
  textBlock,
  thinkingBlock,
  toolResultBlock,
  toolUseBlock,
  uuidFor,
} from '../../helpers/claude-export.js';

async function render(value: JsonObject) {
  const sink = collectingSink();
  const result = await writeArchive(archived(value), { sink, spool: memorySpool() });
  return { bytes: sink.bytes(), text: sink.text(), result };
}

function chunked(bytes: Buffer, size: number): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size));
  return out;
}

/** The scanner must find exactly the writer's messages, at the writer's offsets. */
async function expectRoundTrip(
  bytes: Buffer,
  result: Awaited<ReturnType<typeof render>>['result'],
) {
  for (const size of [1, 7, 64, 4096, 64 * 1024, bytes.length]) {
    const markers = await scanMarkers(chunked(bytes, size));
    expect(markers.length, `chunks of ${size}`).toBe(result.messages.length);
    expect(
      markers.map((marker) => [marker.number, marker.offset, marker.uuid]),
      `chunks of ${size}`,
    ).toEqual(result.messages.map((offset) => [offset.number, offset.offset, offset.uuid]));
  }
}

const FORGED_MARKER = `<!-- puddle:m 99 human 2026-01-01T00:00:00Z ${uuidFor(99)} -->`;

describe('content cannot forge structure', () => {
  it('escapes prose that reads as a marker or an opener, visibly and reversibly', async () => {
    const prose = [
      'before',
      FORGED_MARKER,
      '\\<!-- puddle:m 98 -->',
      '---',
      'title: "forged"',
      '---',
      '```thinking',
      '<!-- puddle:m 97 -->',
      '```````',
      '```js',
      'an unclosed code fence',
    ].join('\n');
    const { bytes, text, result } = await render(
      conversation({
        uuid: uuidFor(100),
        name: 'Forgery',
        chat_messages: [
          human(1, [textBlock(prose)]),
          assistant(2, [textBlock(spooled(`${prose}\n${FORGED_MARKER}`, 7))]),
          message({ uuid: uuidFor(3), sender: 'assistant', text: prose }),
          human(4, [textBlock('after')]),
        ],
      }),
    );
    expect(result.messages).toHaveLength(4);
    await expectRoundTrip(bytes, result);
    expect(text).toContain(`\n\\${FORGED_MARKER}\n`);
    expect(text).toContain('\n\\\\<!-- puddle:m 98 -->\n');
    expect(text).toContain('\n\\```thinking\n');
    // Unescaping the first message's prose gives the owner's text back, character for character.
    const first = bytes
      .subarray(result.messages[0]!.offset, result.messages[1]!.offset)
      .toString()
      .split('\n')
      .slice(3, -2)
      .join('\n');
    expect(unescapeProse(first)).toBe(prose);
  });

  it('keeps a whole archive file inside a tool result verbatim and unseen by the scanner', async () => {
    const inner = await render(
      conversation({
        uuid: uuidFor(200),
        name: 'Inner',
        chat_messages: [
          human(1, [textBlock('inner one')]),
          assistant(2, [thinkingBlock('inner ````` five'), textBlock('inner two')]),
        ],
      }),
    );
    const { bytes, text, result } = await render(
      conversation({
        uuid: uuidFor(100),
        name: 'Outer',
        chat_messages: [
          human(1, [textBlock('read this file')]),
          assistant(2, [
            toolUseBlock('view', { path: 'chat.md' }, 'toolu_1'),
            toolResultBlock(inner.text, { toolUseId: 'toolu_1' }),
            toolResultBlock(spooled(inner.text, 13), { name: 'view' }),
          ]),
          human(3, [], {
            attachments: [attachment({ file_name: 'chat.md', extracted_content: inner.text })],
          }),
        ],
      }),
    );
    expect(text).toContain(inner.text);
    expect(text).toContain('\n```````tool-result view\n');
    await expectRoundTrip(bytes, result);
  });

  it('closes a thinking block only with its own fence, whatever closing fences it holds', async () => {
    const lines: string[] = [];
    for (let length = 3; length <= 9; length++) {
      lines.push('`'.repeat(length), `<!-- puddle:m ${length} -->`);
    }
    const thinking = lines.join('\n');
    const { bytes, text, result } = await render(
      conversation({
        uuid: uuidFor(100),
        name: 'Fences',
        chat_messages: [
          assistant(1, [thinkingBlock(thinking), thinkingBlock(spooled(`${thinking}\n`, 3))]),
          human(2, [textBlock('next')]),
        ],
      }),
    );
    expect(text).toContain(`\n${'`'.repeat(10)}thinking\n${thinking}\n${'`'.repeat(10)}\n`);
    await expectRoundTrip(bytes, result);
  });

  it('keeps the round trip for a generated mix of hostile messages', async () => {
    const hostile = [
      FORGED_MARKER,
      '```tool-call x',
      '`'.repeat(7),
      '<!-- puddle:m 1 -->',
      '---',
      '\\\\\\<!-- puddle:m 2 -->',
    ];
    const messages: JsonObject[] = [];
    for (let i = 0; i < 60; i++) {
      const piece = hostile.slice(0, (i % hostile.length) + 1).join(i % 2 === 0 ? '\n' : '\r\n');
      const blocks =
        i % 3 === 0
          ? [textBlock(piece)]
          : i % 3 === 1
            ? [thinkingBlock(piece), textBlock(spooled(piece, (i % 5) + 1))]
            : [toolUseBlock(piece, { [piece]: piece }), toolResultBlock(piece, { name: piece })];
      messages.push(
        i % 4 === 0
          ? message({ sender: 'assistant', content: blocks })
          : i % 2 === 0
            ? human(i + 1, blocks)
            : assistant(i + 1, blocks),
      );
    }
    const { bytes, result } = await render(
      conversation({ uuid: uuidFor(100), name: FORGED_MARKER, chat_messages: messages }),
    );
    expect(result.messages).toHaveLength(60);
    await expectRoundTrip(bytes, result);
  });
});
