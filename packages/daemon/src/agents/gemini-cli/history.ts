import { open } from 'node:fs/promises';
import { lastJsonlOutput, transcriptTimestamp } from '../notification-output.js';

const HEADER_BYTES = 64 * 1024;

/** What one Gemini chat file shows about its conversation, from a bounded read. */
export interface GeminiChat {
  /** The full native id, read from the chat's first record only; null when it names none. */
  id: string | null;
  /** `id`, or the caller's fallback for a chat whose first record names none. */
  ref: string;
  /**
   * Read completely, and nothing in it is resumable by Gemini's own rule. An
   * unreadable, unfamiliar or larger chat is never empty: it is kept.
   */
  empty: boolean;
  /** The first record says the chat belongs to a subagent, which Gemini never resumes. */
  subagent: boolean;
  /** The newest user message time in a fully read chat, or a JSONL tail (upstream 055). */
  lastPromptAt?: string;
}

const cache = new Map<string, GeminiChat & { size: number; mtimeMs: number }>();

/**
 * Gemini's chat files are `session-<time>-<short id>.json[l]` in a project's
 * `chats/` directory (0.73.0: `session-<ISO minute>-<first 8 of the id>.jsonl`,
 * with a counter before the short id on a collision). Its logs, checkpoints and
 * temporary or unreadable copies sit beside them under other names, and a
 * subagent's chats live in a subdirectory: none of those is a conversation.
 */
export function isGeminiChatFile(name: string): boolean {
  return name.startsWith('session-') && /\.jsonl?$/.test(name);
}

/**
 * Bounded inspection of one chat file, cached by size and modification time.
 *
 * Emptiness follows Gemini CLI 0.73.0's own resumability rule, read in its
 * bundle (chunk-ZNXJHYID.js: createJsonlRecordAccumulator in metadata mode,
 * which `--resume` lists sessions with, and isResumableMessageRecord): a user
 * message counts unless its text is blank or starts with `/`, `?`,
 * `<session_context>` or `<hook_context>`, and a reply counts when it has text,
 * tool calls or thoughts. `$set` rows are metadata (one carrying `messages`
 * replaces them), `$rewindTo` removes its target and everything after it (or
 * every message when the target is unknown), and `$patch` removes messages,
 * changes their text or reorders them. Records Gemini does not write, or cannot be read, count as
 * content, so a chat is declared empty only when that is certain.
 */
export async function geminiHistory(
  path: string,
  fallbackRef: string,
  stats: { size: number; mtimeMs: number },
): Promise<GeminiChat> {
  const cached = cache.get(path);
  if (cached?.size === stats.size && cached.mtimeMs === stats.mtimeMs)
    return {
      id: cached.id,
      ref: cached.ref,
      empty: cached.empty,
      subagent: cached.subagent,
      ...(cached.lastPromptAt && { lastPromptAt: cached.lastPromptAt }),
    };
  const file = await open(path, 'r');
  let text: string;
  let complete: boolean;
  try {
    const buffer = Buffer.alloc(Math.min(stats.size, HEADER_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    text = buffer.toString('utf8', 0, bytesRead);
    complete = bytesRead === stats.size;
  } finally {
    await file.close();
  }
  let records: unknown[];
  const content = new ChatContent();
  try {
    // A legacy chat is one JSON document; so is a JSONL chat of one line.
    records = [JSON.parse(text)];
  } catch {
    records = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        // Gemini skips a line it cannot read; a truncated read must not look empty.
        content.unknown = true;
      }
    }
  }
  // The first record names the chat. A legacy chat larger than the window still
  // starts with it, as does the metadata line Gemini writes first in JSONL.
  const leading = /^\s*\{\s*"sessionId"\s*:\s*("(?:\\.|[^"\\])*")/.exec(text);
  const first = records[0];
  let id: string | null = leading ? (JSON.parse(leading[1]!) as string) : null;
  if (id === null && isRecord(first) && typeof first.sessionId === 'string') id = first.sessionId;
  if (id === '') id = null;
  const subagent = isRecord(first) && first.kind === 'subagent';
  for (const record of records) content.apply(record);
  let lastPromptAt = complete ? lastUserTime(records) : undefined;
  if (!complete && path.endsWith('.jsonl')) {
    lastPromptAt =
      (await lastJsonlOutput(path, (row) =>
        row.type === 'user' ? transcriptTimestamp(row.timestamp) : undefined,
      ).catch(() => null)) ?? undefined;
  }
  const result = {
    id,
    ref: id ?? fallbackRef,
    empty: complete && !content.resumable(),
    subagent,
    ...(lastPromptAt && { lastPromptAt }),
  };
  cache.delete(path);
  cache.set(path, { ...result, size: stats.size, mtimeMs: stats.mtimeMs });
  if (cache.size > 4096) cache.delete(cache.keys().next().value!);
  return result;
}

