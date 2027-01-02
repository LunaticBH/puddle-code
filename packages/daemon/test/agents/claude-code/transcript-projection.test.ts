import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcriptEntrySchema, type TranscriptEntry } from '@puddle/shared';
import { Cut } from '../../../src/sessions/transcript/bounded-json.js';
import { readLines, type TranscriptLine } from '../../../src/sessions/transcript/lines.js';
import { projectClaudeLine } from '../../../src/agents/claude-code/transcript/project.js';
import {
  CLAUDE_HIDDEN_SYSTEM_SUBTYPES,
  CLAUDE_HOUSEKEEPING_TYPES,
  claudeChainLink,
  claudeSkipType,
} from '../../../src/agents/claude-code/transcript/records.js';
import {
  CLAUDE_TRANSCRIPT_CHECKED,
  isUncheckedClaudeVersion,
} from '../../../src/agents/claude-code/transcript/version.js';
import {
  sortedKeyJson,
  sortedKeySha256,
} from '../../../src/agents/claude-code/sorted-key-sha256.js';
import {
  ClaudeTranscriptBuilder,
  imageBlock,
  textBlock,
  thinkingBlock,
  toolResultBlock,
  toolUseBlock,
  type ClaudeRecord,
} from '../../helpers/claude-transcript.js';

/**
 * Claude transcript projection (roadmap chat-mode 3.2, package C3): one bounded
 * record becomes zero or more typed entries. Every case uses synthetic records
 * from the fixture helper, and every projected entry must parse with the
 * shared schema. Values that must never leave the daemon carry marker words,
 * and no marker may appear in any projection.
 */

const CURSOR = 'c0';
const FORBIDDEN = [
  'SECRET_CWD',
  'SECRET_BRANCH',
  'SECRET_REQUEST',
  'SECRET_SIGNATURE',
  'SECRET_ACCOUNT',
  'SECRET_IMAGE_DATA',
  'SECRET_DOCUMENT',
  'SECRET_TOOL_USE_RESULT',
];

function jsonLine(record: ClaudeRecord, offset = 0): TranscriptLine {
  const text = JSON.stringify(record);
  const bytes = Buffer.byteLength(text);
  return {
    kind: 'record',
    parse: 'json',
    type: typeof record.type === 'string' ? record.type : null,
    truncated: false,
    omitted: false,
    value: JSON.parse(text),
    offset,
    end: offset + bytes + 1,
    bytes,
  };
}

function checked(line: TranscriptLine) {
  const projection = projectClaudeLine(line, CURSOR);
  for (const entry of projection.entries) {
    expect(transcriptEntrySchema.parse(entry)).toEqual(entry);
  }
  const text = JSON.stringify(projection);
  for (const marker of FORBIDDEN) expect(text).not.toContain(marker);
  return projection;
}

const project = (record: ClaudeRecord) => checked(jsonLine(record));
const only = (record: ClaudeRecord): TranscriptEntry => {
  const { entries, hidden } = project(record);
  expect(hidden).toEqual([]);
  expect(entries).toHaveLength(1);
  return entries[0]!;
};

/** Every conversation record carries values that must never be projected. */
const secrets = { cwd: 'SECRET_CWD', gitBranch: 'SECRET_BRANCH', requestId: 'SECRET_REQUEST' };

