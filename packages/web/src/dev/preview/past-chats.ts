import {
  HISTORY_ARCHIVE_LIMITS,
  HISTORY_ARCHIVE_PART_HEADER,
  type HistoryArchiveChat,
  type HistoryArchiveHeader,
  type HistoryArchiveMessage,
  type HistoryImport,
  type HistoryImportReport,
  type HistoryIndexCoverage,
} from '@puddle/shared';
import { chatProjectAccounts } from './chat-projects';
import { profile } from './data';
import { continueHeaderAccount } from './history-continue';
import { answerHistorySearch } from './history-search';

/**
 * The Claude app archive in the UI preview (memory and history M7). Every
 * chat, message and import here is generated and synthetic: made-up titles
 * and text, no real export. It covers what the archive views must handle at
 * size: a list of 1,200 chats that pages and filters, a chat of 5,000
 * messages, a 5 MiB tool result read in ranges with a three-byte character
 * across a range's end, a message with more parts than one page, a table of
 * links and recovered artifacts, hostile prose, a 3 MiB prose part past
 * the viewer's Markdown cap, and an import that moves through its phases by
 * events and ends with skipped chats.
 */

export const PAST_CHAT_COUNT = 1200;
export const LONG_CHAT = uuidOf(1);
export const TOOL_CHAT = uuidOf(2);
export const TABLE_CHAT = uuidOf(3);
export const HOSTILE_CHAT = uuidOf(4);
/** A chat whose message 2 is a 3 MiB prose part, cut on the page. */
export const PROSE_CHAT = uuidOf(6);
export const LONG_CHAT_MESSAGES = 5000;

/** The 5 MiB tool result: where its bytes start in the chat file, and how much a page shows. */
export const TOOL_PART_OFFSET = 4096;
export const TOOL_PART_LENGTH = 5 * 1024 * 1024;
export const TOOL_PART_SHOWN = HISTORY_ARCHIVE_LIMITS.blockPreviewBytes;
/** The euro sign straddles the first range's end, two bytes before and one after. */
export const TOOL_PART_SPLIT = TOOL_PART_SHOWN + HISTORY_ARCHIVE_LIMITS.rangeBytes - 2;
/** The 3 MiB prose part of the prose chat: where it starts, and how long it is. */
export const PROSE_PART_OFFSET = 8192;
export const PROSE_PART_LENGTH = 3 * 1024 * 1024;

const TOPICS = [
  'trip planning',
  'sourdough',
  'tax forms',
  'garden layout',
  'birthday ideas',
  'reading list',
  'bike repair',
  'job letter',
  'guitar chords',
  'moving house',
];

