import { Cut } from '../../../sessions/transcript/bounded-json.js';

/**
 * Reading Claude Code transcript records (roadmap chat-mode 3.2). The record
 * types and keys come from the structure-only survey of desktop-app files
 * (`docs/history/reports/2026-12-06-claude-transcript-format.md` sections 1 to 4).
 * Whether the 2.1.303 CLI writes the same shapes is fact R1, unconfirmed.
 *
 * Records reach this module from the bounded line reader, so a value may be a
 * `Cut` standing in for a string, array, deep container or number that was
 * not kept whole. Every accessor here treats a `Cut` as what it replaced.
 */

/**
 * Record types outside the conversation that are bookkeeping: counted as
 * hidden and never projected, and skipped without being built when their
 * line is over 64 KiB. A named allow list: a type not listed here still
 * shows as `unknown`, so nothing Puddle does not know vanishes.
 *
 * `permission-mode` is the CLI's own record, outside the desktop-app survey.
 * Claude Code 2.1.303 wrote one after every turn on a real account
 * (2026-12-11, K17). Only its type was seen, so nothing reads its keys. The
 * chat shows no permission mode, and the terminal shows the current one.
 */
export const CLAUDE_HOUSEKEEPING_TYPES: readonly string[] = Object.freeze([
  'queue-operation',
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'custom-title',
  'last-prompt',
  'atis-latch',
  'agent-name',
  'ai-title',
  'mode',
  'permission-mode',
  'relocated',
  'file-history-delta',
  'file-history-snapshot',
  'tools-used',
  'cost-state',
  'artifact-autoreact-ledger',
  'artifact-comment-monitor',
  'started',
  'result',
  'launched',
]);

/**
 * `system` record subtypes that are bookkeeping, hidden under the label
 * `system:<subtype>`: hook summaries and informational notes from the survey,
 * and `turn_duration`, which Claude Code 2.1.303 wrote after every turn on a
 * real account (2026-12-11, K17). Any subtype the projection does not read
 * (it reads a compaction, an API error and a recap) shows as `unknown`.
 */
export const CLAUDE_HIDDEN_SYSTEM_SUBTYPES: readonly string[] = Object.freeze([
  'stop_hook_summary',
  'informational',
  'turn_duration',
]);

const hiddenSystem: ReadonlySet<string> = new Set(CLAUDE_HIDDEN_SYSTEM_SUBTYPES);

/**
 * The `system` subtype of the recap Claude Code 2.1.303 writes when a
 * conversation is taken up again after a pause, its `content` a string of a
 * few hundred characters (finding R4, read from three test-home transcripts,
 * structure only). It projects as a `recap` entry.
 */
export const CLAUDE_RECAP_SUBTYPE = 'away_summary';

/** Whether a `system` record of this subtype is hidden whatever it holds. */
export function isClaudeHiddenSystemSubtype(subtype: string): boolean {
  return hiddenSystem.has(subtype);
}

const housekeeping: ReadonlySet<string> = new Set(CLAUDE_HOUSEKEEPING_TYPES);

/**
 * `frame-link` sits outside the chain and between turns, and what it marks is
 * fact R23. It is hidden and counted by type until then.
 */
export const CLAUDE_FRAME_LINK = 'frame-link';

/** Whether a record of this type is hidden whatever it holds. */
export function isClaudeHiddenType(type: string): boolean {
  return housekeeping.has(type) || type === CLAUDE_FRAME_LINK;
}

/** For the line reader's `skipType`: lines of these types are never built. */
export function claudeSkipType(type: string): boolean {
  return isClaudeHiddenType(type);
}

export type JsonObject = Record<string, unknown>;

/** A plain object, not an array and not a `Cut`. */
export function isObject(value: unknown): value is JsonObject {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Cut)
  );
}

/** The items of an array, without the trailing `Cut` that counts items left out. */
export function items(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => !(item instanceof Cut && item.kind === 'array'));
}

/** A whole string, or the head and exact size of a cut one. */
export interface Text {
  text: string;
  bytes: number;
  cut: boolean;
}

export function textOf(value: unknown): Text | null {
  if (typeof value === 'string') {
    return { text: value, bytes: Buffer.byteLength(value, 'utf8'), cut: false };
  }
  if (value instanceof Cut && value.kind === 'string') {
    return { text: value.head, bytes: value.bytes, cut: true };
  }
  return null;
}

