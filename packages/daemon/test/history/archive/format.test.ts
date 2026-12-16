import { describe, expect, it } from 'vitest';
import { scanMarkers } from '../../../src/history/archive/fences.js';
import {
  ARCHIVE_FORMAT_VERSION,
  archiveTitle,
  writeArchive,
  type WriteArchiveOptions,
} from '../../../src/history/archive/format.js';
import { PLACEHOLDER } from '../../../src/history/archive/message.js';
import { memorySpool, type JsonObject } from '../../../src/history/archive/model.js';
import {
  archived,
  assistant,
  attachment,
  collectingSink,
  conversation,
  fileRef,
  human,
  message,
  spooled,
  textBlock,
  thinkingBlock,
  timeAt,
  toolResultBlock,
  toolUseBlock,
  uuidFor,
} from '../../helpers/claude-export.js';

const ch = (code: number) => String.fromCharCode(code);

async function render(value: JsonObject, options: Partial<WriteArchiveOptions> = {}) {
  const sink = collectingSink();
  const result = await writeArchive(archived(value), {
    sink,
    spool: memorySpool(),
    ...options,
  });
  return { text: sink.text(), bytes: sink.bytes(), result, sink };
}

function frontMatter(text: string): string[] {
  const lines = text.split('\n');
  expect(lines[0]).toBe('---');
  const end = lines.indexOf('---', 1);
  expect(end).toBeGreaterThan(0);
  return lines.slice(1, end);
}

/** Each front matter line is `key: value` with a JSON string or an integer, on one line. */
function frontValues(text: string): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const line of frontMatter(text)) {
    const match = /^([a-z_]+): (.*)$/.exec(line);
    expect(match, line).not.toBeNull();
    const raw = match![2]!;
    if (/^\d+$/.test(raw)) values[match![1]!] = Number(raw);
    else {
      expect(raw.startsWith('"') && raw.endsWith('"'), line).toBe(true);
      // Nothing YAML reads as a line break or refuses may stay raw inside the quotes.
      expect(raw).not.toMatch(/[\p{Cc}\u{2028}\u{2029}\u{FEFF}\u{FFFE}\u{FFFF}]/u);
      values[match![1]!] = JSON.parse(raw) as string;
    }
  }
  return values;
}

const base = (messages: JsonObject[], extra: Partial<JsonObject> = {}) =>
  conversation({
    uuid: uuidFor(100),
    name: 'A chat',
    created_at: '2026-03-03T10:21:55.123456Z',
    updated_at: '2026-03-04T18:02:11Z',
    chat_messages: messages,
    ...extra,
  });

describe('front matter', () => {
  it('holds every value as a one-line JSON string or a number, for any title', async () => {
    const titles = [
      'He said "hi" and \\ left',
      'line one\nline two\r\nthree',
      '---',
      '# not a heading',
      'key: value',
      '\u{1F469}‍\u{1F4BB} emoji and café',
      `separators ${ch(0x2028)} ${ch(0x2029)} ${ch(0x85)} ${ch(0xfeff)} ${ch(0x7f)} ${ch(0)}`,
      `lone ${ch(0xd800)} surrogate`,
      `noncharacters ${ch(0xfffe)} ${ch(0xffff)} outside YAML's printable set`,
      '<!-- puddle:m 1 -->',
      "'single' [flow] {map} & *alias ! %tag @ `tick`",
    ];
    for (const title of titles) {
      const { text } = await render(base([human(1, [textBlock('hi')])], { name: title }), {
        account: 'Account "A"\nsecond',
      });
      const values = frontValues(text);
      expect(values['title'], JSON.stringify(title)).toBe(title);
      expect(values['account']).toBe('Account "A"\nsecond');
      expect(values).toMatchObject({
        puddle_archive: ARCHIVE_FORMAT_VERSION,
        source: 'claude-app-export',
        uuid: uuidFor(100),
        created: '2026-03-03T10:21:55Z',
        updated: '2026-03-04T18:02:11Z',
        messages: 1,
        artifacts: 0,
      });
      expect(values['source_digest']).toMatch(/^sha256:[0-9a-f]{64}$/);
      // The heading is one line, and the scanner still finds exactly one message.
      const heading = text.split('\n').find((line) => line.startsWith('# '));
      expect(heading).toBeDefined();
      expect((await scanMarkers([Buffer.from(text)])).length).toBe(1);
    }
    expect(ARCHIVE_FORMAT_VERSION).toBe(2);
  });

  it('names an empty or missing title "Untitled chat, <date>" in UTC', async () => {
    for (const name of ['', '   ', undefined]) {
      const { text, result } = await render(
        base([], { name, created_at: '2026-03-03T23:30:00-02:00' }),
      );
      expect(result.title).toBe('Untitled chat, 4 March 2026');
      expect(frontValues(text)['title']).toBe('Untitled chat, 4 March 2026');
      expect(text).toContain('\n# Untitled chat, 4 March 2026\n');
    }
    expect(archiveTitle('', null)).toBe('Untitled chat');
    expect(archiveTitle(undefined, Date.UTC(2026, 11, 1))).toBe('Untitled chat, 1 December 2026');
  });

  it('leaves out what the export does not give', async () => {
    const { text } = await render(
      conversation({ chat_messages: [message({ sender: 'human', text: 'x' })] }),
    );
    const values = frontValues(text);
    expect(Object.keys(values).sort()).toEqual(
      ['artifacts', 'messages', 'puddle_archive', 'source', 'source_digest', 'title'].sort(),
    );
    expect(text).toContain('Imported from the Claude app. 1 message.\n');
  });
});