function uuidOf(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

const DAY = 24 * 60 * 60 * 1000;
const NEWEST = Date.parse('2026-12-15T12:00:00.000Z');
const accountLabel = chatProjectAccounts[0]!.label;

/** The list row of chat `n` (1-based, newest first). */
function chatRow(n: number): HistoryArchiveChat {
  const special: Record<number, string> = {
    1: 'A very long conversation about everything',
    2: 'Reading a large log file',
    3: 'Artifacts and links',
    4: 'Text that tries to run',
    6: 'A very long answer',
  };
  const topic = TOPICS[n % TOPICS.length]!;
  const title = special[n] ?? `Chat ${n} about ${topic}`;
  const updated = new Date(NEWEST - n * DAY * 0.3).toISOString();
  const cut = n === 7;
  return {
    uuid: uuidOf(n),
    title: cut ? `${'A title that goes on '.repeat(48)}`.slice(0, 1000) : title,
    title_cut: cut,
    created: new Date(Date.parse(updated) - DAY).toISOString(),
    updated,
    messages: n === 1 ? LONG_CHAT_MESSAGES : n === 2 ? 3 : n === 3 ? 4 : 6 + (n % 30),
    artifacts: n === 3 ? 2 : 0,
    account: n % 5 === 0 ? null : { id: n % 3 === 0 ? null : 1, label: accountLabel },
    continued: n === 3 ? [{ project_id: '00000000c2', created: updated }] : [],
    continued_cut: false,
    superseded: n === 5 ? 2 : 0,
  };
}

const json = (value: unknown, status = 200) => Response.json(value, { status });
const refuse = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

function encodeCursor(offset: number): string {
  return `o${offset}`;
}

function list(url: URL): Response {
  // A browser check's empty archive, read on each request until the page reloads (M11a).
  if ((globalThis as { __previewArchiveEmpty?: boolean }).__previewArchiveEmpty === true)
    return json({ chats: [], total: 0, matched: 0, next: null, rebuilt: null });
  const q = url.searchParams.get('q')?.toLowerCase() ?? null;
  const cursor = url.searchParams.get('cursor');
  const start = cursor ? Number(cursor.slice(1)) : 0;
  const all = Array.from({ length: PAST_CHAT_COUNT }, (_, index) => index + 1);
  const matching = q ? all.filter((n) => chatRow(n).title.toLowerCase().includes(q)) : all;
  const page = matching.slice(start, start + HISTORY_ARCHIVE_LIMITS.listChats);
  const end = start + page.length;
  return json({
    chats: page.map(chatRow),
    total: PAST_CHAT_COUNT,
    matched: matching.length,
    next: end < matching.length ? encodeCursor(end) : null,
    rebuilt:
      start === 0 && !q ? { reason: 'reconciled', lost: [], unreadable: 2, omitted: 0 } : null,
  });
}

const encoder = new TextEncoder();
let toolBytes: Uint8Array | null = null;

/** The 5 MiB tool result's bytes: numbered ASCII lines, with euro signs in places. */
export function toolPartBytes(): Uint8Array {
  if (toolBytes) return toolBytes;
  const bytes = new Uint8Array(TOOL_PART_LENGTH);
  const line = encoder.encode('log line from a long build, all of it plain text\n');
  for (let at = 0; at < bytes.length; at += line.length) {
    bytes.set(line.subarray(0, Math.min(line.length, bytes.length - at)), at);
  }
  const euro = encoder.encode('€');
  bytes.set(euro, TOOL_PART_SPLIT);
  bytes.set(euro, TOOL_PART_LENGTH - 10);
  toolBytes = bytes;
  return bytes;
}

let proseBytes: Uint8Array | null = null;

/** The 3 MiB prose part's bytes: Markdown paragraphs with emphasis, links and lists. */
export function prosePartBytes(): Uint8Array {
  if (proseBytes) return proseBytes;
  const bytes = new Uint8Array(PROSE_PART_LENGTH);
  let at = 0;
  for (let n = 1; at < bytes.length; n += 1) {
    const paragraph = encoder.encode(
      `Paragraph ${n} of a long answer, with **bold** and _emphasis_, a [link](https://example.com/${n}) and \`code\`.\n\n- one point\n- another point\n\n`,
    );
    bytes.set(paragraph.subarray(0, Math.min(paragraph.length, bytes.length - at)), at);
    at += paragraph.length;
  }
  proseBytes = bytes;
  return bytes;
}

const HOSTILE = [
  'This chat holds text that must never run.',
  '<img src="https://evil.example/pixel.png" onerror="window.__hostile = 1">',
  '![tracker](https://evil.example/md.png)',
  '<script>window.__hostile = 2</script>',
  '[run me](javascript:window.__hostile=3)',
  '<iframe src="https://evil.example/frame"></iframe>',
  '```html\n<script>window.__hostile = 4</script><img src="https://evil.example/x.png">\n```',
  '```mermaid\ngraph TD\n  A-->B\n  click A href "javascript:window.__hostile=5"\n```',
  '```math\n\\href{javascript:window.__hostile=6}{x}\n```',
  'Inline $\\frac{1}{2}$ stays text.',
  // Links to past chats stay text in archive prose (memory and history M10c).
  'Bare: puddle://chat/0000000001/claude-code/preview-ref?m=00000000-0000-4000-8000-0000000000a1',
  'Autolink: <puddle://chat/0000000001/claude-code/preview-ref?m=00000000-0000-4000-8000-0000000000a1>',
  'Labelled: [the earlier chat](puddle://chat/0000000001/claude-code/preview-ref?m=00000000-0000-4000-8000-0000000000a1)',
].join('\n\n');

function prose(text: string, offset: number) {
  const length = encoder.encode(text).length;
  return { type: 'prose' as const, name: null, text, offset, length, shown: length };
}

function message(uuid: string, n: number): HistoryArchiveMessage {
  const base = {
    number: n,
    sender: n % 2 === 1 ? 'human' : 'assistant',
    time: new Date(NEWEST - (LONG_CHAT_MESSAGES - n) * 60_000).toISOString(),
    uuid: null,
    first_part: 0,
    rest: null,
  };
  const offset = 10_000 + n * 1000;
  if (uuid === TOOL_CHAT && n === 2) {
    return {
      ...base,
      parts: [
        prose('I read the build log.', offset),
        {
          type: 'tool-result',
          name: 'Read',
          text: new TextDecoder().decode(toolPartBytes().subarray(0, TOOL_PART_SHOWN)),
          offset: TOOL_PART_OFFSET,
          length: TOOL_PART_LENGTH,
          shown: TOOL_PART_SHOWN,
        },
      ],
    };
  }
  if (uuid === TOOL_CHAT && n === 3) {
    return {
      ...base,
      parts: [prose('This message has more parts than one page lists.', offset)],
      rest: { offset: offset + 100, length: 400, part: 1 },
    };
  }
  if (uuid === HOSTILE_CHAT && n === 2) return { ...base, parts: [prose(HOSTILE, offset)] };
  if (uuid === PROSE_CHAT && n === 2) {
    return {
      ...base,
      parts: [
        {
          type: 'prose',
          name: null,
          text: new TextDecoder().decode(prosePartBytes().subarray(0, TOOL_PART_SHOWN)),
          offset: PROSE_PART_OFFSET,
          length: PROSE_PART_LENGTH,
          shown: TOOL_PART_SHOWN,
        },
      ],
    };
  }
  if (uuid === TABLE_CHAT && n === 2) {
    return { ...base, parts: [prose('Here is the trip planner as an artifact.', offset)] };
  }
  const parts: HistoryArchiveMessage['parts'] = [
    prose(
      n % 2 === 1
        ? `Question ${n}: what should I try next?`
        : `Answer ${n}. Here is **some** text with a [link](https://example.com/${n}).`,
      offset,
    ),
  ];
  if (n % 2 === 0 && n % 10 === 0) {
    parts.unshift({
      type: 'thinking',
      name: null,
      text: `Thinking about message ${n}.`,
      offset: offset + 300,
      length: 26,
      shown: 26,
    });
    parts.push({
      type: 'tool-call',
      name: 'Bash',
      text: `ls -la /tmp/${n}`,
      offset: offset + 400,
      length: 14,
      shown: 14,
    });
  }
  return { ...base, parts };
}

/** The rest of message 3 of the tool chat, from part 1. */
function restOfMessage(n: number): HistoryArchiveMessage {
  const offset = 10_000 + n * 1000;
  return {
    ...message(TOOL_CHAT, n),
    first_part: 1,
    rest: null,
    parts: [
      {
        type: 'tool-call',
        name: 'Bash',
        text: 'echo second part',
        offset: offset + 100,
        length: 16,
        shown: 16,
      },
      prose('And the last part of the same message.', offset + 200),
    ],
  };
}

function header(uuid: string): HistoryArchiveHeader | null {
  const n = Number.parseInt(uuid.slice(24), 16);
  if (!/^0{8}-0{4}-4000-8000-[0-9a-f]{12}$/.test(uuid) || n < 1 || n > PAST_CHAT_COUNT) {
    return null;
  }
  const row = chatRow(n);
  return {
    uuid,
    title: row.title,
    title_cut: row.title_cut,
    created: row.created,
    updated: row.updated,
    messages: row.messages,
    artifacts: row.artifacts,
    account: row.account?.label ?? null,
    account_id: continueHeaderAccount(row.account?.id ?? null),
    archive_format: 1,
    entries:
      uuid === TABLE_CHAT
        ? [
            {
              number: 1,
              kind: 'app artifact',
              type: 'text/html',
              title: 'Trip planner',
              url: 'https://claude.ai/artifacts/00000000-0000-4000-8000-0000000000a1',
              message: 2,
              recovered: true,
            },
            {
              number: 2,
              kind: 'Claude Code artifact',
              type: 'code',
              title: 'Parser',
              url: null,
              message: 4,
              recovered: true,
            },
            {
              number: 3,
              kind: 'other',
              type: 'link',
              title: 'A link that tries to run',
              url: 'javascript:window.__hostile=5',
              message: null,
              recovered: false,
            },
          ]
        : [],
    entries_cut: false,
  };
}

function page(uuid: string, url: URL): Response {
  const chat = header(uuid);
  if (!chat) return refuse(404, 'not_found', 'No such archived chat or artifact');
  const total = chat.messages;
  const from = url.searchParams.get('from');
  const before = url.searchParams.get('before');
  const part = url.searchParams.get('part');
  const size = HISTORY_ARCHIVE_LIMITS.pageMessages;
  let numbers: number[];
  if (part !== null && from !== null) {
    const n = Number(from);
    if (uuid !== TOOL_CHAT || n !== 3) return refuse(400, 'invalid_range', 'Not a range');
    const rest = restOfMessage(n);
    return json({ chat, total, first: n, last: n, messages: [rest] });
  }
  if (before !== null) {
    const end = Math.min(Number(before) - 1, total);
    const start = Math.max(1, end - size + 1);
    numbers = end >= 1 ? range(start, end) : [];
  } else {
    const start = from === null ? 1 : Number(from);
    numbers = start <= total ? range(start, Math.min(total, start + size - 1)) : [];
  }
  return json({
    chat,
    total,
    first: numbers[0] ?? null,
    last: numbers.at(-1) ?? null,
    messages: numbers.map((n) => message(uuid, n)),
  });
}

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function block(uuid: string, url: URL): Response {
  const offset = Number(url.searchParams.get('offset'));
  const length = Number(url.searchParams.get('length'));
  const [bytes, base, type] =
    uuid === TOOL_CHAT
      ? [toolPartBytes(), TOOL_PART_OFFSET, 'tool-result']
      : uuid === PROSE_CHAT
        ? [prosePartBytes(), PROSE_PART_OFFSET, 'prose']
        : [null, 0, null];
  const start = offset - base;
  if (!bytes || start < 0 || start + length > bytes.length) {
    return refuse(400, 'invalid_range', 'The range or cursor is not one this archive gave');
  }
  return new Response(bytes.slice(start, start + length), {
    headers: {
      'content-type': 'application/octet-stream',
      [HISTORY_ARCHIVE_PART_HEADER]: type!,
    },
  });
}

function artifact(uuid: string, n: number): Response {
  if (uuid !== TABLE_CHAT) return refuse(404, 'not_found', 'No such archived chat or artifact');
  if (n === 2) {
    return refuse(
      409,
      'artifacts_held',
      "This chat's artifacts are held from another version of it. Import again to write them.",
    );
  }
  return new Response('<p>Synthetic trip planner</p>\n', {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="trip-planner.html.txt"',
    },
  });
}