let t: ClaudeTranscriptBuilder;
let dir: string;
beforeEach(async () => {
  t = new ClaudeTranscriptBuilder();
  dir = await mkdtemp(join(tmpdir(), 'puddle-projection-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('messages', () => {
  it('projects a user string with the common fields', () => {
    const record = t.user('Synthetic question?', { extra: secrets });
    expect(only(record)).toEqual({
      id: record.uuid,
      cursor: CURSOR,
      uuid: record.uuid,
      parent: null,
      at: record.timestamp,
      version: '2.1.303',
      branch: null,
      kind: 'message',
      role: 'user',
      parts: [{ type: 'text', text: 'Synthetic question?', bytes: 19, cut: false }],
      message_id: null,
      model: null,
      stop_reason: null,
      thinking_ms: null,
    });
  });

  it('projects a user text block', () => {
    t.user('first');
    const record = t.user([textBlock('second block')], { extra: secrets });
    expect(only(record)).toMatchObject({
      kind: 'message',
      role: 'user',
      parent: 'uuid-000001',
      parts: [{ type: 'text', text: 'second block', cut: false }],
    });
  });

  it('projects assistant text with its message id, model, stop reason and thinking time', () => {
    const record = t.assistant([textBlock('An answer.')], {
      messageId: 'msg_A',
      model: 'claude-synthetic-1',
      stopReason: 'end_turn',
      extra: { ...secrets, thinkingDurationMs: 2300 },
    });
    expect(only(record)).toMatchObject({
      kind: 'message',
      role: 'assistant',
      parts: [{ type: 'text', text: 'An answer.', bytes: 10, cut: false }],
      message_id: 'msg_A',
      model: 'claude-synthetic-1',
      stop_reason: 'end_turn',
      thinking_ms: 2300,
    });
  });

  it('projects thinking with text, and with only a signature as null text', () => {
    const withText = only(
      t.assistant([thinkingBlock('Weighing it up.', 'SECRET_SIGNATURE')], { extra: secrets }),
    );
    expect(withText).toMatchObject({
      parts: [{ type: 'thinking', text: 'Weighing it up.', bytes: 15, cut: false }],
    });
    const signatureOnly = only(t.assistant([thinkingBlock('', 'SECRET_SIGNATURE')]));
    expect(signatureOnly).toMatchObject({
      parts: [{ type: 'thinking', text: null, bytes: 0, cut: false }],
    });
  });

  it('projects an image as metadata without its data', () => {
    const data = `SECRET_IMAGE_DATA${'A'.repeat(83)}`;
    const entry = only(t.user([imageBlock(data, 'image/webp'), textBlock('see this')]));
    expect(entry).toMatchObject({
      kind: 'message',
      parts: [
        { type: 'image', media_type: 'image/webp', bytes: 75 },
        { type: 'text', text: 'see this' },
      ],
    });
  });

  it('cuts long text at 64 KiB on a character boundary and keeps the exact size', () => {
    const text = `${'é'.repeat(40_000)}`;
    const entry = only(t.assistant([textBlock(text)]));
    expect(entry.kind).toBe('message');
    const part = (entry as Extract<TranscriptEntry, { kind: 'message' }>).parts[0]!;
    expect(part).toMatchObject({ type: 'text', bytes: 80_000, cut: true });
    const kept = (part as { text: string }).text;
    expect(Buffer.byteLength(kept)).toBe(64 * 1024);
    expect(kept).toBe('é'.repeat(32 * 1024));
  });

  it('splits one record into a message and a call in block order with distinct ids', () => {
    const record = t.assistant([textBlock('Let me look.'), toolUseBlock('toolu_1', 'Read', {})]);
    const { entries } = project(record);
    expect(entries.map((entry) => [entry.kind, entry.id])).toEqual([
      ['message', `${record.uuid}:0`],
      ['tool_call', `${record.uuid}:1`],
    ]);
  });
});

describe('tool calls and results', () => {
  it('projects parallel calls with results in separate records and matching digests', () => {
    const inputs = [
      { command: 'ls -la\necho two', description: 'list' },
      { file_path: '/synthetic/a.txt' },
      { pattern: 'needle', path: '/synthetic' },
    ];
    const names = ['Bash', 'Read', 'Grep'];
    const calls = inputs.map((input, index) =>
      t.assistant([toolUseBlock(`toolu_${index}`, names[index]!, input)], {
        messageId: 'msg_parallel',
        stopReason: 'tool_use',
        extra: secrets,
      }),
    );
    const toolUseResult = { stdout: 'SECRET_TOOL_USE_RESULT', interrupted: false };
    const results = inputs.map((_, index) => {
      const block = toolResultBlock(`toolu_${index}`, `result ${index}`);
      return t.toolResult(block, calls[index]!.uuid as string, { extra: { toolUseResult } });
    });
    const callEntries = calls.map(only);
    expect(callEntries.map((entry) => (entry as { summary: string }).summary)).toEqual([
      'ls -la',
      '/synthetic/a.txt',
      'needle',
    ]);
    callEntries.forEach((entry, index) => {
      expect(entry).toMatchObject({
        kind: 'tool_call',
        tool_id: `toolu_${index}`,
        name: names[index],
        message_id: 'msg_parallel',
        input_sha256: sortedKeySha256(inputs[index]),
        input_bytes: Buffer.byteLength(JSON.stringify(inputs[index])),
      });
      expect(entry).not.toHaveProperty('subagent');
      expect(JSON.parse((entry as { input_preview: string }).input_preview)).toEqual(inputs[index]);
    });
    results.map(only).forEach((entry, index) => {
      expect(entry).toMatchObject({
        kind: 'tool_result',
        tool_id: `toolu_${index}`,
        parent: calls[index]!.uuid,
        is_error: false,
        head: `result ${index}`,
        tail: '',
        total_bytes: 8,
        interrupted: false,
        agent_id: null,
      });
    });
  });

  it('computes the same digest whatever the key order', () => {
    const a = { b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'é' } };
    const b = { a: { c: 'é', d: [1, { x: 1, y: 2 }] }, b: 1 };
    expect(sortedKeyJson(a)).toBe('{"a":{"c":"é","d":[1,{"x":1,"y":2}]},"b":1}');
    expect(sortedKeySha256(a)).toBe(sortedKeySha256(b));
    expect(sortedKeySha256(a)).toMatch(/^[0-9a-f]{64}$/);
    let deep: unknown = 1;
    for (let index = 0; index < 100; index += 1) deep = [deep];
    expect(sortedKeySha256(deep)).toBeNull();
  });

  it('gives a cut input a null digest and size, with a bounded preview', async () => {
    const file = join(dir, 'ref.jsonl');
    t.assistant([
      toolUseBlock('toolu_big', 'Write', { file_path: '/x', content: 'z'.repeat(200_000) }),
    ]);
    await t.write(file);
    const { lines } = await readLines(file);
    expect(lines[0]).toMatchObject({ kind: 'record', parse: 'bounded' });
    const entry = checked(lines[0]!).entries[0]!;
    expect(entry).toMatchObject({
      kind: 'tool_call',
      name: 'Write',
      summary: '/x',
      input_sha256: null,
      input_bytes: null,
    });
    const preview = (entry as { input_preview: string }).input_preview;
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(2 * 1024);
    expect(preview.startsWith('{"file_path":"/x","content":"zzz')).toBe(true);
  });

  it('projects list content with an image, a tool reference, a document and an invented item', () => {
    const record = t.toolResult(
      toolResultBlock('toolu_list', [
        textBlock('line one\r\nline two'),
        imageBlock('SECRET_IMAGE_DATA'),
        { type: 'tool_reference', tool_name: 'WebSearch' },
        {
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: 'SECRET_DOCUMENT' },
        },
        { type: 'hologram', payload: 'SECRET_DOCUMENT' },
      ]),
      null,
    );
    expect(only(record)).toMatchObject({
      kind: 'tool_result',
      tool_id: 'toolu_list',
      head: 'line one\nline two',
      total_bytes: 18,
      images: 1,
      references: ['WebSearch'],
      documents: { count: 1, media_types: ['application/pdf'] },
      unknown_items: 1,
    });
  });

  /** A text, enough image data to spend the record budget, then a text the reader drops. */
  const spendBudget = () => [
    textBlock('first'),
    ...Array.from({ length: 20 }, () => imageBlock('A'.repeat(15_000))),
    textBlock('last'),
  ];

  /** The one line of a file written from the builder's records, read by the real reader. */
  async function readOne(): Promise<TranscriptLine> {
    const file = join(dir, 'bounded.jsonl');
    await t.write(file);
    const { lines } = await readLines(file);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'record', parse: 'bounded' });
    return lines[0]!;
  }

  it('marks a list result cut when the reader left items out, with no tail', async () => {
    const items = Array.from({ length: 300 }, (_, i) => textBlock(`item ${i} ${'x'.repeat(300)}`));
    t.toolResult(toolResultBlock('toolu_many', items), null);
    const entry = checked(await readOne()).entries[0]!;
    expect(entry).toMatchObject({ kind: 'tool_result', cut: true, tail: '', gap: false });
    expect((entry as { head: string }).head.startsWith('item 0 ')).toBe(true);
  });

  it('marks a result cut when the record budget ran out before its last items', async () => {
    // Twenty 15 KB images spend the 256 KiB budget, so the last text is left out unmarked.
    t.toolResult(toolResultBlock('toolu_budget', spendBudget()), null);
    const line = await readOne();
    expect(line).toMatchObject({ omitted: true });
    expect(checked(line).entries[0]).toMatchObject({
      kind: 'tool_result',
      cut: true,
      head: 'first',
      tail: '',
    });
  });

  it('keeps a result whole when only image data was cut', async () => {
    t.toolResult(
      toolResultBlock('toolu_shot', [textBlock('done'), imageBlock('A'.repeat(100_000))]),
      null,
    );
    const line = await readOne();
    expect(line).toMatchObject({ truncated: true, omitted: false });
    expect(checked(line).entries[0]).toMatchObject({
      kind: 'tool_result',
      cut: false,
      head: 'done',
      total_bytes: 4,
      images: 1,
    });
  });

  it('marks message text cut and counts blocks the reader left out', async () => {
    t.assistant(spendBudget());
    const spent = checked(await readOne());
    const message = spent.entries.at(-1) as Extract<TranscriptEntry, { kind: 'message' }>;
    expect(message.parts.find((part) => part.type === 'text')).toMatchObject({
      text: 'first',
      cut: true,
    });
    expect(spent.hidden).toContain('record:cut');

    await rm(join(dir, 'bounded.jsonl'));
    t = new ClaudeTranscriptBuilder();
    t.user(Array.from({ length: 300 }, (_, i) => textBlock(`w${i}${'w'.repeat(300)}`)));
    const many = checked(await readOne());
    expect(many.hidden).toContain('block:cut');
  });

  it('keeps the head and tail of a long result and marks an error', () => {
    const text = `${'h'.repeat(4096)}${'m'.repeat(6000)}${'t'.repeat(1024)}`;
    const entry = only(t.toolResult(toolResultBlock('toolu_long', text, true), null));
    expect(entry).toMatchObject({
      is_error: true,
      head: 'h'.repeat(4096),
      tail: 't'.repeat(1024),
      cut: false,
      gap: true,
      total_bytes: text.length,
    });
  });

  it('says whether text was left out between the head and the tail (fork 58)', () => {
    // 200 bytes after a full head: the tail starts where the head ends.
    const meet = `${'h'.repeat(4096)}${'t'.repeat(200)}`;
    expect(only(t.toolResult(toolResultBlock('toolu_meet', meet), null))).toMatchObject({
      head: 'h'.repeat(4096),
      tail: 't'.repeat(200),
      cut: false,
      gap: false,
      total_bytes: 4296,
    });
    // Windows line endings: the size counts each \r, the head and tail show \n and meet.
    const lines = Array.from({ length: 500 }, (_, i) => `line ${String(i).padStart(3, '0')}`);
    const crlf = only(t.toolResult(toolResultBlock('toolu_crlf', lines.join('\r\n')), null));
    expect(crlf).toMatchObject({ cut: false, gap: false, total_bytes: 500 * 8 + 499 * 2 });
    const shown = crlf as Extract<TranscriptEntry, { kind: 'tool_result' }>;
    expect(shown.tail.length).toBeGreaterThan(0);
    expect(shown.head + shown.tail).toBe(lines.join('\n'));
    // A short result has no tail, and a cut one none either: neither has a gap.
    expect(only(t.toolResult(toolResultBlock('toolu_short', 'done'), null))).toMatchObject({
      tail: '',
      gap: false,
    });
  });

  it('marks an Agent call as a subagent launch and reads the agent id from its result', () => {
    const call = only(
      t.assistant([toolUseBlock('toolu_agent', 'Agent', { description: 'scout' })]),
    );
    expect(call).toMatchObject({
      kind: 'tool_call',
      summary: 'scout',
      subagent: { agent_id: null },
    });
    const task = only(t.assistant([toolUseBlock('toolu_task', 'Task', { prompt: 'go' })]));
    expect(task).toMatchObject({ subagent: { agent_id: null } });
    const result = only(
      t.toolResult(toolResultBlock('toolu_agent', 'finished'), null, {
        extra: { toolUseResult: { agentId: 'a1b2c3', content: 'SECRET_TOOL_USE_RESULT' } },
      }),
    );
    expect(result).toMatchObject({ kind: 'tool_result', agent_id: 'a1b2c3' });
    const invalid = only(
      t.toolResult(toolResultBlock('toolu_agent', 'finished'), null, {
        extra: { toolUseResult: { agentId: '../ETC' } },
      }),
    );
    expect(invalid).toMatchObject({ agent_id: null });
  });

  it('summarises PowerShell like Bash and web tools by their target', () => {
    const summary = (name: string, input: unknown) =>
      (only(t.assistant([toolUseBlock('toolu_s', name, input)])) as { summary: string | null })
        .summary;
    expect(summary('PowerShell', { command: 'Get-ChildItem C:\\x' })).toBe('Get-ChildItem C:\\x');
    expect(summary('WebFetch', { url: 'https://example.invalid/a' })).toBe(
      'https://example.invalid/a',
    );
    expect(summary('WebSearch', { query: 'synthetic' })).toBe('synthetic');
    expect(summary('mcp__server__tool', { anything: 'x' })).toBeNull();
  });
});

