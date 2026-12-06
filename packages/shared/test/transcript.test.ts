import { describe, expect, it } from 'vitest';
import {
  TRANSCRIPT_ENTRY_KINDS,
  TRANSCRIPT_LIMITS,
  TRANSCRIPT_TAIL_LIMITS,
  transcriptCursorSchema,
  transcriptEntrySchema,
  transcriptTailSchema,
} from '../src/index.js';

/**
 * Chat transcript entries (SPEC §5): one fixture per kind parses, every string
 * has a bound, and a kind this build does not know degrades to `unknown`.
 * The fixtures are synthetic.
 */

const common = {
  id: 'u-1',
  cursor: 'eyJ2IjoxfQ',
  uuid: 'u-1',
  parent: 'u-0',
  at: '2026-12-06T10:00:00.000Z',
  version: '2.1.303',
  branch: null,
};

const fixtures = {
  message: {
    ...common,
    kind: 'message',
    role: 'assistant',
    parts: [
      { type: 'thinking', text: null, bytes: 0, cut: false },
      { type: 'text', text: 'Hello', bytes: 5, cut: false },
      { type: 'image', media_type: 'image/png', bytes: 120 },
    ],
    message_id: 'msg_1',
    model: 'claude-model',
    stop_reason: 'end_turn',
    thinking_ms: 1200,
  },
  tool_call: {
    ...common,
    kind: 'tool_call',
    tool_id: 'toolu_1',
    name: 'Agent',
    summary: 'look around',
    input_preview: '{"description":"look around"}',
    input_bytes: 29,
    input_sha256: 'a'.repeat(64),
    subagent: { agent_id: null },
    message_id: 'msg_1',
  },
  tool_result: {
    ...common,
    kind: 'tool_result',
    tool_id: 'toolu_1',
    is_error: false,
    head: 'done',
    tail: '',
    cut: false,
    total_bytes: 4,
    images: 0,
    references: ['Read'],
    documents: { count: 1, media_types: ['application/pdf'] },
    unknown_items: 0,
    interrupted: false,
    agent_id: 'ab12',
  },
  command: {
    ...common,
    kind: 'command',
    name: '/cost',
    args: null,
    output_head: null,
  },
  marker: { ...common, kind: 'marker', marker: 'compaction', detail: 'auto' },
  error: {
    ...common,
    kind: 'error',
    error: 'rate_limit',
    status: 429,
    message_head: 'limit',
    resets_at: '2026-12-06T14:00:00.000Z',
    limit_type: 'five_hour',
    retry: null,
  },
  notice: { ...common, kind: 'notice', notice: 'queued', text_head: 'later' },
  unknown: { ...common, kind: 'unknown', type: 'new-type', bytes: 42 },
  oversized: { ...common, kind: 'oversized', bytes: 9 * 1024 * 1024 },
} satisfies Record<(typeof TRANSCRIPT_ENTRY_KINDS)[number], unknown>;

