import type {
  TranscriptEntry,
  TranscriptEvent,
  TranscriptMessagePart,
  TranscriptPageResponse,
  TranscriptTail,
} from '@puddle/shared';
import { TRANSCRIPT_PAGE_LIMITS } from '@puddle/shared';

/**
 * Synthetic transcript entries for the chat (chat-mode C8): builders for unit
 * tests and fixture pages, and a page server for the UI preview. Everything
 * here is invented. Nothing is copied from a real conversation, and nothing
 * reads a file.
 *
 * Entries carry a `line` cursor (`l<n>`) naming the start of the line they
 * came from, as the daemon's cursors do, so several entries of one line share
 * it. The preview server pages by those lines.
 */

type Kind = TranscriptEntry['kind'];
type EntryOf<K extends Kind> = Extract<TranscriptEntry, { kind: K }>;
type Common = Pick<
  TranscriptEntry,
  'id' | 'cursor' | 'uuid' | 'parent' | 'at' | 'version' | 'branch'
>;
type Extra<K extends Kind> = Partial<Omit<EntryOf<K>, 'kind'>>;

/** The cursor of line `line`, in the daemon's base64url alphabet. */
export const lineCursor = (line: number) => `l${line}`;

const base = Date.UTC(2026, 11, 6, 9, 0, 0);
/** An ISO time `seconds` after the fixture's start. */
export const fixtureAt = (seconds: number) => new Date(base + seconds * 1000).toISOString();

function common(id: string, line: number, extra: Partial<Common>): Common {
  return {
    id,
    cursor: lineCursor(line),
    uuid: id,
    parent: null,
    at: fixtureAt(line),
    version: '2.1.303',
    branch: false,
    ...extra,
  };
}

const text = (value: string): TranscriptMessagePart => ({
  type: 'text',
  text: value,
  bytes: new TextEncoder().encode(value).length,
  cut: false,
});

/** Builders, one per entry kind. `line` is the transcript line the entry came from. */
export const chatEntry = {
  user: (
    id: string,
    line: number,
    value: string,
    extra: Extra<'message'> = {},
  ): EntryOf<'message'> => ({
    ...common(id, line, extra),
    kind: 'message',
    role: 'user',
    parts: [text(value)],
    message_id: null,
    model: null,
    stop_reason: null,
    thinking_ms: null,
    ...extra,
  }),
  assistant: (
    id: string,
    line: number,
    value: string,
    messageId: string,
    extra: Extra<'message'> = {},
  ): EntryOf<'message'> => ({
    ...common(id, line, extra),
    kind: 'message',
    role: 'assistant',
    parts: [text(value)],
    message_id: messageId,
    model: 'claude-opus-4-1',
    stop_reason: null,
    thinking_ms: null,
    ...extra,
  }),
  thinking: (
    id: string,
    line: number,
    value: string | null,
    messageId: string,
    extra: Extra<'message'> = {},
  ): EntryOf<'message'> => ({
    ...common(id, line, extra),
    kind: 'message',
    role: 'assistant',
    parts: [
      {
        type: 'thinking',
        text: value,
        bytes: value === null ? 0 : new TextEncoder().encode(value).length,
        cut: false,
      },
    ],
    message_id: messageId,
    model: 'claude-opus-4-1',
    stop_reason: null,
    thinking_ms: 1200,
    ...extra,
  }),
  toolCall: (
    id: string,
    line: number,
    toolId: string,
    name: string,
    summary: string | null,
    messageId: string,
    extra: Extra<'tool_call'> = {},
  ): EntryOf<'tool_call'> => ({
    ...common(id, line, extra),
    kind: 'tool_call',
    tool_id: toolId,
    name,
    summary,
    input_preview: JSON.stringify({ summary }),
    input_bytes: 32,
    input_sha256: null,
    message_id: messageId,
    ...extra,
  }),
  toolResult: (
    id: string,
    line: number,
    toolId: string,
    head: string,
    extra: Extra<'tool_result'> = {},
  ): EntryOf<'tool_result'> => ({
    ...common(id, line, extra),
    kind: 'tool_result',
    tool_id: toolId,
    is_error: false,
    head,
    tail: '',
    cut: false,
    total_bytes: new TextEncoder().encode(head).length,
    images: 0,
    references: [],
    documents: { count: 0, media_types: [] },
    unknown_items: 0,
    interrupted: false,
    agent_id: null,
    ...extra,
  }),
  command: (
    id: string,
    line: number,
    name: string | null,
    args: string | null,
    output: string | null = null,
    extra: Extra<'command'> = {},
  ): EntryOf<'command'> => ({
    ...common(id, line, extra),
    kind: 'command',
    name,
    args,
    output_head: output,
    ...extra,
  }),
  marker: (
    id: string,
    line: number,
    marker: EntryOf<'marker'>['marker'],
    detail: string | null = null,
    extra: Extra<'marker'> = {},
  ): EntryOf<'marker'> => ({
    ...common(id, line, extra),
    kind: 'marker',
    marker,
    detail,
    ...extra,
  }),
  error: (id: string, line: number, extra: Extra<'error'> = {}): EntryOf<'error'> => ({
    ...common(id, line, extra),
    kind: 'error',
    error: 'rate_limit',
    status: 429,
    message_head: 'Usage limit reached',
    resets_at: fixtureAt(line + 3600),
    limit_type: null,
    retry: null,
    ...extra,
  }),
  notice: (
    id: string,
    line: number,
    notice: EntryOf<'notice'>['notice'],
    value: string,
    extra: Extra<'notice'> = {},
  ): EntryOf<'notice'> => ({
    ...common(id, line, extra),
    kind: 'notice',
    notice,
    text_head: value,
    ...extra,
  }),
  recap: (
    id: string,
    line: number,
    value: string,
    extra: Extra<'recap'> = {},
  ): EntryOf<'recap'> => ({
    ...common(id, line, extra),
    kind: 'recap',
    text: value,
    cut: false,
    ...extra,
  }),
  unknown: (
    id: string,
    line: number,
    type: string,
    extra: Extra<'unknown'> = {},
  ): EntryOf<'unknown'> => ({
    ...common(id, line, extra),
    kind: 'unknown',
    type,
    bytes: 100,
    ...extra,
  }),
  oversized: (id: string, line: number, extra: Extra<'oversized'> = {}): EntryOf<'oversized'> => ({
    ...common(id, line, extra),
    kind: 'oversized',
    bytes: 9 * 1024 * 1024,
    ...extra,
  }),
};

