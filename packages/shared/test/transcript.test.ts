import { describe, expect, it } from 'vitest';
import {
  TRANSCRIPT_ENTRY_KINDS,
  TRANSCRIPT_LIMITS,
  TRANSCRIPT_PAGE_LIMITS,
  TRANSCRIPT_TAIL_LIMITS,
  transcriptCursorSchema,
  transcriptEntrySchema,
  transcriptPageQuerySchema,
  transcriptPageSchema,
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
  recap: { ...common, kind: 'recap', text: 'Synthetic recap of where things stood.', cut: false },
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

  it('keeps the optional result gap of fork 58 and parses an entry from an older host without it', () => {
    for (const gap of [true, false]) {
      const entry = { ...fixtures.tool_result, tail: 'end', gap };
      expect(transcriptEntrySchema.parse(entry)).toEqual(entry);
    }
    expect(transcriptEntrySchema.parse(fixtures.tool_result)).not.toHaveProperty('gap');
    expect(transcriptEntrySchema.safeParse({ ...fixtures.tool_result, gap: 'yes' }).success).toBe(
      false,
    );
  });

  it('keeps the optional command and summary cut flags of fork 58', () => {
    const command = { ...fixtures.command, output_head: 'out', output_cut: true };
    expect(transcriptEntrySchema.parse(command)).toEqual(command);
    const summary = { ...fixtures.marker, marker: 'compact_summary', detail_cut: false };
    expect(transcriptEntrySchema.parse(summary)).toEqual(summary);
    expect(transcriptEntrySchema.parse(fixtures.command)).not.toHaveProperty('output_cut');
    expect(transcriptEntrySchema.parse(fixtures.marker)).not.toHaveProperty('detail_cut');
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

describe('the model of a usage limit (fork protocol 81)', () => {
  const lastError = {
    error: 'rate_limit',
    resets_at: null,
    at: '2026-12-11T10:00:00.000Z',
    limit_model: 'Fable',
  };

  it('keeps the model on an error entry and on the tail', () => {
    const entry = { ...fixtures.error, limit_model: 'Fable' };
    expect(transcriptEntrySchema.parse(entry)).toMatchObject({ limit_model: 'Fable' });
    expect(transcriptEntrySchema.parse(fixtures.error)).not.toHaveProperty('limit_model');
    const tail = { last_kind: 'error', last_at: null, open_tools: [], last_error: lastError };
    expect(transcriptTailSchema.parse(tail).last_error).toEqual(lastError);
  });

  it('refuses a model name that is empty, too long or not a plain name', () => {
    for (const limit_model of ['', 'F'.repeat(TRANSCRIPT_LIMITS.limitModelChars + 1), 'a<b>'])
      expect(transcriptEntrySchema.safeParse({ ...fixtures.error, limit_model }).success).toBe(
        false,
      );
  });

  it('is stripped by the tail shape an older client has', () => {
    const older = transcriptTailSchema.shape.last_error.unwrap().omit({ limit_model: true });
    expect(older.parse(lastError)).toEqual({
      error: 'rate_limit',
      resets_at: null,
      at: '2026-12-11T10:00:00.000Z',
    });
  });
});

describe('transcript page (fork protocol 55)', () => {
  const page = {
    agent_session_ref: '00000000-0000-4000-8000-0000000000c5',
    checked_version: null,
    newer_versions: ['2.1.303'],
    entries: [fixtures.message, fixtures.tool_call, fixtures.tool_result],
    older: 'eyJ2IjoxfQ',
    newer: 'eyJ2IjoyfQ',
    pending: false,
    leaf: 'u-1',
    chain: ['u-0', 'u-1'],
    hidden: 3,
    hidden_types: { 'frame-link': 2, 'record:cut': 1 },
    events: [
      { id: 1, at: '2026-12-06T09:00:00.000Z', marker: 'switched_from', cause: 'clear' },
      { id: 2, at: '2026-12-06T09:30:00.000Z', marker: 'account_switch', from: 'work', to: null },
      { id: 3, at: '2026-12-06T09:45:00.000Z', marker: 'resumed' },
    ],
    tail: { last_kind: 'tool_result', last_at: null, open_tools: [], last_error: null },
    conflict_copies: ['home', 'home-2'],
    conflict_copies_truncated: false,
    rebranch: false,
  };

  it('parses a full page and a pending one', () => {
    expect(transcriptPageSchema.parse(page)).toEqual(page);
    const pending = {
      ...page,
      entries: [],
      older: null,
      newer: null,
      pending: true,
      leaf: null,
      chain: [],
      events: [],
      tail: null,
      conflict_copies: [],
    };
    expect(transcriptPageSchema.parse(pending)).toEqual(pending);
  });

  it('takes the recap kind of fork 119 within the notice bound, never empty', () => {
    const cut = {
      ...fixtures.recap,
      text: 'x'.repeat(TRANSCRIPT_LIMITS.noticeTextBytes),
      cut: true,
    };
    expect(transcriptEntrySchema.parse(cut)).toEqual(cut);
    const refused = (value: unknown) => !transcriptEntrySchema.safeParse(value).success;
    expect(
      refused({ ...fixtures.recap, text: 'x'.repeat(TRANSCRIPT_LIMITS.noticeTextBytes + 1) }),
    ).toBe(true);
    expect(refused({ ...fixtures.recap, text: '' })).toBe(true);
    expect(refused({ ...fixtures.recap, cut: undefined })).toBe(true);
  });

  it('degrades an entry of an unknown kind instead of failing the page', () => {
    const parsed = transcriptPageSchema.parse({
      ...page,
      entries: [{ ...common, kind: 'poll', bytes: 3 }],
    });
    expect(parsed.entries).toEqual([{ ...common, kind: 'unknown', type: 'poll', bytes: 3 }]);
  });

  it('refuses a page over its bounds', () => {
    const L = TRANSCRIPT_PAGE_LIMITS;
    const refused = (value: unknown) => !transcriptPageSchema.safeParse(value).success;
    const many = <T>(count: number, make: (index: number) => T) =>
      Array.from({ length: count }, (_, index) => make(index));
    expect(refused({ ...page, entries: many(L.entries + 1, () => fixtures.notice) })).toBe(true);
    expect(refused({ ...page, chain: many(L.chain + 1, (i) => `u-${i}`) })).toBe(true);
    expect(refused({ ...page, newer_versions: many(L.newerVersions + 1, (i) => `2.${i}`) })).toBe(
      true,
    );
    expect(refused({ ...page, events: many(L.events + 1, () => page.events[2]) })).toBe(true);
    expect(refused({ ...page, conflict_copies: many(L.conflictCopies + 1, (i) => `c${i}`) })).toBe(
      true,
    );
    const types = Object.fromEntries(many(L.hiddenTypes + 2, (i) => [`type-${i}`, 1]));
    expect(refused({ ...page, hidden_types: types })).toBe(true);
    expect(refused({ ...page, hidden_types: { ['t'.repeat(65)]: 1 } })).toBe(true);
    expect(refused({ ...page, hidden_types: { 'frame-link': -1 } })).toBe(true);
    expect(refused({ ...page, conflict_copies: [''] })).toBe(true);
    expect(refused({ ...page, conflict_copies: ['bad\u0001label'] })).toBe(true);
    expect(refused({ ...page, conflict_copies: ['l'.repeat(L.conflictLabelChars + 1)] })).toBe(
      true,
    );
    expect(refused({ ...page, agent_session_ref: 'r'.repeat(L.refChars + 1) })).toBe(true);
    expect(refused({ ...page, older: 'not a cursor' })).toBe(true);
  });

  it('accepts conflict copy labels in any adapter form within the generic bound', () => {
    const L = TRANSCRIPT_PAGE_LIMITS;
    for (const label of [
      'a label with spaces',
      'rollout~home-1234567',
      'l'.repeat(L.conflictLabelChars),
    ])
      expect(transcriptPageSchema.safeParse({ ...page, conflict_copies: [label] }).success).toBe(
        true,
      );
  });

  it('refuses events that carry ids or an unknown marker', () => {
    const refused = (event: unknown) =>
      !transcriptPageSchema.safeParse({ ...page, events: [event] }).success;
    expect(refused({ id: 4, at: page.events[0]!.at, marker: 'deleted' })).toBe(true);
    expect(refused({ ...page.events[0], cause: 'rewind' })).toBe(true);
    expect(refused({ ...page.events[1], from: 'f'.repeat(65) })).toBe(true);
    // Account ids never travel: the schema keeps only the labels.
    const parsed = transcriptPageSchema.parse({
      ...page,
      events: [{ ...page.events[1], from_account: 7, to_account: 8 }],
    });
    expect(parsed.events[0]).toEqual(page.events[1]);
  });

  it('accepts a query with one cursor and a limit, and nothing else', () => {
    const parse = (value: unknown) => transcriptPageQuerySchema.safeParse(value);
    expect(parse({}).data).toEqual({});
    expect(parse({ before: 'eyJ2IjoxfQ', limit: '200' }).data).toEqual({
      before: 'eyJ2IjoxfQ',
      limit: 200,
    });
    expect(parse({ after: 'eyJ2IjoxfQ', limit: '1' }).data).toEqual({
      after: 'eyJ2IjoxfQ',
      limit: 1,
    });
    for (const value of [
      { limit: '0' },
      { limit: '201' },
      { limit: '1.5' },
      { limit: '05' },
      { limit: ' 5' },
      { before: 'a', after: 'b' },
      { before: 'a+b' },
      { agent: '' },
      { agent: '../x' },
      { agent: 'AB12' },
      { agent: 'a'.repeat(65) },
      { agent: 'ab12.jsonl' },
      { order: 'asc' },
    ])
      expect(parse(value).success, JSON.stringify(value)).toBe(false);
    // fork 59: a subagent's own conversation, by its lowercase hex id.
    expect(parse({ agent: 'ab12', before: 'eyJ2IjoxfQ' }).data).toEqual({
      agent: 'ab12',
      before: 'eyJ2IjoxfQ',
    });
    expect(parse({ agent: 'f'.repeat(64) }).success).toBe(true);
  });
});