describe('transcriptEntrySchema', () => {
  it('parses one fixture of every kind unchanged', () => {
    for (const kind of TRANSCRIPT_ENTRY_KINDS) {
      expect(transcriptEntrySchema.parse(fixtures[kind]), kind).toEqual(fixtures[kind]);
    }
  });

  it('keeps fields a newer daemon adds to a known kind out of the parsed entry', () => {
    const parsed = transcriptEntrySchema.parse({ ...fixtures.notice, later_field: 1 });
    expect(parsed).toEqual(fixtures.notice);
  });

  it('refuses strings over their bound', () => {
    const over = (max: number) => 'x'.repeat(max + 1);
    const part = (type: string, max: number) => ({ type, text: over(max), bytes: 1, cut: true });
    const cases: unknown[] = [
      { ...fixtures.message, parts: [part('text', TRANSCRIPT_LIMITS.textBytes)] },
      { ...fixtures.message, parts: [part('thinking', TRANSCRIPT_LIMITS.thinkingBytes)] },
      { ...fixtures.tool_call, input_preview: over(TRANSCRIPT_LIMITS.inputPreviewBytes) },
      { ...fixtures.tool_call, summary: over(TRANSCRIPT_LIMITS.summaryChars) },
      { ...fixtures.tool_result, head: over(TRANSCRIPT_LIMITS.resultHeadBytes) },
      { ...fixtures.tool_result, tail: over(TRANSCRIPT_LIMITS.resultTailBytes) },
      { ...fixtures.tool_result, references: [over(TRANSCRIPT_LIMITS.referenceChars)] },
      { ...fixtures.command, args: over(TRANSCRIPT_LIMITS.commandArgsBytes) },
      { ...fixtures.command, output_head: over(TRANSCRIPT_LIMITS.commandOutputBytes) },
      { ...fixtures.marker, detail: over(TRANSCRIPT_LIMITS.markerDetailBytes) },
      { ...fixtures.error, message_head: over(TRANSCRIPT_LIMITS.errorMessageBytes) },
      { ...fixtures.notice, text_head: over(TRANSCRIPT_LIMITS.noticeTextBytes) },
      { ...fixtures.unknown, type: over(TRANSCRIPT_LIMITS.typeChars) },
      { ...fixtures.notice, id: over(TRANSCRIPT_LIMITS.idChars) },
      { ...fixtures.notice, cursor: 'a'.repeat(TRANSCRIPT_LIMITS.cursorChars + 1) },
    ];
    for (const entry of cases) expect(transcriptEntrySchema.safeParse(entry).success).toBe(false);
  });

  it('refuses a malformed digest, agent id or cursor', () => {
    const refused = (entry: unknown) => !transcriptEntrySchema.safeParse(entry).success;
    expect(refused({ ...fixtures.tool_call, input_sha256: 'A'.repeat(64) })).toBe(true);
    expect(refused({ ...fixtures.tool_result, agent_id: '../x' })).toBe(true);
    expect(transcriptCursorSchema.safeParse('a+b/c=').success).toBe(false);
    expect(transcriptCursorSchema.safeParse('').success).toBe(false);
  });

  it('parses an unknown kind as unknown with the kind as its type', () => {
    const parsed = transcriptEntrySchema.parse({
      ...common,
      kind: 'poll',
      bytes: 7,
      question: 'x',
    });
    expect(parsed).toEqual({ ...common, kind: 'unknown', type: 'poll', bytes: 7 });
    const long = transcriptEntrySchema.parse({ ...common, kind: 'k'.repeat(200) });
    expect(long).toMatchObject({ kind: 'unknown', bytes: 0 });
    expect((long as { type: string }).type).toHaveLength(TRANSCRIPT_LIMITS.typeChars);
  });

  it('still refuses an unknown kind with broken common fields', () => {
    const parse = (entry: unknown) => transcriptEntrySchema.safeParse(entry);
    expect(parse({ ...common, cursor: '', kind: 'poll' }).success).toBe(false);
    expect(parse({ ...common, kind: 'poll', bytes: -1 }).data).toMatchObject({ bytes: 0 });
  });
});

describe('transcript tail', () => {
  const tool = { tool_id: 'toolu_1', name: 'Bash', at: '2026-12-06T10:00:00.000Z' };
  const tail = {
    last_kind: 'tool_call',
    last_at: '2026-12-06T10:00:00.000Z',
    open_tools: [tool],
    last_error: { error: 'rate_limit', resets_at: '2026-12-06T15:00:00.000Z', at: null },
  };

  it('parses a tail and an empty one', () => {
    expect(transcriptTailSchema.parse(tail)).toEqual(tail);
    const empty = { last_kind: null, last_at: null, open_tools: [], last_error: null };
    expect(transcriptTailSchema.parse(empty)).toEqual(empty);
  });

  it('refuses too many open tools, an unknown kind and an unknown error', () => {
    const parse = (value: unknown) => transcriptTailSchema.safeParse(value).success;
    const many = Array.from({ length: TRANSCRIPT_TAIL_LIMITS.openTools + 1 }, () => tool);
    expect(parse({ ...tail, open_tools: many })).toBe(false);
    expect(parse({ ...tail, last_kind: 'poll' })).toBe(false);
    expect(parse({ ...tail, last_error: { ...tail.last_error, error: 'quota' } })).toBe(false);
    expect(parse({ ...tail, open_tools: [{ ...tool, name: 'n'.repeat(129) }] })).toBe(false);
  });
});