/** The newest user message time in records read whole, legacy and $set message lists included. */
function lastUserTime(records: unknown[]): string | undefined {
  let last: string | undefined;
  const visit = (row: unknown): void => {
    if (!isRecord(row)) return;
    if (Array.isArray(row.messages)) for (const message of row.messages) visit(message);
    if (isRecord(row.$set) && Array.isArray(row.$set.messages))
      for (const message of row.$set.messages) visit(message);
    if (row.type === 'user') last = transcriptTimestamp(row.timestamp) ?? last;
  };
  for (const record of records) visit(record);
  return last;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The messages Gemini would load, as their resumability only. */
class ChatContent {
  /** Something was not understood: the chat is kept whatever else it holds. */
  unknown = false;
  private readonly order: string[] = [];
  private readonly kinds = new Map<string, { user: boolean; resumable: boolean }>();
  private anonymous = 0;

  resumable(): boolean {
    return this.unknown || [...this.kinds.values()].some((kind) => kind.resumable);
  }

  apply(value: unknown): void {
    if (!isRecord(value)) {
      this.unknown = true;
    } else if (typeof value.$rewindTo === 'string') {
      this.rewind(value.$rewindTo);
    } else if (isRecord(value.$patch)) {
      this.patch(value.$patch);
    } else if (typeof value.id === 'string') {
      this.message(value);
    } else if (isRecord(value.$set)) {
      // Metadata only, unless it replaces the messages.
      if (Array.isArray(value.$set.messages)) {
        this.order.length = 0;
        this.kinds.clear();
        for (const message of value.$set.messages) this.contained(message);
      }
    } else if (typeof value.sessionId === 'string') {
      // The metadata record; a legacy chat carries its messages in it.
      if (Array.isArray(value.messages))
        for (const message of value.messages) this.contained(message);
    } else if ('type' in value) {
      // A message without an id is not a shape Gemini writes: keep its content.
      this.message(value);
    } else {
      this.unknown = true;
    }
  }

  private contained(message: unknown): void {
    if (isRecord(message)) this.message(message);
    else this.unknown = true;
  }

  private message(row: Record<string, unknown>): void {
    const key = typeof row.id === 'string' ? row.id : `\u0000${this.anonymous++}`;
    if (!this.kinds.has(key)) this.order.push(key);
    this.kinds.set(key, { user: row.type === 'user', resumable: resumableMessage(row) });
  }

  private rewind(target: string): void {
    const index = this.order.indexOf(target);
    const removed = index === -1 ? this.order.splice(0) : this.order.splice(index);
    for (const key of removed) this.kinds.delete(key);
  }

  private patch(patch: Record<string, unknown>): void {
    const single = (update: unknown) => {
      if (!isRecord(update) || typeof update.id !== 'string') return;
      if (!('content' in update) || update.content === undefined) return;
      const kind = this.kinds.get(update.id);
      if (!kind) return;
      const text = partText(update.content).trim();
      if (kind.user) kind.resumable = !ignoredUserText(text);
      else if (text.length > 0) kind.resumable = true;
    };
    single(patch);
    if (Array.isArray(patch.updates)) for (const update of patch.updates) single(update);
    if (Array.isArray(patch.removeIds))
      for (const id of patch.removeIds) {
        if (typeof id !== 'string') continue;
        const index = this.order.indexOf(id);
        if (index !== -1) this.order.splice(index, 1);
        this.kinds.delete(id);
      }
    // A reorder, which decides what a later `$rewindTo` removes: the ids not
    // listed keep their order and come first, then the listed known ids in the
    // order given, as Gemini's metadata mode does.
    if (Array.isArray(patch.orderIds)) {
      const listed = new Set<string>();
      const ordered: string[] = [];
      for (const id of patch.orderIds)
        if (typeof id === 'string' && this.kinds.has(id)) {
          listed.add(id);
          ordered.push(id);
        }
      const rest = this.order.filter((id) => !listed.has(id));
      this.order.length = 0;
      this.order.push(...rest, ...ordered);
    }
  }
}

function resumableMessage(row: Record<string, unknown>): boolean {
  const text = partText(row.content).trim();
  switch (row.type) {
    case 'user':
      return !ignoredUserText(text);
    case 'gemini':
      return (
        text.length > 0 ||
        (Array.isArray(row.toolCalls) && row.toolCalls.length > 0) ||
        (Array.isArray(row.thoughts) && row.thoughts.length > 0)
      );
    case 'info':
    case 'warning':
    case 'error':
      return false;
    default:
      // A type Gemini 0.73.0 does not write: keep it.
      return true;
  }
}

/** isIgnoredUserContent in Gemini CLI 0.73.0. */
function ignoredUserText(trimmed: string): boolean {
  return (
    trimmed.length === 0 ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('?') ||
    trimmed.startsWith('<session_context>') ||
    trimmed.startsWith('<hook_context>')
  );
}

const VERBOSE_PARTS = [
  'videoMetadata',
  'thought',
  'codeExecutionResult',
  'executableCode',
  'fileData',
  'functionCall',
  'functionResponse',
  'inlineData',
] as const;

/**
 * Gemini's verbose part text (partToString with `verbose`): a media, code or
 * function part reads as a bracketed label, which is content. A part shape it
 * does not know reads as content too here, where Gemini would read nothing.
 */
function partText(value: unknown): string {
  if (value === undefined || value === null || value === '' || value === false) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(partText).join('');
  if (!isRecord(value)) return '[part]';
  for (const key of VERBOSE_PARTS) if (value[key] !== undefined) return `[${key}]`;
  if (typeof value.text === 'string') return value.text;
  return Object.keys(value).length === 0 ? '' : '[part]';
}
