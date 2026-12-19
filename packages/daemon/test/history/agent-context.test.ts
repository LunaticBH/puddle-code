/**
 * The agent context reply (memory and history M12b), pure over the pages a
 * context call reads: grouping, the anchor and its hit, the counts either
 * side, `left_out`, the shared text budget and the archive's prose rules.
 */
import {
  AGENT_HISTORY_LIMITS,
  agentHistoryContextResponseSchema,
  type HistoryArchivePage,
  type TranscriptEntry,
} from '@puddle/shared';
import { describe, expect, it } from 'vitest';
import {
  agentContextReply,
  escapedBytes,
  type ArchiveContextPages,
  type ChatContextPages,
} from '../../src/history/agent/context.js';

const PROFILE = '0123456789';
const HIT = '1a2b3c4d-0000-4000-8000-00000000000a';
const uuid = (n: number) => `1a2b3c4d-0000-4000-8000-${String(n).padStart(12, '0')}`;

let serial = 0;

function message(
  role: 'user' | 'assistant',
  text: string | null,
  options: {
    uuid?: string;
    id?: string | null;
    branch?: boolean | null;
    thinking?: boolean;
    cut?: boolean;
  } = {},
): TranscriptEntry {
  serial += 1;
  const parts: unknown[] = [];
  if (options.thinking)
    parts.push({ type: 'thinking', text: 'secret thought', bytes: 14, cut: false });
  if (text !== null)
    parts.push({ type: 'text', text, bytes: Buffer.byteLength(text), cut: options.cut ?? false });
  return {
    kind: 'message',
    id: `e${serial}`,
    cursor: `c${serial}`,
    uuid: options.uuid ?? uuid(serial),
    parent: null,
    at: '2026-12-01T10:00:00.000Z',
    version: null,
    branch: options.branch ?? false,
    role,
    parts,
    message_id: options.id ?? null,
    model: null,
    stop_reason: null,
    thinking_ms: null,
  } as unknown as TranscriptEntry;
}

function tool(): TranscriptEntry {
  serial += 1;
  return {
    kind: 'tool_call',
    id: `t${serial}`,
    cursor: `c${serial}`,
    uuid: uuid(serial),
    parent: null,
    at: null,
    version: null,
    branch: false,
    name: 'Bash',
    input: 'rm -rf secret-tool-input',
  } as unknown as TranscriptEntry;
}

function command(): TranscriptEntry {
  serial += 1;
  return {
    kind: 'command',
    id: `k${serial}`,
    cursor: `c${serial}`,
    uuid: uuid(serial),
    parent: null,
    at: null,
    version: null,
    branch: false,
    name: '/secret-command-name',
    args: 'secret-command-args',
    output_head: 'secret-command-output',
  } as unknown as TranscriptEntry;
}

function chat(
  earlier: TranscriptEntry[] | null,
  later: TranscriptEntry[],
  over: { older?: string | null; tail?: unknown; title?: string | null; message?: string } = {},
): ChatContextPages {
  return {
    source: 'chat',
    link: {
      kind: 'chat',
      profile: PROFILE,
      agent: 'claude-code',
      ref: 'ref',
      message: over.message ?? HIT,
    },
    title: over.title === undefined ? 'A chat' : over.title,
    earlier: earlier === null ? null : { entries: earlier, older: over.older ?? null },
    later: {
      entries: later,
      tail: (over.tail === undefined ? { last_kind: null } : over.tail) as never,
    },
  };
}

const texts = (reply: { messages: { text: string }[] }) => reply.messages.map((m) => m.text);