/** A page with every optional field at its quiet value. */
export function transcriptPage(
  entries: TranscriptEntry[],
  extra: Partial<TranscriptPageResponse> = {},
): TranscriptPageResponse {
  return {
    agent_session_ref: 'preview-ref',
    checked_version: null,
    newer_versions: [],
    entries,
    older: null,
    newer: lineCursor(0),
    pending: false,
    leaf: null,
    chain: [],
    hidden: 0,
    hidden_types: {},
    events: [],
    tail: null,
    conflict_copies: [],
    conflict_copies_truncated: false,
    rebranch: false,
    ...extra,
  };
}

/** The line number a fixture cursor names, or null for anything else. */
function cursorLine(cursor: string | null): number | null {
  const match = cursor === null ? null : /^l(0|[1-9][0-9]{0,8})$/.exec(cursor);
  return match ? Number(match[1]) : null;
}

/** Groups entries by the line their cursor names, in line order. */
function linesOf(entries: readonly TranscriptEntry[]): TranscriptEntry[][] {
  const lines = new Map<number, TranscriptEntry[]>();
  for (const entry of entries) {
    const line = cursorLine(entry.cursor) ?? 0;
    lines.set(line, [...(lines.get(line) ?? []), entry]);
  }
  return [...lines.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}

function tailOf(entries: readonly TranscriptEntry[]): TranscriptTail {
  const last = entries.at(-1);
  const answered = new Set(
    entries.flatMap((entry) => (entry.kind === 'tool_result' ? [entry.tool_id] : [])),
  );
  return {
    last_kind:
      last === undefined
        ? null
        : last.kind === 'message'
          ? last.role === 'user'
            ? 'user_message'
            : last.parts.at(-1)?.type === 'thinking'
              ? 'thinking'
              : 'assistant_text'
          : last.kind === 'unknown' || last.kind === 'oversized' || last.kind === 'recap'
            ? 'other'
            : last.kind,
    last_at: last?.at ?? null,
    open_tools: entries
      .flatMap((entry) =>
        entry.kind === 'tool_call' && !answered.has(entry.tool_id)
          ? [{ tool_id: entry.tool_id, name: entry.name, at: entry.at }]
          : [],
      )
      .slice(-8),
    last_error: null,
  };
}

/** Events on one page, as the daemon's `TRANSCRIPT_SERVICE_LIMITS.events`. */
const PREVIEW_PAGE_EVENTS = 50;

const errorReply = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

/**
 * Serves `GET /api/sessions/:id/transcript` for the preview from a fixed list
 * of entries, with the daemon's paging rules: entries oldest first, whole
 * lines only, `before` pages end just before their cursor's line and `after`
 * pages start at it, and the newest and end-reaching pages carry a tail.
 */
export function previewTranscriptReply(
  entries: readonly TranscriptEntry[],
  search: URLSearchParams,
  events: readonly TranscriptEvent[] = [],
): Response {
  const keys = [...search.keys()];
  if (
    keys.some((key) => !['before', 'after', 'limit', 'peers'].includes(key)) ||
    new Set(keys).size !== keys.length
  )
    return errorReply(400, 'transcript_invalid_request', 'Unknown transcript query');
  // `peers` (fork 108, fork 117) adds peer markers, as the daemon does: 1 starts, 2 moves too.
  const peers = search.get('peers');
  if (peers !== null && peers !== '1' && peers !== '2')
    return errorReply(400, 'transcript_invalid_request', 'Invalid transcript query');
  const level = peers === null ? 0 : Number(peers);
  const asked = events.filter((event) =>
    event.marker === 'peer_move'
      ? level >= 2
      : event.marker === 'peer_started' || event.marker === 'peer_started_by'
        ? level >= 1
        : true,
  );
  const before = search.get('before');
  const after = search.get('after');
  const limitText = search.get('limit');
  const limit = limitText === null ? TRANSCRIPT_PAGE_LIMITS.defaultLimit : Number(limitText);
  if (
    (before !== null && after !== null) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > TRANSCRIPT_PAGE_LIMITS.entries
  )
    return errorReply(400, 'transcript_invalid_request', 'Invalid transcript query');
  const lines = linesOf(entries);
  const index = (cursor: string) => {
    const line = cursorLine(cursor);
    if (line === null) return -1;
    const at = lines.findIndex((group) => (cursorLine(group[0]!.cursor) ?? 0) >= line);
    return at === -1 ? lines.length : at;
  };
  let from: number;
  let to: number;
  if (after !== null) {
    from = index(after);
    if (from < 0) return errorReply(400, 'transcript_cursor_invalid', 'Invalid transcript cursor');
    to = from;
    let count = 0;
    while (to < lines.length && (count === 0 || count + lines[to]!.length <= limit)) {
      count += lines[to]!.length;
      to += 1;
    }
  } else {
    to = before === null ? lines.length : index(before);
    if (to < 0) return errorReply(400, 'transcript_cursor_invalid', 'Invalid transcript cursor');
    from = to;
    let count = 0;
    while (from > 0 && (count === 0 || count + lines[from - 1]!.length <= limit)) {
      count += lines[from - 1]!.length;
      from -= 1;
    }
  }
  const page = lines.slice(from, to).flat();
  const end = to >= lines.length;
  const lineAt = (at: number) =>
    at < lines.length
      ? cursorLine(lines[at]![0]!.cursor)!
      : (cursorLine(lines.at(-1)?.[0]?.cursor ?? null) ?? -1) + 1;
  const first = page[0]?.at ?? null;
  // As the daemon does (C12): an `after` page that reaches the end carries the
  // newest events whatever its lines, since one may be older than they are.
  const windowed =
    after !== null && end
      ? asked.slice(-PREVIEW_PAGE_EVENTS)
      : asked.filter((event) => first === null || from === 0 || event.at >= first);
  return Response.json(
    transcriptPage(page, {
      older: from > 0 ? lineCursor(lineAt(from)) : null,
      newer: lineCursor(lineAt(to)),
      tail: end && before === null ? tailOf(entries) : null,
      events: windowed,
    }),
  );
}

/** The long, invented reply at the end of the sample conversation. */
export const PREVIEW_LONG_REPLY = [
  '## The preview layout',
  '',
  'The workspace has three columns. Each one has a single job:',
  '',
  '1. The **navigator** on the left lists files, search results and changes.',
  '2. The **tiling centre** holds editors, terminals and this chat.',
  '3. The **session list** on the right names every conversation.',
  '',
  '| Column | Holds | Collapses |',
  '| --- | --- | --- |',
  '| Left | Files, search, changes | to a rail |',
  '| Centre | Editors, terminals, chats | never |',
  '| Right | Sessions | to a rail |',
  '',
  '```mermaid',
  'graph LR',
  '  Navigator --> Centre',
  '  Centre --> Sessions',
  '  Sessions --> Centre',
  '```',
  '',
  'If each column takes a share $w_i$ of the width, the shares always add up:',
  '',
  '$$',
  '\\sum_{i=1}^{3} w_i = 1',
  '$$',
  '',
  'A pane split is a tree, written like this:',
  '',
  '```ts',
  "type Node = { kind: 'leaf'; tabs: string[] } | { kind: 'split'; children: Node[] };",
  '```',
  '',
  'Raw markup such as <script>alert(1)</script> and <b>bold tags</b> stays text, ',
  'an image like ![diagram](https://example.com/diagram.png) is not loaded, ',
  'and [a script link](javascript:alert(1)) is not a link.',
  'The layout guide lives at https://example.com/layout for later.',
].join('\n');

/**
 * The preview's sample conversation: a question, a reply with thinking and
 * parallel tool calls, a slash command with its output, a compaction and a
 * later turn. Entirely invented.
 */
export const previewConversation: TranscriptEntry[] = (() => {
  const entries: TranscriptEntry[] = [];
  let line = 0;
  const next = () => line++;
  entries.push(chatEntry.user('u1', next(), 'How is the preview workspace laid out?'));
  entries.push(chatEntry.thinking('a1-think', next(), 'Look at the sample files first.', 'msg-a1'));
  entries.push(
    chatEntry.assistant('a1-text', next(), 'Let me look at the sample files.', 'msg-a1'),
  );
  entries.push(chatEntry.toolCall('a1-read', next(), 'tool-1', 'Read', 'README.md', 'msg-a1'));
  entries.push(chatEntry.toolCall('a1-glob', next(), 'tool-2', 'Glob', 'packages/**', 'msg-a1'));
  entries.push(chatEntry.toolResult('r1', next(), 'tool-1', '# Puddle UI preview'));
  entries.push(chatEntry.toolResult('r2', next(), 'tool-2', 'packages/web/src/App.tsx'));
  entries.push(
    chatEntry.assistant(
      'a2-text',
      next(),
      'The workspace has a **file navigator**, a tiling centre and a session list.\n\n| Area | Role |\n| --- | --- |\n| Left | Files, search, changes |\n| Centre | Editors and terminals |\n\nThe identity $e^{i\\pi} + 1 = 0$ renders as maths.',
      'msg-a2',
    ),
  );
  entries.push(chatEntry.command('c1', next(), '/cost', null));
  entries.push(chatEntry.command('c1-out', next(), null, null, 'Total cost: none in the preview'));
  entries.push(chatEntry.marker('k1', next(), 'compaction'));
  entries.push(
    chatEntry.marker('k1-summary', next(), 'compact_summary', 'Earlier turns covered the layout.'),
  );
  for (let turn = 0; turn < 40; turn += 1) {
    entries.push(chatEntry.user(`q${turn}`, next(), `Sample question ${turn + 1}`));
    entries.push(
      chatEntry.assistant(`a${turn}`, next(), `Sample answer ${turn + 1}.`, `msg-q${turn}`),
    );
  }
  // A long reply for the chat's rendering (C9): a table, maths, a diagram,
  // code, links, and markup the chat policy must show as text.
  entries.push(
    chatEntry.user('u-long', next(), 'Draw the preview layout as a diagram\nand explain it.'),
  );
  entries.push(chatEntry.thinking('long-think', next(), 'Sketch it first.', 'msg-long'));
  entries.push(chatEntry.assistant('long-text', next(), PREVIEW_LONG_REPLY, 'msg-long'));
  return entries;
})();