describe('errors', () => {
  it('projects a rate-limit row with its reset time', () => {
    const resetsAt = Date.parse('2026-12-06T14:00:00.000Z') / 1000;
    const record = t.assistant([textBlock('You have hit your limit.')], {
      stopReason: 'stop_sequence',
      extra: {
        isApiErrorMessage: true,
        error: 'rate_limit',
        apiErrorStatus: 429,
        quotaLimits: {
          status: 'rejected',
          resetsAt,
          rateLimitType: 'five_hour',
          accountUuid: 'SECRET_ACCOUNT',
        },
      },
    });
    expect(only(record)).toMatchObject({
      kind: 'error',
      error: 'rate_limit',
      status: 429,
      message_head: 'You have hit your limit.',
      resets_at: '2026-12-06T14:00:00.000Z',
      limit_type: 'five_hour',
      retry: null,
    });
    const quotaLimits = { resetsAt: resetsAt * 1000 };
    const millis = only(
      t.assistant([textBlock('limit')], {
        extra: { isApiErrorMessage: true, error: 'rate_limit', quotaLimits },
      }),
    );
    expect(millis).toMatchObject({ resets_at: '2026-12-06T14:00:00.000Z' });
  });

  it('names the model of a limit whose text names one (K19)', () => {
    // The text seen on a real account on 2026-12-12 (Claude Code 2.1.303).
    const seen =
      "You've reached your Fable limit. /model to switch models. /usage-credits to request more usage from your admin.";
    const limited = (text: string, error = 'rate_limit') =>
      only(t.assistant([textBlock(text)], { extra: { isApiErrorMessage: true, error } }));
    expect(limited(seen)).toMatchObject({ error: 'rate_limit', limit_model: 'Fable' });
    expect(limited("You've hit your Opus limit · resets 6am")).toMatchObject({
      limit_model: 'Opus',
    });
    // An account limit, or a limit the adapter cannot place, names none.
    for (const text of [
      'You have hit your limit.',
      "You've hit your weekly limit",
      "You've reached your Glimmer limit",
    ])
      expect(limited(text)).not.toHaveProperty('limit_model');
    // Only a usage limit names one.
    expect(limited(seen, 'server_error')).not.toHaveProperty('limit_model');
  });

  it('projects a system api_error with its retry', () => {
    const record = t.system('api_error', {
      level: 'error',
      retryAttempt: 2,
      maxRetries: 10,
      retryInMs: 1500,
      error: { status: 529, error: { type: 'overloaded_error', message: 'Overloaded' } },
    });
    expect(only(record)).toMatchObject({
      kind: 'error',
      error: 'server_error',
      status: 529,
      message_head: 'Overloaded',
      resets_at: null,
      retry: { attempt: 2, max: 10, in_ms: 1500 },
    });
  });
});