/** Where the preview keeps its import across a reload, so a reload finds it running. */
export interface ImportClock {
  now(): number;
  load(): string | null;
  save(value: string | null): void;
}

const memory = { value: null as string | null };
const defaultClock: ImportClock = {
  now: () => Date.now(),
  load: () =>
    typeof sessionStorage === 'undefined'
      ? memory.value
      : sessionStorage.getItem('puddle-preview-import'),
  save: (value) => {
    if (typeof sessionStorage === 'undefined') memory.value = value;
    else if (value === null) sessionStorage.removeItem('puddle-preview-import');
    else sessionStorage.setItem('puddle-preview-import', value);
  },
};

interface Started {
  id: string;
  account: number;
  started: number;
  cancelled: number | null;
}

/** The phases the preview's import moves through, by milliseconds since it started. */
export const IMPORT_TIMELINE = { reading: 2000, writing: 6000, finishing: 7000 } as const;
const IMPORT_TOTAL = 120;

function importState(started: Started, now: number): HistoryImport {
  const elapsed = now - started.started;
  const common = {
    id: started.id,
    profile_id: profile.id,
    account_id: started.account,
    bytes: Math.min(elapsed, IMPORT_TIMELINE.finishing) * 1000,
    error: null,
  };
  if (started.cancelled !== null) {
    return { ...common, state: 'cancelled', phase: null, done: 40, total: IMPORT_TOTAL };
  }
  if (elapsed < IMPORT_TIMELINE.reading) {
    return { ...common, state: 'running', phase: 'reading', done: 0, total: null };
  }
  if (elapsed < IMPORT_TIMELINE.writing) {
    const share =
      (elapsed - IMPORT_TIMELINE.reading) / (IMPORT_TIMELINE.writing - IMPORT_TIMELINE.reading);
    return {
      ...common,
      state: 'running',
      phase: 'writing',
      done: Math.floor(share * IMPORT_TOTAL),
      total: IMPORT_TOTAL,
    };
  }
  if (elapsed < IMPORT_TIMELINE.finishing) {
    return {
      ...common,
      state: 'running',
      phase: 'finishing',
      done: IMPORT_TOTAL,
      total: IMPORT_TOTAL,
    };
  }
  return { ...common, state: 'completed', phase: null, done: IMPORT_TOTAL, total: IMPORT_TOTAL };
}