describe('messages', () => {
  it('takes prose from content blocks and never shows the placeholder sentence', async () => {
    const { text } = await render(
      base([
        human(1, [textBlock('From content.')], { text: `Flat field.\n\n${PLACEHOLDER}` }),
        message({
          uuid: uuidFor(2),
          sender: 'assistant',
          text: `Kept.\n\n${PLACEHOLDER}\n\nAlso.`,
        }),
        message({ uuid: uuidFor(3), sender: 'assistant', content: [], text: PLACEHOLDER }),
        message({
          uuid: uuidFor(4),
          sender: 'assistant',
          text: spooled(`Spooled.${PLACEHOLDER}End.`, 7),
        }),
      ]),
    );
    expect(text).toContain('From content.');
    expect(text).not.toContain('Flat field.');
    expect(text).toContain('Kept.');
    expect(text).toContain('Also.');
    expect(text).toContain('Spooled.End.');
    expect(text).not.toContain('not supported on your current device');
  });

  it('gives a block holding seven backticks in a row an eight-backtick fence', async () => {
    const { text } = await render(base([assistant(1, [thinkingBlock('a ``````` b')])]));
    expect(text).toContain('\n````````thinking\na ``````` b\n````````\n');
  });

  it('puts thinking, tool calls, tool results, attachments and unknown blocks in their fences', async () => {
    const { text } = await render(
      base([
        human(1, [textBlock('Look this up.')], {
          attachments: [
            attachment({
              file_name: 'notes.txt',
              file_size: 12,
              file_type: 'text/plain',
              extracted_content: 'attached words',
            }),
          ],
          files: [fileRef('photo.png')],
        }),
        assistant(2, [
          thinkingBlock('private reasoning'),
          toolUseBlock('web_search', { query: 'tide times' }, 'toolu_1'),
          toolResultBlock([{ type: 'text', text: 'high tide at noon' }], { toolUseId: 'toolu_1' }),
          toolResultBlock('failed', { name: 'web_fetch', isError: true }),
          { type: 'hologram', depth: 3, note: 'keep me' },
          textBlock('Done.'),
        ]),
      ]),
    );
    expect(text).toContain('\n```thinking\nprivate reasoning\n```\n');
    expect(text).toContain('\n```tool-call web_search\n{\n  "query": "tide times"\n}\n```\n');
    expect(text).toContain('\n```tool-result web_search\nhigh tide at noon\n```\n');
    expect(text).toContain(
      '\nThe tool reported an error.\n```tool-result web_fetch\nfailed\n```\n',
    );
    expect(text).toContain(
      '\n```unknown hologram\n{\n  "type": "hologram",\n  "depth": 3,\n  "note": "keep me"\n}\n```\n',
    );
    expect(text).toContain(
      '\nAttachment: notes.txt, text/plain, 12 bytes\n\n```attachment notes.txt\nattached words\n```\n',
    );
    expect(text).toContain('\nFile: photo.png\n');
  });

  it('keeps a tool result that is not one text block as JSON', async () => {
    const content = [
      { type: 'text', text: 'one' },
      { type: 'image', source: 'x' },
    ];
    const { text } = await render(base([assistant(1, [toolResultBlock(content)])]));
    expect(text).toContain('```tool-result unnamed\n[\n  {\n    "type": "text",');
  });

  it('keeps names from the export from breaking an info string', async () => {
    const { text } = await render(
      base([
        assistant(1, [
          toolUseBlock('evil\n```thinking\n<!-- puddle:m 7 -->', {}),
          toolUseBlock('   ', {}),
          { type: 'a`b\nc' },
        ]),
        human(2, [], {
          attachments: [attachment({ file_name: '\r\n', extracted_content: 'x' })],
        }),
      ]),
    );
    expect(text).toContain('\n```tool-call evil thinking <!-- puddle:m 7 -->\n{}\n```\n');
    expect(text).toContain('\n```tool-call unnamed\n{}\n```\n');
    expect(text).toContain('\n```unknown a b c\n');
    expect(text).toContain('\nAttachment: unnamed\n\n```attachment unnamed\nx\n```\n');
    expect((await scanMarkers([Buffer.from(text)])).map((marker) => marker.number)).toEqual([1, 2]);
  });

  it('gives every message one marker and leaves a missing uuid or time out of it', async () => {
    const { text, result } = await render(
      base([
        human(1, [textBlock('one')]),
        message({ sender: 'assistant', created_at: timeAt(2), content: [textBlock('two')] }),
        message({ uuid: 'not-a-uuid', content: [textBlock('three')] }),
        message({ uuid: uuidFor(4).toUpperCase(), sender: 'Odd Sender', created_at: 'soon' }),
      ]),
    );
    const markers = text.split('\n').filter((line) => line.startsWith('<!-- puddle:m '));
    expect(markers).toEqual([
      `<!-- puddle:m 1 human 2026-03-03T10:01:00Z ${uuidFor(1)} -->`,
      '<!-- puddle:m 2 assistant 2026-03-03T10:02:00Z -->',
      '<!-- puddle:m 3 -->',
      `<!-- puddle:m 4 ${uuidFor(4)} -->`,
    ]);
    expect(text).toContain('\n### You, 3 March 2026, 10:01 UTC\n');
    expect(text).toContain('\n### Claude, 3 March 2026, 10:02 UTC\n');
    expect(text).toContain('<!-- puddle:m 3 -->\n### Unknown sender\n');
    expect(result.messages.map((offset) => offset.uuid)).toEqual([
      uuidFor(1),
      undefined,
      undefined,
      uuidFor(4),
    ]);
  });

  it('reports each message offset and length so the pieces cover the messages exactly', async () => {
    const { bytes, result } = await render(
      base([human(1, [textBlock('café \u{1F600}')]), assistant(2, [thinkingBlock('t')])]),
    );
    expect(result.bytes).toBe(bytes.length);
    const [first, second] = result.messages;
    expect(first!.offset + first!.length).toBe(second!.offset);
    expect(second!.offset + second!.length).toBe(bytes.length);
    const piece = bytes.subarray(first!.offset, first!.offset + first!.length).toString();
    expect(piece.startsWith('<!-- puddle:m 1 ')).toBe(true);
    expect(piece).toContain('café \u{1F600}');
  });

  it('writes a 5 MiB spooled string without ever joining it', async () => {
    const size = 5 * 1024 * 1024;
    const body = `${'a'.repeat(size / 2)}\`\`\`\`${'b'.repeat(size / 2)}`;
    const texts = [spooled(body), spooled(body), spooled(body), spooled(body)];
    const { result, sink } = await render(
      base([
        human(1, [textBlock(texts[0]!)], {
          attachments: [attachment({ file_name: 'big.txt', extracted_content: texts[1]! })],
        }),
        assistant(2, [thinkingBlock(texts[2]!), toolResultBlock(texts[3]!, { name: 'read' })]),
      ]),
    );
    // Each piece the writer handed the sink is small, so no joined copy was written.
    expect(sink.largest()).toBeLessThanOrEqual(256 * 1024);
    expect(Math.max(...texts.map((text) => text.largestChunk))).toBe(64 * 1024);
    // Each spooled text is read chunk by chunk at most three times: digest, links, writing.
    for (const text of texts) expect(text.reads).toBeLessThanOrEqual(3);
    expect(result.bytes).toBeGreaterThan(4 * size);
    const whole = sink.text();
    expect(whole).toContain(`\n\`\`\`\`\`thinking\n${body}\n\`\`\`\`\`\n`);
    expect(whole).toContain(`\n\`\`\`\`\`tool-result read\n${body}\n\`\`\`\`\`\n`);
    expect(whole).toContain(`\n\`\`\`\`\`attachment big.txt\n${body}\n\`\`\`\`\`\n`);
  });

  it('matches the golden file for a small conversation', async () => {
    const { text } = await render(
      base(
        [
          human(1, [textBlock('Plan a day out.\n\n```js\nconst a = 1;\n```')], {
            attachments: [
              attachment({ file_name: 'list.md', file_size: 9, extracted_content: '- boots\n' }),
            ],
          }),
          assistant(2, [
            thinkingBlock('Think about tides.'),
            toolUseBlock('web_search', { query: 'tides' }, 'toolu_1'),
            toolResultBlock('Noon.', { toolUseId: 'toolu_1' }),
            {
              type: 'tool_use',
              name: 'artifacts',
              input: { command: 'create', id: 'plan', title: 'Day plan', content: '# Plan' },
            },
            textBlock('See https://claude.ai/artifact/abc123 and https://claude.ai/chat/xyz.'),
          ]),
          message({ uuid: uuidFor(3), sender: 'human', created_at: timeAt(3), text: 'Thanks.' }),
        ],
        { name: 'Day out' },
      ),
      { account: 'Account A' },
    );
    await expect(text).toMatchFileSnapshot('./__snapshots__/small-chat.md');
  });
});