/**
 * K20: what Claude Code 2.1.303 writes when a conversation goes on after a
 * switch stopped a running call (seen as rows on a real account on
 * 2026-12-12). The shapes follow the binary's own builders, read as strings
 * and not run (see the fixture helper). The texts are synthetic.
 */
describe('the records Claude Code writes for a call a switch stopped (K20)', () => {
  const call = () =>
    t.assistant([toolUseBlock('toolu_stop', 'Bash', { command: 'sleep 40' })], {
      messageId: 'msg_stop',
      stopReason: 'tool_use',
    });

  it('reads its result for the stopped call as interrupted, linked to the call', () => {
    const source = call();
    const record = t.interruptedResult('toolu_stop', source.uuid as string);
    expect(only(record)).toMatchObject({
      kind: 'tool_result',
      tool_id: 'toolu_stop',
      is_error: true,
      interrupted: true,
    });
  });

  it('reads any other denial, or none, as it did', () => {
    const source = call();
    for (const kind of ['permission-rule', 'rejected', undefined]) {
      const record = t.toolResult(
        toolResultBlock('toolu_stop', 'Refused.', true),
        source.uuid as string,
        { extra: kind === undefined ? {} : { toolDenialKind: kind } },
      );
      expect(only(record)).toMatchObject({ is_error: true, interrupted: false });
    }
  });

  it('makes no row for its synthetic "No response requested." reply and counts it', () => {
    call();
    t.interruptedResult('toolu_stop', null);
    expect(project(t.noResponseReply())).toEqual({ entries: [], hidden: ['assistant:synthetic'] });
    // Claude Code's own check also takes the text as a string.
    const asString = t.noResponseReply();
    (asString.message as ClaudeRecord).content = 'No response requested.';
    expect(project(asString)).toEqual({ entries: [], hidden: ['assistant:synthetic'] });
  });

  it("never hides a model's reply that says the same words", () => {
    const reply = only(
      t.assistant([textBlock('No response requested.')], { model: 'claude-haiku-5-5' }),
    );
    expect(reply).toMatchObject({ kind: 'message', role: 'assistant' });
  });

  it('shows a synthetic record with anything else in it', () => {
    const shown = (change: (message: ClaudeRecord) => void) => {
      const record = t.noResponseReply();
      change(record.message as ClaudeRecord);
      return project(record).entries;
    };
    // Other words, a second block, or the words with more around them.
    expect(shown((m) => (m.content = [textBlock('Something else.')]))).toHaveLength(1);
    expect(
      shown((m) => (m.content = [textBlock('No response requested.'), textBlock('More.')])),
    ).toHaveLength(1);
    expect(shown((m) => (m.content = [textBlock(' No response requested.')]))).toHaveLength(1);
    expect(shown((m) => (m.content = [thinkingBlock('No response requested.')]))).toHaveLength(1);
  });

  it('keeps a usage limit row that carries the same words as an error', () => {
    // Claude Code also writes these words as a rate-limit row: an API error, not a reply.
    const record = t.noResponseReply({ extra: { isApiErrorMessage: true, error: 'rate_limit' } });
    expect(only(record)).toMatchObject({ kind: 'error', error: 'rate_limit' });
  });
});