/** The longest prefix within `maxBytes` of UTF-8 that never splits a character. */
export function headBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    const pair = code >= 0xd800 && code <= 0xdbff && index + 1 < text.length;
    const size = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + size > maxBytes) break;
    bytes += size;
    index += pair ? 2 : 1;
  }
  return text.slice(0, index);
}

/** The longest suffix within `maxBytes` of UTF-8 that never splits a character. */
export function tailBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let bytes = 0;
  let index = text.length;
  while (index > 0) {
    const code = text.charCodeAt(index - 1);
    const pair = code >= 0xdc00 && code <= 0xdfff && index - 2 >= 0;
    const size = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + size > maxBytes) break;
    bytes += size;
    index -= pair ? 2 : 1;
  }
  return text.slice(index);
}

/** A text cut to `maxBytes`, keeping the exact size of the whole. */
export function boundedText(value: unknown, maxBytes: number): Text | null {
  const text = textOf(value);
  if (!text) return null;
  const head = headBytes(text.text, maxBytes);
  return { text: head, bytes: text.bytes, cut: text.cut || head.length < text.text.length };
}

/** A string kept only when whole and at most `maxChars` long, such as an id. */
export function ident(value: unknown, maxChars: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxChars ? value : null;
}

/** A string, or a cut string's head, cut to `maxBytes`. Null when absent or empty. */
export function label(value: unknown, maxBytes: number): string | null {
  const text = textOf(value);
  if (!text || !text.text) return null;
  return headBytes(text.text, maxBytes);
}

/** The first non-blank line of a text, trimmed and cut to `maxBytes`. */
export function firstLine(value: unknown, maxBytes: number): string | null {
  const text = textOf(value)?.text;
  if (!text) return null;
  const line = text.split(/\r?\n/).find((part) => part.trim() !== '');
  return line ? headBytes(line.trim(), maxBytes) : null;
}

/** A safe non-negative integer, else null. */
export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A finite non-negative number, else null. */
export function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** An ISO-like timestamp string that parses, else null. */
export function timestamp(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value))
    ? value
    : null;
}

/**
 * The text of a message's content: the string itself, or its text blocks
 * joined by newlines. Shared by the attention preview so it agrees with what
 * the chat shows as the message's text.
 */
export function claudeContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return items(content)
    .filter((block): block is JsonObject => isObject(block) && block.type === 'text')
    .map((block) => block.text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n');
}

/**
 * The leaf a `last-prompt` record names as the newest record of the active
 * chain (`leafUuid`, `transcript-format.md` sections 8 and 9). Null for any
 * other record.
 */
export function claudeLeafUuid(value: unknown): string | null {
  if (!isObject(value) || value.type !== 'last-prompt') return null;
  return ident(value.leafUuid, UUID_CHARS);
}

/** The roles the active-chain walk distinguishes. */
export type ClaudeChainRole = 'user' | 'assistant' | 'tool_result' | 'attachment' | 'system';

/**
 * What the active-chain walk (roadmap 3.3) needs from one record: its uuid,
 * its parent, the logical parent a compaction boundary bridges to, whether it
 * is a sidechain record, the API response it belongs to and its role. Null
 * for records outside the conversation tree.
 */
export interface ClaudeChainLink {
  uuid: string;
  parent: string | null;
  logical_parent: string | null;
  sidechain: boolean;
  message_id: string | null;
  role: ClaudeChainRole;
}

const UUID_CHARS = 128;

export function claudeChainLink(value: unknown): ClaudeChainLink | null {
  if (!isObject(value)) return null;
  const type = value.type;
  if (type !== 'user' && type !== 'assistant' && type !== 'system' && type !== 'attachment') {
    return null;
  }
  const uuid = ident(value.uuid, UUID_CHARS);
  if (!uuid) return null;
  const message = isObject(value.message) ? value.message : null;
  let role: ClaudeChainRole = type;
  if (type === 'user' && message) {
    const content = items(message.content);
    if (
      content.length > 0 &&
      content.every((block) => isObject(block) && block.type === 'tool_result')
    ) {
      role = 'tool_result';
    }
  }
  return {
    uuid,
    parent: ident(value.parentUuid, UUID_CHARS),
    logical_parent: ident(value.logicalParentUuid, UUID_CHARS),
    sidechain: value.isSidechain === true,
    message_id: type === 'assistant' && message ? ident(message.id, UUID_CHARS) : null,
    role,
  };
}
