import { describe, expect, it } from 'vitest';
import { HISTORY_ARCHIVE_LIMITS, type HistoryArchiveMessage } from '@puddle/shared';
import { chatMarkdownToHtml } from '../../src/features/editor/previews/markdown/markdown';
import {
  VIEWER_MESSAGES_KEPT,
  emptyWindow,
  messagesIn,
  nextQuery,
  pastEnd,
  previousQuery,
  withPage,
  withRest,
  type PageReply,
} from '../../src/features/past-chats/archive/message-window';
import {
  PART_DOM_BYTES,
  PROSE_DOM_BYTES,
  PartChangedError,
  domCap,
  planRanges,
  readPart,
  type Range,
} from '../../src/features/past-chats/archive/ranges';
import { archiveErrorSentence } from '../../src/features/past-chats/archive/archive-text';
import { PROSE_PIECE_CHARS, splitProse } from '../../src/features/past-chats/archive/prose-chunks';
import { RUN_LINES, lineRuns } from '../../src/features/chat/line-runs';

const RANGE = HISTORY_ARCHIVE_LIMITS.rangeBytes;
const TOTAL = 5000;

function message(number: number, overrides: Partial<HistoryArchiveMessage> = {}) {
  return {
    number,
    sender: number % 2 ? 'human' : 'assistant',
    time: null,
    uuid: null,
    first_part: 0,
    parts: [
      { type: 'prose' as const, name: null, text: `m${number}`, offset: 0, length: 2, shown: 2 },
    ],
    rest: null,
    ...overrides,
  };
}

/** The host's paging of a 5,000-message chat, 100 to a page. */
function serve(query: { from?: number; before?: number }): PageReply {
  let start: number;
  if (query.before !== undefined) start = Math.max(1, query.before - 100);
  else start = query.from ?? 1;
  const end =
    query.before !== undefined ? Math.min(query.before - 1, TOTAL) : Math.min(start + 99, TOTAL);
  const messages = [];
  for (let n = start; n <= end; n += 1) messages.push(message(n));
  return {
    total: TOTAL,
    first: messages[0]?.number ?? null,
    last: messages.at(-1)?.number ?? null,
    messages,
  };
}

function numbers(window: ReturnType<typeof emptyWindow>) {
  return messagesIn(window).map((entry) => entry.number);
}

function contiguous(list: number[]) {
  return list.every((value, index) => index === 0 || value === list[index - 1]! + 1);
}

describe('message window', () => {
  it('opens at a revealed message and pages both ways, each message once, never past 600', () => {
    let window = withPage(emptyWindow(), serve({ from: 4200 }), 'after');
    expect(numbers(window)[0]).toBe(4200);
    const seen = new Set<number>();
    let query = nextQuery(window);
    while (query) {
      window = withPage(window, serve(query), 'after');
      const list = numbers(window);
      expect(list.length).toBeLessThanOrEqual(VIEWER_MESSAGES_KEPT);
      expect(contiguous(list)).toBe(true);
      list.forEach((n) => seen.add(n));
      query = nextQuery(window);
    }
    expect(numbers(window).at(-1)).toBe(TOTAL);
    let back = previousQuery(window);
    while (back) {
      window = withPage(window, serve(back), 'before');
      const list = numbers(window);
      expect(list.length).toBeLessThanOrEqual(VIEWER_MESSAGES_KEPT);
      expect(contiguous(list)).toBe(true);
      list.forEach((n) => seen.add(n));
      back = previousQuery(window);
    }
    expect(numbers(window)[0]).toBe(1);
    expect(seen.size).toBe(TOTAL);
  });

  it('opens at message 1 when nothing is revealed', () => {
    const window = withPage(emptyWindow(), serve({}), 'after');
    expect(numbers(window)[0]).toBe(1);
    expect(previousQuery(window)).toBeNull();
    expect(nextQuery(window)).toEqual({ from: 101 });
  });

  it('reads the last page when a reveal names a message past the end', () => {
    // A stale reference, after a re-import made the chat shorter.
    const empty = serve({ from: 9000 });
    expect(empty.messages).toHaveLength(0);
    expect(pastEnd(empty)).toEqual({ before: TOTAL + 1 });
    const window = withPage(emptyWindow(), serve(pastEnd(empty)!), 'after');
    expect(numbers(window).at(-1)).toBe(TOTAL);
    expect(previousQuery(window)).toEqual({ before: TOTAL - 99 });
    // A page with messages, or a chat with none, needs nothing more.
    expect(pastEnd(serve({ from: 1 }))).toBeNull();
    expect(pastEnd({ total: 0, first: null, last: null, messages: [] })).toBeNull();
  });

  it('adds the rest of a message to that message, and nothing twice', () => {
    const first = message(7, {
      rest: { offset: 900, length: 300, part: 1 },
    });
    let window = withPage(
      emptyWindow(),
      { total: 7, first: 7, last: 7, messages: [first] },
      'after',
    );
    window = withRest(window, 7, {
      total: 7,
      first: 7,
      last: 7,
      messages: [
        message(7, {
          first_part: 1,
          parts: [
            {
              type: 'tool-result',
              name: 'Read',
              text: 'rest',
              offset: 900,
              length: 300,
              shown: 300,
            },
          ],
        }),
      ],
    });
    const merged = messagesIn(window);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.parts.map((part) => part.text)).toEqual(['m7', 'rest']);
    expect(merged[0]!.rest).toBeNull();
  });
});