describe('markers', () => {
  it('projects a compaction and its summary', () => {
    t.user('before');
    const boundary = t.system(
      'compact_boundary',
      { compactMetadata: { trigger: 'manual', preTokens: 1000 }, logicalParentUuid: 'uuid-000001' },
      { parent: null },
    );
    expect(only(boundary)).toMatchObject({
      kind: 'marker',
      marker: 'compaction',
      detail: 'manual',
      parent: null,
    });
    const summary = only(
      t.user('This session is being continued from a synthetic summary.', {
        extra: { isCompactSummary: true, isVisibleInTranscriptOnly: true },
      }),
    );
    expect(summary).toMatchObject({
      kind: 'marker',
      marker: 'compact_summary',
      detail: 'This session is being continued from a synthetic summary.',
      detail_cut: false,
    });
  });

  it('says when a compaction summary was cut to its head (fork 58)', () => {
    const long = `Synthetic summary. ${'s'.repeat(17 * 1024)}`;
    const summary = only(t.user(long, { extra: { isCompactSummary: true } }));
    expect(summary).toMatchObject({ marker: 'compact_summary', detail_cut: true });
    expect(Buffer.byteLength((summary as { detail: string }).detail)).toBe(16 * 1024);
  });

  it('projects one interrupt indicator for an interrupted tool result and its note', () => {
    // Esc during a tool call writes the interrupted result, then the note.
    const record = t.toolResult(toolResultBlock('toolu_i', 'partial output'), null, {
      extra: { toolUseResult: { stdout: 'SECRET_TOOL_USE_RESULT', interrupted: true } },
    });
    const result = only(record);
    expect(result).toMatchObject({ kind: 'tool_result', interrupted: true, id: record.uuid });
    const note = only(t.user([textBlock('[Request interrupted by user for tool use]')]));
    expect(note).toMatchObject({
      kind: 'marker',
      marker: 'interrupted',
      detail: 'for tool use',
    });
  });
});

describe('commands and notices', () => {
  it('projects a slash command, also when it is written with isMeta', () => {
    const text =
      '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>synthetic-model</command-args>';
    expect(only(t.user(text))).toMatchObject({
      kind: 'command',
      name: '/model',
      args: 'synthetic-model',
      output_head: null,
    });
    expect(only(t.user(text, { extra: { isMeta: true } }))).toMatchObject({
      kind: 'command',
      name: '/model',
    });
    const message = only(
      t.user('<command-message>compact</command-message>', { extra: { isMeta: true } }),
    );
    expect(message).toMatchObject({ kind: 'command', name: 'compact' });
  });

  it('projects command output as a command without a name', () => {
    const entry = only(
      t.user('<local-command-stdout>Total cost: synthetic</local-command-stdout>'),
    );
    expect(entry).toMatchObject({
      kind: 'command',
      name: null,
      args: null,
      output_head: 'Total cost: synthetic',
    });
  });

  it('projects bash mode input and its output as commands, not as user messages', () => {
    expect(only(t.user('<bash-input>ls -la</bash-input>'))).toMatchObject({
      kind: 'command',
      name: '!',
      args: 'ls -la',
      output_head: null,
    });
    expect(
      only(t.user('<bash-stdout>a.txt\nb.txt</bash-stdout><bash-stderr></bash-stderr>')),
    ).toMatchObject({ kind: 'command', name: null, args: null, output_head: 'a.txt\nb.txt' });
    expect(
      only(t.user([textBlock('<bash-stdout></bash-stdout><bash-stderr>boom</bash-stderr>')])),
    ).toMatchObject({ kind: 'command', name: null, output_head: 'boom' });
  });

  it('says when a command output was cut to its head (fork 58)', () => {
    const long = 'o'.repeat(5000);
    const cut = only(t.user(`<bash-stdout>${long}</bash-stdout><bash-stderr></bash-stderr>`));
    expect(cut).toMatchObject({ kind: 'command', output_head: 'o'.repeat(4096), output_cut: true });
    const whole = only(t.user('<local-command-stdout>short</local-command-stdout>'));
    expect(whole).toMatchObject({ output_head: 'short', output_cut: false });
    expect(only(t.user('<bash-input>ls</bash-input>'))).toMatchObject({
      output_head: null,
      output_cut: false,
    });
  });

  it('projects a task notification and a queued command', () => {
    // The notice reads plainly (K17): a raw `<status>` tag was the chat's row before.
    expect(
      only(t.user('<task-notification>\n<status>completed</status>\n</task-notification>')),
    ).toMatchObject({ kind: 'notice', notice: 'task', text_head: 'Background task finished' });
    expect(
      only(
        t.attachment({ type: 'queued_command', prompt: 'and then this', commandMode: 'prompt' }),
      ),
    ).toMatchObject({ kind: 'notice', notice: 'queued', text_head: 'and then this' });
  });

  it('projects a queued command whose prompt is a list of blocks, and one with no prompt', () => {
    const prompt = [
      textBlock('look at this'),
      imageBlock('SECRET_IMAGE_DATA'),
      textBlock('and this'),
    ];
    const { entries, hidden } = project(t.attachment({ type: 'queued_command', prompt }));
    expect(entries).toEqual([
      expect.objectContaining({
        kind: 'notice',
        notice: 'queued',
        text_head: 'look at this\nand this',
      }),
    ]);
    expect(hidden).toEqual(['queued:image']);
    const long = [textBlock('q'.repeat(3000))];
    const cut = only(t.attachment({ type: 'queued_command', prompt: long }));
    expect(Buffer.byteLength((cut as { text_head: string }).text_head)).toBe(1024);
    expect(only(t.attachment({ type: 'queued_command', prompt: 7 }))).toMatchObject({
      kind: 'unknown',
      type: 'attachment:queued_command',
    });
  });
});