function report(state: HistoryImport): HistoryImportReport {
  return {
    id: state.id,
    state: state.state === 'running' ? 'failed' : state.state,
    error: null,
    started: '2026-12-16T10:00:00.000Z',
    finished: '2026-12-16T10:00:07.000Z',
    counts: { new: 100, unchanged: 12, rerendered: 2, replaced: 1, superseded: 1, skipped: 4 },
    skipped: [
      { part: 1, index: 17, uuid: uuidOf(9001), reason: 'too_large' },
      { part: 1, index: 44, uuid: uuidOf(9002), reason: 'too_large' },
      { part: 2, index: 3, uuid: uuidOf(9003), reason: 'busy' },
    ],
    skipped_omitted: 1,
    unread: [{ part: 2, index: 9, uuid: null, reason: 'missing_uuid' }],
    unread_omitted: 0,
    artifacts: { written: 30, too_large: 1, path_too_long: 0, not_written: 0, held: 1 },
    chats: PAST_CHAT_COUNT,
    bytes_written: 7_000_000,
    members: {
      conversations_read: 120,
      ended_early: [{ part: 2, member: 'conversations.json', items: 61 }],
      wrong_shape: [],
      unopened: 0,
      omitted: 0,
    },
  };
}

type Listener = (event: unknown) => void;