const encoder = new TextEncoder();

const TOOL = 'tool-result' as const;

/** A range reply from a chat file whose part at that offset is `part`. */
const reply = (bytes: Uint8Array, part: string | null = TOOL) => ({ bytes, part });

/** A part's bytes on the host, served in asked ranges, recording each request. */
function host(bytes: Uint8Array, base: number, shorten = 0, part: string | null = TOOL) {
  const asked: Range[] = [];
  return {
    asked,
    fetch: async (range: Range, signal: AbortSignal) => {
      signal.throwIfAborted();
      asked.push(range);
      const start = range.offset - base;
      const slice = bytes.slice(start, start + range.length);
      // A prose range loses the archive's escapes, so it can be shorter.
      return reply(shorten > 0 ? slice.slice(0, Math.max(0, slice.length - shorten)) : slice, part);
    },
  };
}

describe('ranges', () => {
  it('plans ranges from offset + shown in steps of the range limit', () => {
    const ranges = planRanges({ offset: 1000, length: 600 * 1024, shown: 100 });
    expect(ranges[0]).toEqual({ offset: 1100, length: RANGE });
    expect(ranges[1]).toEqual({ offset: 1100 + RANGE, length: RANGE });
    const end = ranges.at(-1)!;
    expect(end.offset + end.length).toBe(1000 + 600 * 1024);
    expect(ranges.every((range) => range.length <= RANGE)).toBe(true);
  });

  it('joins the bytes before decoding, so a character cut by a range reads whole', async () => {
    // A two-byte character straddles the first range's end.
    const text = 'a'.repeat(RANGE - 1) + 'é' + 'z'.repeat(10);
    const bytes = encoder.encode(text);
    const served = host(bytes, 0);
    const read = await readPart(
      { type: TOOL, offset: 0, length: bytes.length, shown: 0, text: '' },
      served.fetch,
      new AbortController().signal,
    );
    expect(read.text).toBe(text);
    expect(read.capped).toBe(false);
    expect(served.asked).toHaveLength(2);
  });

  it('starts each next range where the last was asked to end, not where its reply ended', async () => {
    const bytes = encoder.encode('x'.repeat(RANGE * 2 + 50));
    const served = host(bytes, 500, 3, 'prose');
    await readPart(
      { type: 'prose', offset: 500, length: bytes.length, shown: 0, text: '' },
      served.fetch,
      new AbortController().signal,
    );
    expect(served.asked.map((range) => range.offset)).toEqual([500, 500 + RANGE, 500 + 2 * RANGE]);
  });

  it('refuses a range that lies in another kind of part: the chat file was rewritten', async () => {
    const bytes = encoder.encode('z'.repeat(RANGE * 3));
    // The page was read from one version; an import has since rewritten the chat.
    const served = host(bytes, 0, 0, 'prose');
    const reading = readPart(
      { type: TOOL, offset: 0, length: bytes.length, shown: 0, text: 'head' },
      served.fetch,
      new AbortController().signal,
    );
    await expect(reading).rejects.toBeInstanceOf(PartChangedError);
    expect(served.asked).toHaveLength(1);
    expect(archiveErrorSentence(new PartChangedError())).toMatch(/changed/);
  });

  it('stops at the named cap and says how much it read', async () => {
    const length = 200 * 1024 * 1024;
    const asked: Range[] = [];
    const read = await readPart(
      { type: TOOL, offset: 0, length, shown: 64 * 1024, text: 'head' },
      async (range) => {
        asked.push(range);
        return reply(new Uint8Array(range.length).fill(0x61));
      },
      new AbortController().signal,
    );
    expect(read.capped).toBe(true);
    expect(read.read).toBe(PART_DOM_BYTES);
    expect(asked.at(-1)!.offset + asked.at(-1)!.length).toBe(PART_DOM_BYTES);
    expect(read.text.startsWith('head')).toBe(true);
  });

  it('caps prose, which renders as Markdown, far lower than plain parts', async () => {
    expect(PROSE_DOM_BYTES).toBeLessThan(PART_DOM_BYTES);
    expect(domCap('prose')).toBe(PROSE_DOM_BYTES);
    for (const type of ['thinking', 'tool-call', 'tool-result', 'attachment', 'unknown'] as const) {
      expect(domCap(type)).toBe(PART_DOM_BYTES);
    }
    const asked: Range[] = [];
    const read = await readPart(
      { type: 'prose', offset: 0, length: 200 * 1024 * 1024, shown: 64 * 1024, text: 'head' },
      async (range) => {
        asked.push(range);
        return reply(new Uint8Array(range.length).fill(0x61), 'prose');
      },
      new AbortController().signal,
    );
    expect(read.capped).toBe(true);
    expect(read.read).toBe(PROSE_DOM_BYTES);
    expect(asked.at(-1)!.offset + asked.at(-1)!.length).toBe(PROSE_DOM_BYTES);
  });

  it('drops a character the cap cuts, never showing half of it', async () => {
    const shown = 64 * 1024;
    const euro = [0xe2, 0x82, 0xac];
    const read = await readPart(
      { type: TOOL, offset: 0, length: 200 * 1024 * 1024, shown, text: 'head' },
      async (range) => {
        const bytes = new Uint8Array(range.length);
        for (let i = 0; i < range.length; i += 1) bytes[i] = euro[(range.offset + i - shown) % 3]!;
        return reply(bytes);
      },
      new AbortController().signal,
    );
    // (8 MiB - 64 KiB) is one byte past a whole number of three-byte characters.
    expect((PART_DOM_BYTES - shown) % 3).toBe(1);
    expect(read.capped).toBe(true);
    expect(read.text.includes('�')).toBe(false);
    expect(read.text.length).toBe(4 + Math.floor((PART_DOM_BYTES - shown) / 3));
    expect(read.text.endsWith('€')).toBe(true);
  });

  it('stops asking once cancelled', async () => {
    const controller = new AbortController();
    const bytes = encoder.encode('y'.repeat(RANGE * 4));
    let calls = 0;
    const reading = readPart(
      { type: TOOL, offset: 0, length: bytes.length, shown: 0, text: '' },
      async (range, signal) => {
        calls += 1;
        if (calls === 2) controller.abort();
        signal.throwIfAborted();
        return reply(bytes.slice(range.offset, range.offset + range.length));
      },
      controller.signal,
    );
    await expect(reading).rejects.toThrow();
    expect(calls).toBe(2);
  });
});