/**
 * K17: a background task's notice showed as a raw `<task-id>…</task-id>` row
 * on a real account. Its line is now the task's own summary, or a fixed line
 * for its status, with the result below it, and no tag in any state.
 */
describe('task notices', () => {
  const notification = (...parts: string[]) =>
    `<task-notification>\n${parts.join('\n')}\n</task-notification>`;
  const ID = '<task-id>a1b2c3</task-id>';
  const FILE = '<output-file>/synthetic/tasks/a1b2c3.output</output-file>';
  const USAGE = '<usage><total_tokens>12</total_tokens></usage>';
  const head = (entry: TranscriptEntry) => (entry as { text_head: string }).text_head;
  const plain = (entry: TranscriptEntry) => {
    expect(entry).toMatchObject({ kind: 'notice', notice: 'task' });
    const text = head(entry);
    expect(text).not.toMatch(/[<>]/);
    expect(text).not.toContain('a1b2c3');
    expect(text).not.toContain('/synthetic/tasks');
    return text;
  };

  it('reads the summary as its line and the result below it', () => {
    const agent = notification(
      ID,
      '<status>completed</status>',
      '<summary>Agent "Check the colour" completed</summary>',
      '<result>green</result>',
      USAGE,
    );
    expect(plain(only(t.user(agent)))).toBe('Agent "Check the colour" completed\ngreen');
    const shell = notification(
      ID,
      FILE,
      '<status>failed</status>',
      '<summary>Background command "pnpm test" failed with exit code 1</summary>',
    );
    expect(plain(only(t.user(`${shell}\nRead the output file to retrieve the result.`)))).toBe(
      'Background command "pnpm test" failed with exit code 1',
    );
  });

  it('says what its status says when it has no summary', () => {
    const cases: [string | null, string][] = [
      ['completed', 'Background task finished'],
      ['failed', 'Background task failed'],
      ['killed', 'Background task stopped'],
      ['blocked', 'Background task blocked'],
      ['paused', 'Background task paused'],
      [null, 'Background task finished'],
    ];
    for (const [status, line] of cases) {
      const parts = status === null ? [ID, FILE] : [ID, FILE, `<status>${status}</status>`];
      expect(plain(only(t.user(notification(...parts)))), String(status)).toBe(line);
    }
    // A status that is not a plain word is not shown.
    expect(plain(only(t.user(notification(ID, '<status>a "quoted" status</status>'))))).toBe(
      'Background task finished',
    );
  });

  // K17 review: the status table was an ordinary object, so a status naming
  // one of Object.prototype's keys read the prototype's value. The projection
  // then threw, and every page holding the record failed.
  it('reads a status named like an object key as any other word', () => {
    const cases: [string, string][] = [
      ['constructor', 'Background task constructor'],
      ['__proto__', 'Background task finished'],
      ['Constructor', 'Background task constructor'],
    ];
    for (const [status, line] of cases) {
      const text = notification(ID, `<status>${status}</status>`);
      expect(plain(only(t.user(text))), status).toBe(line);
      expect(
        plain(only(t.attachment({ type: 'queued_command', prompt: text, commandMode: 'prompt' }))),
        status,
      ).toBe(line);
    }
  });

  it('shows plain text with no tags as it is, on one line', () => {
    expect(plain(only(t.user('<task-notification>The  build\nfinished</task-notification>')))).toBe(
      'The build finished',
    );
  });

  it('shows no tag when the reader cut the record inside one', () => {
    // The head the reader kept ends where the cut fell: no closing tags after it.
    const opened = (...parts: string[]) => `<task-notification>\n${parts.join('\n')}`;
    const summary = '<summary>Agent "Long" completed</summary>';
    const done = '<status>completed</status>';
    // A result cut before its end tag ends in "…", so it never reads as whole
    // (K17 review). One whose end tag is there is whole.
    const cases: [string, string][] = [
      [opened(ID, done, summary, '<result>rrr</resu'), 'rrr…'],
      [opened(ID, done, summary, '<result>rrr'), 'rrr…'],
      [opened(ID, done, summary, '<result>rrr</result>', '<usa'), 'rrr'],
      [opened(ID, done, '<summ'), ''],
      [opened(ID, '<status>compl'), ''],
      [opened('<task-i'), ''],
    ];
    for (const [text, result] of cases) {
      const record = t.user('placeholder');
      const value = {
        ...(JSON.parse(JSON.stringify(record)) as Record<string, unknown>),
        message: { role: 'user', content: new Cut('string', 90_000, 0, text) },
      };
      const line: TranscriptLine = {
        kind: 'record',
        parse: 'bounded',
        type: 'user',
        truncated: false,
        omitted: false,
        value,
        offset: 0,
        end: 90_001,
        bytes: 90_000,
      };
      const { entries, hidden } = checked(line);
      expect(hidden, text).toEqual([]);
      const shown = plain(entries[0]!);
      if (result) expect(shown, text).toBe(`Agent "Long" completed\n${result}`);
      else expect(shown, text).toBe('Background task finished');
    }
  });

  it('reads the same in a block, and when Claude Code queued it while busy', () => {
    const text = notification(
      ID,
      '<status>completed</status>',
      '<summary>Agent "x" done</summary>',
    );
    expect(plain(only(t.user([textBlock(text)])))).toBe('Agent "x" done');
    expect(
      plain(only(t.attachment({ type: 'queued_command', prompt: text, commandMode: 'prompt' }))),
    ).toBe('Agent "x" done');
    expect(plain(only(t.attachment({ type: 'queued_command', prompt: [textBlock(text)] })))).toBe(
      'Agent "x" done',
    );
  });

  it('stays within the notice bound with a long result', () => {
    const text = notification(
      '<summary>Agent "Long" completed</summary>',
      `<result>${'é'.repeat(3000)}</result>`,
    );
    const shown = plain(only(t.user(text)));
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(1024);
    expect(shown.startsWith('Agent "Long" completed\néé')).toBe(true);
    // K17 review: the cut shows, where the result read as whole before.
    expect(shown.endsWith('é…')).toBe(true);
  });

  // K17 review: a subagent's result is often several KiB. The part kept ends
  // in "…" wherever the notice was shortened, and a whole one never does.
  it('ends a shortened notice in "…" and leaves a whole one as it is', () => {
    const summary = '<summary>Agent "Long" completed</summary>';
    const exact = 1024 - Buffer.byteLength('Agent "Long" completed\n');
    const fits = plain(
      only(t.user(notification(summary, `<result>${'r'.repeat(exact)}</result>`))),
    );
    expect(Buffer.byteLength(fits)).toBe(1024);
    expect(fits.endsWith('r')).toBe(true);
    const over = plain(
      only(t.user(notification(summary, `<result>${'r'.repeat(exact + 1)}</result>`))),
    );
    expect(Buffer.byteLength(over)).toBeLessThanOrEqual(1024);
    expect(over.endsWith('r…')).toBe(true);
    // A summary longer than the bound, with or without a result after it.
    const longSummary = `<summary>${'s'.repeat(2000)}</summary>`;
    for (const parts of [[longSummary], [longSummary, '<result>green</result>']]) {
      const shown = plain(only(t.user(notification(...parts))));
      expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(1024);
      expect(shown.endsWith('s…'), parts.join()).toBe(true);
    }
    // Text with no tags, too long for the bound.
    const words = plain(only(t.user(notification('w '.repeat(1000)))));
    expect(Buffer.byteLength(words)).toBeLessThanOrEqual(1024);
    expect(words.endsWith('w…')).toBe(true);
    expect(plain(only(t.user(notification(summary, '<result>green</result>'))))).toBe(
      'Agent "Long" completed\ngreen',
    );
  });

  it('ends a summary or plain text the reader cut in "…"', () => {
    const cases: [string, string][] = [
      ['<task-notification>\n<status>completed</status>\n<summary>Agent "Lo', 'Agent "Lo…'],
      ['<task-notification>\nThe build fini', 'The build fini…'],
      ['<task-notification>\nThe build finished</task-notification>', 'The build finished'],
    ];
    for (const [text, line] of cases) {
      const record = t.user('placeholder');
      const value = {
        ...(JSON.parse(JSON.stringify(record)) as Record<string, unknown>),
        message: { role: 'user', content: new Cut('string', 90_000, 0, text) },
      };
      const { entries } = checked({
        kind: 'record',
        parse: 'bounded',
        type: 'user',
        truncated: false,
        omitted: false,
        value,
        offset: 0,
        end: 90_001,
        bytes: 90_000,
      });
      expect(plain(entries[0]!), text).toBe(line);
    }
  });
});