/** The preview's archive and import, answering as a fork 88 host would. */
export class PastChatsFixture {
  private readonly listeners = new Set<Listener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The coverage a check last sent, which every later search reply carries (M11a). */
  private indexCoverage: HistoryIndexCoverage | null = null;

  constructor(private readonly clock: ImportClock = defaultClock) {}

  /**
   * Says an import changed the archive, as a host does when one ends: lets a
   * browser check see what an open chat does then. Nothing else calls it.
   */
  emitChanged(): void {
    this.emit({ t: 'history-changed', profile_id: profile.id });
  }

  /**
   * Says the search index's coverage moved, as a host does while its index
   * builds, and makes every later search reply carry it (M11a). Nothing else
   * calls it.
   */
  emitIndex(coverage: HistoryIndexCoverage): void {
    this.indexCoverage = coverage;
    this.emit({ t: 'history-index', profile_id: profile.id, coverage });
  }

  /** History events for the preview socket. */
  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    this.tick();
    return () => this.listeners.delete(listener);
  }

  private started(): Started | null {
    const raw = this.clock.load();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Started;
    } catch {
      return null;
    }
  }

  private emit(event: unknown): void {
    for (const listener of this.listeners) listener(event);
  }

  /** Sends the import's state every half second while it runs, as a host's events would. */
  private tick(): void {
    if (this.timer !== null || this.listeners.size === 0) return;
    const started = this.started();
    if (!started || importState(started, this.clock.now()).state !== 'running') return;
    this.timer = setInterval(() => {
      const current = this.started();
      const state = current ? importState(current, this.clock.now()) : null;
      if (state) this.emit({ t: 'history-import', profile_id: profile.id, import: state });
      if (!state || state.state !== 'running') {
        clearInterval(this.timer!);
        this.timer = null;
        if (state?.state === 'completed') {
          this.emit({ t: 'history-changed', profile_id: profile.id });
        }
      }
    }, 500);
  }

  private upload(body: unknown): Response {
    if (!(body instanceof FormData)) return refuse(400, 'invalid_upload', 'Not a form');
    const entries = [...body.entries()];
    const [first, ...files] = entries;
    if (!first || first[0] !== 'account_id' || typeof first[1] !== 'string') {
      return refuse(400, 'invalid_upload', 'The form starts with one account_id field');
    }
    const account = Number(first[1]);
    if (!chatProjectAccounts.some((entry) => entry.id === account)) {
      return refuse(400, 'invalid_account', "Choose one of this profile's accounts");
    }
    if (files.length === 0) return refuse(400, 'nothing_uploaded', 'No export was uploaded');
    if (files.some(([, value]) => typeof value === 'string' || !value.name.endsWith('.zip'))) {
      return refuse(400, 'history_import_not_zip', 'A part of the export is not a ZIP file');
    }
    const current = this.started();
    if (current && importState(current, this.clock.now()).state === 'running') {
      return refuse(409, 'history_import_running', 'An import of this profile is running');
    }
    const started: Started = {
      id: this.clock.now().toString(16).padStart(16, '0').slice(-16),
      account,
      started: this.clock.now(),
      cancelled: null,
    };
    this.clock.save(JSON.stringify(started));
    this.tick();
    return json(importState(started, this.clock.now()), 202);
  }

  answer(method: string, url: URL, body?: unknown): Response | null {
    const prefix = `/api/profiles/${profile.id}/history/`;
    const route = url.pathname;
    if (route.startsWith('/api/accounts') && method === 'GET') {
      // Only the archive asks for accounts with these: every other preview check keeps none.
      const archive = typeof location !== 'undefined' && location.pathname.startsWith('/archive');
      return archive ? json(chatProjectAccounts) : null;
    }
    if (!route.startsWith(prefix)) return null;
    const rest = route.slice(prefix.length);
    if (rest === 'imports' && method === 'POST') return this.upload(body);
    if (rest === 'imports' && method === 'GET') {
      const started = this.started();
      const state = started ? importState(started, this.clock.now()) : null;
      this.tick();
      return json({
        running: state?.state === 'running' ? state : null,
        last: state && state.state !== 'running' ? state : null,
      });
    }
    const one = /^imports\/([0-9a-f]{16})$/.exec(rest);
    if (one) {
      const started = this.started();
      if (!started || started.id !== one[1]) {
        return refuse(404, 'not_found', 'No such import of this profile');
      }
      if (method === 'DELETE') {
        if (started.cancelled === null) {
          this.clock.save(JSON.stringify({ ...started, cancelled: this.clock.now() }));
        }
        return new Response(null, { status: 204 });
      }
      const state = importState(this.started()!, this.clock.now());
      return json({ import: state, report: state.state === 'running' ? null : report(state) });
    }
    if (method !== 'GET') return null;
    if (rest === 'search') return answerHistorySearch(url, this.indexCoverage);
    if (rest === 'archive') return list(url);
    const chat = /^archive\/([0-9a-f-]{36})(?:\/(block|artifacts\/(\d+)))?$/.exec(rest);
    if (!chat) return null;
    const uuid = chat[1]!;
    if (chat[2] === 'block') return block(uuid, url);
    if (chat[3]) return artifact(uuid, Number(chat[3]));
    return page(uuid, url);
  }
}

export const pastChats = new PastChatsFixture();

// A browser check's way to send that event, only in the preview.
(globalThis as { __previewHistoryChanged?: () => void }).__previewHistoryChanged = () =>
  pastChats.emitChanged();
// And its way to send the search index's coverage (M11a).
(
  globalThis as { __previewHistoryIndex?: (coverage: HistoryIndexCoverage) => void }
).__previewHistoryIndex = (coverage) => pastChats.emitIndex(coverage);