describe('agent context replies over chat pages (M12b)', () => {
  it('joins one response by message id, marks the hit and keeps only user and assistant text', () => {
    const reply = agentContextReply(
      chat(
        [
          message('user', 'first question'),
          message('assistant', 'part one', { id: 'm1' }),
          message('assistant', null, { id: 'm1', thinking: true }),
          tool(),
          message('assistant', 'part two', { id: 'm1' }),
        ],
        [
          message('user', 'the question', { uuid: HIT }),
          message('assistant', 'the answer', { id: 'm2' }),
          tool(),
          command(),
          message('user', 'next question'),
        ],
      ),
      4,
      5,
    );
    expect(agentHistoryContextResponseSchema.parse(reply)).toEqual(reply);
    expect(texts(reply)).toEqual([
      'first question',
      'part one\n\npart two',
      'the question',
      'the answer',
      'next question',
    ]);
    expect(reply.messages.map((m) => m.hit)).toEqual([false, false, true, false, false]);
    expect(reply.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
    ]);
    // The thinking-only record lies between the first and the last shown.
    // The tool and command entries are skipped uncounted.
    expect(reply.left_out).toBe(1);
    const body = JSON.stringify(reply);
    expect(body).not.toContain('secret thought');
    expect(body).not.toContain('secret-tool-input');
    expect(body).not.toContain('secret-command');
  });

  it('takes `before` messages before the anchor and `after` after it', () => {
    const earlier = Array.from({ length: 6 }, (_, i) => message('user', `before ${String(i)}`));
    const later = [
      message('assistant', 'anchor'),
      ...Array.from({ length: 6 }, (_, i) => message('user', `after ${String(i)}`)),
    ];
    const reply = agentContextReply(chat(earlier, later, { tail: {} }), 2, 1);
    expect(texts(reply)).toEqual(['before 4', 'before 5', 'anchor', 'after 0']);
    // The link names a record no group holds: no hit, the anchor stands.
    expect(reply.messages.some((m) => m.hit)).toBe(false);
    expect(reply.more_before).toBe(true);
    expect(reply.more_after).toBe(true);
  });

  it('counts dropped messages only between the first and the last shown', () => {
    const reply = agentContextReply(
      chat(
        [
          message('assistant', null, { thinking: true }),
          message('user', 'far away'),
          message('assistant', null, { thinking: true }),
          message('user', 'shown before'),
        ],
        [
          message('user', 'off the branch', { branch: true }),
          message('user', 'anchor', { uuid: HIT }),
          message('assistant', null, { thinking: true }),
          message('assistant', 'shown after'),
          message('assistant', null, { thinking: true }),
        ],
      ),
      1,
      1,
    );
    expect(texts(reply)).toEqual(['shown before', 'anchor', 'shown after']);
    // The off-branch record and one thinking record lie inside; the others outside.
    expect(reply.left_out).toBe(2);
    expect(JSON.stringify(reply)).not.toContain('off the branch');
  });

  it('says nothing more exists only when both pages reached their ends', () => {
    const complete = agentContextReply(
      chat([message('user', 'a')], [message('user', 'b', { uuid: HIT })], { older: null }),
      4,
      5,
    );
    expect(complete.more_before).toBe(false);
    expect(complete.more_after).toBe(false);
    const open = agentContextReply(
      chat([message('user', 'a')], [message('user', 'b', { uuid: HIT })], {
        older: 'c0',
        tail: null,
      }),
      4,
      5,
    );
    expect(open.more_before).toBe(true);
    expect(open.more_after).toBe(true);
    // With `before` 0 no earlier page was read: unsure, so true.
    const none = agentContextReply(chat(null, [message('user', 'b', { uuid: HIT })]), 0, 5);
    expect(none.more_before).toBe(true);
    expect(texts(none)).toEqual(['b']);
  });

  it('gives an empty list when no message has text', () => {
    const reply = agentContextReply(
      chat([tool()], [message('assistant', null, { thinking: true })]),
      4,
      5,
    );
    expect(reply.messages).toEqual([]);
    expect(reply.left_out).toBe(0);
  });

  it('keeps twenty 64 KiB texts within the shared budget, cut at code point boundaries', () => {
    const long = '\u{1F600}'.repeat(16 * 1024); // 64 KiB of four-byte characters
    const earlier = Array.from({ length: 9 }, () => message('user', long));
    const later = [
      message('assistant', 'short answer', { uuid: HIT }),
      message('user', 'ok'),
      ...Array.from({ length: 9 }, () => message('assistant', `"quoted"\n${long}`)),
    ];
    const reply = agentContextReply(chat(earlier, later, { older: 'c0' }), 9, 10);
    expect(reply.messages).toHaveLength(AGENT_HISTORY_LIMITS.contextMessages);
    const total = reply.messages.reduce((sum, m) => sum + escapedBytes(m.text), 0);
    expect(total).toBeLessThanOrEqual(AGENT_HISTORY_LIMITS.contextTextBytes);
    expect(total).toBeGreaterThan(AGENT_HISTORY_LIMITS.contextTextBytes - 200);
    for (const m of reply.messages) {
      // No lone surrogate: the head ends on a whole character.
      expect(m.text).toBe(new TextDecoder().decode(new TextEncoder().encode(m.text)));
    }
    const short = reply.messages.find((m) => m.hit)!;
    expect(short).toMatchObject({ text: 'short answer', cut: false });
    expect(reply.messages.find((m) => m.text === 'ok')?.cut).toBe(false);
    expect(reply.messages.filter((m) => m.cut)).toHaveLength(18);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(AGENT_HISTORY_LIMITS.replyBytes);
  });

  it('keeps a part the transcript cut marked as cut, and cuts a long title', () => {
    const reply = agentContextReply(
      chat(null, [message('user', 'head only', { uuid: HIT, cut: true })], {
        title: 'T'.repeat(250),
      }),
      0,
      5,
    );
    expect(reply.messages[0]).toMatchObject({ text: 'head only', cut: true, hit: true });
    expect(reply.title).toHaveLength(AGENT_HISTORY_LIMITS.titleChars);
    expect(reply.title_cut).toBe(true);
  });
});