describe('hidden and unknown records', () => {
  it('hides every housekeeping type by its type', () => {
    for (const type of CLAUDE_HOUSEKEEPING_TYPES) {
      const { entries, hidden } = project(
        t.housekeeping(type, { accountUuid: 'SECRET_ACCOUNT', message: { content: 'x' } }),
      );
      expect(entries, type).toEqual([]);
      expect(hidden, type).toEqual([type]);
    }
  });

  it('hides meta records, reminders, caveats, other attachments and hook summaries', () => {
    const cases: [ClaudeRecord, string][] = [
      [t.user('injected context', { extra: { isMeta: true } }), 'meta'],
      [t.user('<system-reminder>synthetic</system-reminder>'), 'system-reminder'],
      [t.user('<local-command-caveat>synthetic</local-command-caveat>'), 'command-caveat'],
      [t.attachment({ type: 'date', date: 'x' }), 'attachment:date'],
      [t.system('stop_hook_summary', { hookCount: 1 }), 'system:stop_hook_summary'],
      [t.system('informational', { content: 'x' }), 'system:informational'],
    ];
    for (const [record, label] of cases) {
      expect(project(record), label).toEqual({ entries: [], hidden: [label] });
    }
  });

  // K17: Claude Code 2.1.303 writes these after every turn, and each showed as
  // "1 ... record not shown" in the chat on a real account (2026-12-11).
  it('hides the per-turn permission-mode and turn_duration records by name', () => {
    expect(CLAUDE_HOUSEKEEPING_TYPES).toContain('permission-mode');
    expect(CLAUDE_HIDDEN_SYSTEM_SUBTYPES).toContain('turn_duration');
    expect(
      project(t.housekeeping('permission-mode', { permissionMode: 'auto', uuid: 'pm-1' })),
    ).toEqual({ entries: [], hidden: ['permission-mode'] });
    expect(project(t.system('turn_duration', { durationMs: 4200 }))).toEqual({
      entries: [],
      hidden: ['system:turn_duration'],
    });
    expect(claudeSkipType('permission-mode')).toBe(true);
  });

  it('hides every allow-listed system subtype under its own label', () => {
    for (const subtype of CLAUDE_HIDDEN_SYSTEM_SUBTYPES) {
      expect(project(t.system(subtype, { content: 'x' })), subtype).toEqual({
        entries: [],
        hidden: [`system:${subtype}`],
      });
    }
  });

  it('still shows a record whose name is only close to an allow-listed one', () => {
    for (const type of [
      'permission-modes',
      'permission_mode',
      'Permission-Mode',
      'turn_duration',
    ]) {
      expect(only(t.housekeeping(type, { permissionMode: 'auto' })), type).toMatchObject({
        kind: 'unknown',
        type,
      });
    }
    for (const subtype of ['turn_durations', 'Turn_Duration', 'permission-mode']) {
      expect(only(t.system(subtype, {})), subtype).toMatchObject({
        kind: 'unknown',
        type: `system:${subtype}`,
      });
    }
    expect(only(t.housekeeping('system', { level: 'info' }))).toMatchObject({
      kind: 'unknown',
      type: 'system',
    });
  });

  it('hides a reminder block inside a user record and keeps the rest', () => {
    const { entries, hidden } = project(
      t.user([textBlock('<system-reminder>synthetic</system-reminder>'), textBlock('real text')]),
    );
    expect(hidden).toEqual(['system-reminder']);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ parts: [{ type: 'text', text: 'real text' }] });
  });

  it('hides frame-link and counts it by type', () => {
    const record = t.housekeeping('frame-link', {
      artifactCount: 1,
      frameUrl: 'https://example.invalid/frame',
      title: 'synthetic',
    });
    expect(project(record)).toEqual({ entries: [], hidden: ['frame-link'] });
  });

  it('projects an invented record type, block type and system subtype as unknown', () => {
    const record = t.housekeeping('poll-result', { votes: 3 });
    const line = jsonLine(record, 100);
    expect(checked(line).entries).toEqual([
      {
        id: 'o100',
        cursor: CURSOR,
        uuid: null,
        parent: null,
        at: null,
        version: null,
        branch: null,
        kind: 'unknown',
        type: 'poll-result',
        bytes: line.bytes,
      },
    ]);
    expect(only(t.assistant([{ type: 'redacted_thinking', data: 'x' }]))).toMatchObject({
      kind: 'unknown',
      type: 'block:redacted_thinking',
    });
    expect(only(t.system('brand_new', {}))).toMatchObject({
      kind: 'unknown',
      type: 'system:brand_new',
    });
  });

  it('reports an oversized line by size, a skipped line as hidden and a malformed line as unknown', () => {
    const span = { offset: 10, end: 20, bytes: 9 };
    expect(checked({ ...span, kind: 'oversized', bytes: 9 * 1024 * 1024 }).entries).toEqual([
      expect.objectContaining({ id: 'o10', kind: 'oversized', bytes: 9 * 1024 * 1024 }),
    ]);
    expect(checked({ ...span, kind: 'skipped', type: 'api-request-blob' })).toEqual({
      entries: [],
      hidden: ['api-request-blob'],
    });
    expect(checked({ ...span, kind: 'invalid' }).entries).toEqual([
      expect.objectContaining({ id: 'o10', kind: 'unknown', type: 'invalid', bytes: 9 }),
    ]);
  });

  it('lets the reader skip housekeeping and frame-link without building them', () => {
    expect(claudeSkipType('api-request-blob')).toBe(true);
    expect(claudeSkipType('frame-link')).toBe(true);
    expect(claudeSkipType('user')).toBe(false);
    expect(claudeSkipType('poll-result')).toBe(false);
  });
});