describe('prose pieces', () => {
  it('splits long prose at blank lines into pieces that join back to the text', () => {
    const paragraph = (n: number) => `Paragraph ${n} with **bold** text.\n- a point\n\n`;
    const text = Array.from({ length: 4000 }, (_, n) => paragraph(n)).join('');
    const pieces = splitProse(text);
    expect(pieces.join('')).toBe(text);
    expect(pieces.length).toBeGreaterThan(5);
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.length).toBeGreaterThanOrEqual(PROSE_PIECE_CHARS);
      expect(piece.length).toBeLessThan(PROSE_PIECE_CHARS + 200);
      expect(piece.endsWith('\n\n')).toBe(true);
    }
  });

  it('never cuts inside a fenced block, even one longer than a piece', () => {
    const code = Array.from({ length: 3000 }, (_, n) => `line ${n}\n\n`).join('');
    const text = `Before.\n\n${'x '.repeat(9000)}\n\n\`\`\`ts\n${code}\`\`\`\n\nAfter.\n`;
    const pieces = splitProse(text);
    expect(pieces.join('')).toBe(text);
    // Every piece holds an even number of fence lines: none opens without closing.
    for (const piece of pieces) {
      expect((piece.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
  });

  it('leaves short prose whole', () => {
    expect(splitProse('Short.')).toEqual(['Short.']);
  });
});

describe('line runs of a long plain block', () => {
  it('cuts at line ends into bounded runs that join back exactly', () => {
    const text = Array.from({ length: 1000 }, (_, n) => `log line ${n}\n`).join('') + 'no newline';
    const runs = lineRuns(text);
    expect(runs.map((run) => run.text).join('')).toBe(text);
    expect(runs.map((run) => run.lines)).toEqual([RUN_LINES, RUN_LINES, 201]);
    expect(runs.slice(0, -1).every((run) => run.text.endsWith('\n'))).toBe(true);
    expect(lineRuns('')).toEqual([]);
  });
});

describe('hostile archive prose', () => {
  it('renders no image, script, frame, handler or script link', () => {
    const source = [
      '<img src="https://evil.example/pixel.png">',
      '![tracker](https://evil.example/md.png)',
      '<script>window.__hostile = 1</script>',
      '<a href="#" onclick="window.__hostile = 2">x</a>',
      '[run](javascript:window.__hostile=3)',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<p onmouseover="window.__hostile = 4">hover</p>',
    ].join('\n\n');
    const html = chatMarkdownToHtml(source, 'archive');
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<iframe\b/i);
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+=/i);
    expect(html).not.toMatch(/href="javascript:/i);
    // Escaped text may say src=, but no element carries one.
    expect(html).not.toMatch(/<[a-z][^>]*\ssrc=/i);
  });

  it('keeps diagrams and formulas as their source, drawn by nothing', () => {
    const source = [
      '```mermaid',
      'graph TD',
      '  A-->B',
      '  click A href "javascript:window.__hostile=5"',
      '```',
      '',
      '```math',
      '\\href{javascript:alert(1)}{x}',
      '```',
      '',
      'Inline $\\frac{1}{2}$ and display $$x^2$$ stay text.',
    ].join('\n');
    const html = chatMarkdownToHtml(source, 'archive', { plain: true });
    // No Mermaid host for renderMermaidDiagrams to find, and no KaTeX output.
    expect(html).not.toContain('data-puddle-mermaid');
    expect(html).not.toMatch(/class="[^"]*katex/);
    expect(html).not.toMatch(/<svg\b|<math\b/i);
    // Each fence is an ordinary code block the viewer shows as code.
    expect(html).toMatch(/<pre><code class="language-mermaid">graph TD/);
    expect(html).toMatch(/<pre><code class="language-math">/);
    expect(html).toContain('$\\frac{1}{2}$');
    // The live chat still draws them.
    const live = chatMarkdownToHtml(source, 'live');
    expect(live).toContain('data-puddle-mermaid');
    expect(live).toMatch(/katex/);
  });
});