function archivePage(
  numbers: number[],
  over: {
    total?: number;
    title_cut?: boolean;
    messages?: Partial<Record<number, Record<string, unknown>>>;
  } = {},
): HistoryArchivePage {
  return {
    chat: {
      uuid: '2000abcd-0000-4000-8000-000000000001',
      title: 'An archived chat',
      title_cut: over.title_cut ?? false,
      created: null,
      updated: null,
      messages: over.total ?? 50,
      artifacts: 0,
      account: null,
      archive_format: 1,
      entries: [],
      entries_cut: false,
    },
    total: over.total ?? 50,
    first: numbers[0] ?? null,
    last: numbers.at(-1) ?? null,
    messages: numbers.map((number) => {
      const text = `message ${String(number)}`;
      return {
        number,
        sender: number % 2 === 1 ? 'human' : 'assistant',
        time: '2025-01-01T00:00:00Z',
        uuid: null,
        first_part: 0,
        parts: [
          { type: 'prose', name: null, text, offset: 0, length: text.length, shown: text.length },
          {
            type: 'tool-call',
            name: 'search',
            text: 'tool input never shown',
            offset: 0,
            length: 22,
            shown: 22,
          },
        ],
        rest: null,
        ...over.messages?.[number],
      };
    }) as HistoryArchivePage['messages'],
  };
}

function archive(
  earlier: HistoryArchivePage | null,
  later: HistoryArchivePage,
  message: number | null,
): ArchiveContextPages {
  return {
    source: 'archive',
    link: { kind: 'archive', profile: PROFILE, uuid: later.chat.uuid, message },
    earlier,
    later,
  };
}

describe('agent context replies over archive pages (M12b)', () => {
  it('shows prose only, anchors on the linked number and counts messages with none', () => {
    const later = archivePage([20, 21, 22, 23], {
      messages: {
        21: {
          parts: [
            { type: 'tool-call', name: 'x', text: 'only a tool', offset: 0, length: 11, shown: 11 },
          ],
        },
      },
    });
    const reply = agentContextReply(archive(archivePage([17, 18, 19]), later, 20), 2, 2);
    expect(agentHistoryContextResponseSchema.parse(reply)).toEqual(reply);
    expect(texts(reply)).toEqual([
      'message 18',
      'message 19',
      'message 20',
      'message 22',
      'message 23',
    ]);
    expect(reply.messages.map((m) => m.role)).toEqual([
      'assistant',
      'user',
      'assistant',
      'assistant',
      'user',
    ]);
    expect(reply.messages.map((m) => m.hit)).toEqual([false, false, true, false, false]);
    expect(reply.left_out).toBe(1);
    expect(reply.more_before).toBe(true);
    expect(reply.more_after).toBe(true);
    expect(JSON.stringify(reply)).not.toContain('tool input never shown');
    expect(JSON.stringify(reply)).not.toContain('only a tool');
  });

  it('starts at message 1 with no hit when the link names no message', () => {
    const reply = agentContextReply(
      archive(null, archivePage([1, 2, 3], { total: 3 }), null),
      4,
      1,
    );
    expect(texts(reply)).toEqual(['message 1', 'message 2']);
    expect(reply.messages.some((m) => m.hit)).toBe(false);
    expect(reply.more_before).toBe(false);
    expect(reply.more_after).toBe(true);
    const whole = agentContextReply(
      archive(null, archivePage([1, 2, 3], { total: 3 }), null),
      4,
      5,
    );
    expect(whole.more_after).toBe(false);
  });

  it('marks a part shown only in part, or a message with more parts, as cut', () => {
    const later = archivePage([5, 6], {
      total: 6,
      messages: {
        5: {
          parts: [{ type: 'prose', name: null, text: 'head', offset: 0, length: 900, shown: 4 }],
        },
        6: { rest: { offset: 10, length: 50, part: 1 } },
      },
    });
    const reply = agentContextReply(archive(null, later, 5), 0, 5);
    expect(reply.messages.map((m) => m.cut)).toEqual([true, true]);
  });

  it('carries the archive title being cut', () => {
    const reply = agentContextReply(
      archive(null, archivePage([1], { total: 1, title_cut: true }), 1),
      0,
      0,
    );
    expect(reply.title).toBe('An archived chat');
    expect(reply.title_cut).toBe(true);
  });
});