describe('chain links and versions', () => {
  it('reads the fields the active-chain walk needs', () => {
    const call = t.assistant([toolUseBlock('toolu_c', 'Read', {})], { messageId: 'msg_c' });
    const result = t.toolResult(toolResultBlock('toolu_c', 'ok'), call.uuid as string);
    const boundary = t.system(
      'compact_boundary',
      { logicalParentUuid: result.uuid },
      { parent: null },
    );
    const queued = t.attachment({ type: 'queued_command', prompt: 'x' });
    expect(claudeChainLink(call)).toEqual({
      uuid: call.uuid,
      parent: null,
      logical_parent: null,
      sidechain: false,
      message_id: 'msg_c',
      role: 'assistant',
    });
    expect(claudeChainLink(result)).toMatchObject({ parent: call.uuid, role: 'tool_result' });
    expect(claudeChainLink(boundary)).toMatchObject({
      parent: null,
      logical_parent: result.uuid,
      role: 'system',
    });
    expect(claudeChainLink(queued)).toMatchObject({ role: 'attachment' });
    expect(claudeChainLink(t.user('hi'))).toMatchObject({ role: 'user' });
    expect(claudeChainLink(t.housekeeping('last-prompt', { leafUuid: 'x' }))).toBeNull();
  });

  it('has no checked version until a real CLI session confirms the shapes', () => {
    expect(CLAUDE_TRANSCRIPT_CHECKED).toBeNull();
    expect(isUncheckedClaudeVersion('2.1.303', null)).toBe(true);
    expect(isUncheckedClaudeVersion('2.1.303', '2.1.303')).toBe(false);
    expect(isUncheckedClaudeVersion('2.1.299', '2.1.303')).toBe(false);
    expect(isUncheckedClaudeVersion('2.1.330', '2.1.303')).toBe(true);
    expect(isUncheckedClaudeVersion('2.10.0', '2.9.9')).toBe(true);
    expect(isUncheckedClaudeVersion('not-a-version', '2.1.303')).toBe(true);
  });
});
