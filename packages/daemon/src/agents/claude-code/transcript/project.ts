import { TRANSCRIPT_LIMITS, type TranscriptEntry } from '@puddle/shared';
import { Cut } from '../../../sessions/transcript/bounded-json.js';
import type { TranscriptLine } from '../../../sessions/transcript/lines.js';
import { sortedKeyJson } from '../sorted-key-sha256.js';
import { claudeUsageScopes } from '../usage-scopes.js';
import { createHash } from 'node:crypto';
import {
  amount,
  boundedText,
  CLAUDE_RECAP_SUBTYPE,
  count,
  firstLine,
  headBytes,
  ident,
  isClaudeHiddenSystemSubtype,
  isClaudeHiddenType,
  isObject,
  items,
  label,
  tailBytes,
  textOf,
  timestamp,
  type JsonObject,
  type Text,
} from './records.js';
import {
  CLAUDE_SYNTHETIC_LABEL,
  isClaudeInterruptedDenial,
  isClaudeNoResponseReply,
} from './synthetic.js';
import { claudeTaskNoticeText, isClaudeTaskNotice } from './task-notice.js';

/**
 * Claude Code transcript projection (roadmap chat-mode 3.2 and 3.4): one line
 * from the bounded reader becomes zero or more typed entries, plus a label for
 * everything it hides so the page can count it. Pure and synchronous.
 *
 * Built against the structure-only survey of files the desktop app wrote at
 * 2.1.284 to 2.1.330 (`docs/history/reports/2026-12-06-claude-transcript-format.md`).
 * Not checked against the 2.1.303 CLI (fact R1). Shapes still unconfirmed:
 * the CLI's record types and whether `thinking` holds text (R1), which result
 * key carries a subagent's id (R6, `toolUseResult.agentId` assumed), the
 * interrupt marker (R13), the unit of `quotaLimits.resetsAt` (R14, seconds
 * assumed below 1e11, else milliseconds), queued input (R16), image blocks
 * (R20), what `frame-link` marks (R23) and the key naming a `tool_reference`
 * item (`tool_name` assumed, then `name`).
 *
 * Never projected: thinking signatures, `requestId`, `accountUuid`, `cwd`,
 * `gitBranch`, image and document data, the raw `toolUseResult` (only its
 * `interrupted` flag and `agentId` are read) and the bodies of housekeeping
 * records. A result record's `toolDenialKind` is read only for `interrupted`,
 * and Claude Code's placeholder reply is hidden (`synthetic.ts`, K20).
 */

export interface ClaudeProjection {
  entries: TranscriptEntry[];
  /** One label per hidden record or block, such as `meta` or `attachment:date`. */
  hidden: string[];
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Body = DistributiveOmit<
  TranscriptEntry,
  'id' | 'cursor' | 'uuid' | 'parent' | 'at' | 'version' | 'branch'
>;
type MessagePart = Extract<TranscriptEntry, { kind: 'message' }>['parts'][number];
type ToolResultBody = Extract<Body, { kind: 'tool_result' }>;

const L = TRANSCRIPT_LIMITS;
const LABEL_BYTES = 64;

const hiddenLabel = (text: string) => headBytes(text, LABEL_BYTES);

interface Collected {
  bodies: Body[];
  hidden: string[];
}

export function projectClaudeLine(line: TranscriptLine, cursor: string): ClaudeProjection {
  const anonymous = { cursor, uuid: null, parent: null, at: null, version: null, branch: null };
  const id = `o${line.offset}`;
  switch (line.kind) {
    case 'oversized':
      return { entries: [{ id, ...anonymous, kind: 'oversized', bytes: line.bytes }], hidden: [] };
    case 'skipped':
      return { entries: [], hidden: [hiddenLabel(line.type)] };
    case 'invalid':
      return {
        entries: [{ id, ...anonymous, kind: 'unknown', type: 'invalid', bytes: line.bytes }],
        hidden: [],
      };
    case 'record':
      break;
  }
  const record = line.value;
  if (!isObject(record)) {
    return {
      entries: [{ id, ...anonymous, kind: 'unknown', type: 'invalid', bytes: line.bytes }],
      hidden: [],
    };
  }
  const common = {
    cursor,
    uuid: ident(record.uuid, L.uuidChars),
    parent: ident(record.parentUuid, L.uuidChars),
    at: timestamp(record.timestamp),
    version: ident(record.version, L.versionChars),
    branch: null,
  };
  const { bodies, hidden } = collect(record, line);
  const base = common.uuid ?? id;
  const entries = bodies.map(
    (body, index) =>
      ({
        id: bodies.length === 1 ? base : `${base}:${index}`,
        ...common,
        ...body,
      }) as TranscriptEntry,
  );
  return { entries, hidden };
}

type RecordLine = Extract<TranscriptLine, { kind: 'record' }>;

function collect(record: JsonObject, line: RecordLine): Collected {
  const type = typeof record.type === 'string' ? record.type : null;
  if (type === null) return { bodies: [unknown('untyped', line.bytes)], hidden: [] };
  if (isClaudeHiddenType(type)) return { bodies: [], hidden: [hiddenLabel(type)] };
  let out: Collected;
  switch (type) {
    case 'user':
      out = user(record, line);
      break;
    case 'assistant':
      out = assistant(record, line);
      break;
    case 'system':
      out = system(record, line.bytes);
      break;
    case 'attachment':
      out = attachment(record, line.bytes);
      break;
    default:
      return { bodies: [unknown(type, line.bytes)], hidden: [] };
  }
  if (line.omitted) markOmitted(out);
  return out;
}

/**
 * The reader dropped values from this record without leaving a `Cut` (its
 * budget ran out). Nothing says which, so the record is counted as cut and the
 * last message text is marked cut: the page never shows it as complete.
 * Tool results on such a line are already marked cut.
 */
function markOmitted(out: Collected): void {
  out.hidden.push('record:cut');
  const last = out.bodies.at(-1);
  if (last?.kind !== 'message') return;
  for (let index = last.parts.length - 1; index >= 0; index -= 1) {
    const part = last.parts[index]!;
    if (part.type === 'text' || part.type === 'thinking') {
      part.cut = true;
      return;
    }
  }
}

/** One hidden `block:cut` per array the reader cut, so dropped blocks are counted. */
function countCutBlocks(content: unknown, hidden: string[]): void {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (item instanceof Cut && item.kind === 'array') hidden.push('block:cut');
  }
}

const unknown = (type: string, bytes: number): Body => ({
  kind: 'unknown',
  type: headBytes(type, L.typeChars),
  bytes,
});

// ---------------------------------------------------------------- user records

/** The text of an in-band tag such as `<command-name>`, to its end tag or the end of the text. */
function tagContent(text: string, tag: string): string | null {
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start < 0) return null;
  const from = start + open.length;
  const end = text.indexOf(`</${tag}>`, from);
  return (end < 0 ? text.slice(from) : text.slice(from, end)).trim();
}

const COMMAND_PREFIXES = [
  '<command-name>',
  '<command-message>',
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<bash-input>',
  '<bash-stdout>',
  '<bash-stderr>',
];
const INTERRUPTED = '[Request interrupted by user';

/**
 * A slash command or its output, written as tagged user text (often with
 * `isMeta`). Bash mode (`!ls` in the CLI) is assumed to be written the same
 * way, as `<bash-input>` and then `<bash-stdout>` with `<bash-stderr>`. Those
 * tags are outside the desktop-app survey (R1). The input projects with the
 * name `!` and the command as its args.
 */
function command(text: string, textCut = false): Body | null {
  const start = text.trimStart();
  if (!COMMAND_PREFIXES.some((prefix) => start.startsWith(prefix))) return null;
  const bash = tagContent(start, 'bash-input');
  const name = bash
    ? '!'
    : tagContent(start, 'command-name') || tagContent(start, 'command-message');
  const args = bash || tagContent(start, 'command-args');
  // An empty stdout tag beside a stderr one shows the stderr.
  const output =
    tagContent(start, 'local-command-stdout') ||
    tagContent(start, 'local-command-stderr') ||
    tagContent(start, 'bash-stdout') ||
    tagContent(start, 'bash-stderr');
  const outputHead = output ? headBytes(output, L.commandOutputBytes) : null;
  return {
    kind: 'command',
    name: name ? headBytes(name, L.commandNameChars) : null,
    args: args ? headBytes(args, L.commandArgsBytes) : null,
    output_head: outputHead,
    // A record the reader cut may have lost the output's end too (fork 58).
    output_cut:
      outputHead !== null && output !== null && (textCut || outputHead.length < output.length),
  };
}

/** Tagged user text other than commands: a body, a hidden label, or null for plain text. */
function tagged(text: string): Body | { hidden: string } | null {
  const start = text.trimStart();
  if (start.startsWith('<system-reminder>')) return { hidden: 'system-reminder' };
  if (start.startsWith('<local-command-caveat>')) return { hidden: 'command-caveat' };
  if (isClaudeTaskNotice(start)) return taskNotice(start);
  if (start.startsWith(INTERRUPTED)) {
    const rest = start
      .slice(INTERRUPTED.length)
      .replace(/\]\s*$/, '')
      .trim();
    return { kind: 'marker', marker: 'interrupted', detail: rest ? headBytes(rest, 256) : null };
  }
  return null;
}

/** A background task's notice, read plainly: never its raw tags (K17). */
const taskNotice = (text: string): Body => ({
  kind: 'notice',
  notice: 'task',
  text_head: claudeTaskNoticeText(text),
});

const userMessage = (parts: MessagePart[]): Body => ({
  kind: 'message',
  role: 'user',
  parts,
  message_id: null,
  model: null,
  stop_reason: null,
  thinking_ms: null,
});

function textPart(text: Text | null, maxBytes: number): MessagePart {
  const head = text ? headBytes(text.text, maxBytes) : '';
  return {
    type: 'text',
    text: head,
    bytes: text?.bytes ?? 0,
    cut: text ? text.cut || head.length < text.text.length : false,
  };
}

function imagePart(block: JsonObject): MessagePart {
  const source = isObject(block.source) ? block.source : {};
  const data = textOf(source.data);
  let bytes: number | null = null;
  if (data) {
    const padding = data.cut ? 0 : (/=*$/.exec(data.text)?.[0].length ?? 0);
    bytes = Math.max(0, Math.floor((data.bytes * 3) / 4) - padding);
  }
  return { type: 'image', media_type: label(source.media_type, L.mediaTypeChars), bytes };
}

function user(record: JsonObject, line: RecordLine): Collected {
  const bytes = line.bytes;
  const message = isObject(record.message) ? record.message : null;
  const content = message?.content;
  const text = textOf(content);
  if (text) {
    const asCommand = command(text.text, text.cut);
    if (asCommand) return { bodies: [asCommand], hidden: [] };
    if (record.isCompactSummary === true) return { bodies: [compactSummary(text)], hidden: [] };
    if (record.isMeta === true) return { bodies: [], hidden: ['meta'] };
    const special = tagged(text.text);
    if (special && 'hidden' in special) return { bodies: [], hidden: [special.hidden] };
    if (special) return { bodies: [special], hidden: [] };
    return { bodies: [userMessage([textPart(text, L.textBytes)])], hidden: [] };
  }
  if (!Array.isArray(content)) return { bodies: [unknown('user', bytes)], hidden: [] };
  const blocks = items(content);
  if (record.isCompactSummary === true) {
    const first = blocks.find((block) => isObject(block) && block.type === 'text');
    return { bodies: [compactSummary(isObject(first) ? textOf(first.text) : null)], hidden: [] };
  }
  if (record.isMeta === true) {
    const first = blocks[0];
    const firstText = isObject(first) && first.type === 'text' ? textOf(first.text) : null;
    const asCommand = firstText ? command(firstText.text, firstText.cut) : null;
    return asCommand ? { bodies: [asCommand], hidden: [] } : { bodies: [], hidden: ['meta'] };
  }
  const out: Collected = { bodies: [], hidden: [] };
  countCutBlocks(content, out.hidden);
  const results: ToolResultBody[] = [];
  let parts: MessagePart[] = [];
  const flush = () => {
    if (parts.length > 0) out.bodies.push(userMessage(parts));
    parts = [];
  };
  for (const block of blocks) {
    if (!isObject(block)) {
      flush();
      out.bodies.push(unknown('block:invalid', 0));
      continue;
    }
    if (block.type === 'text') {
      const blockText = textOf(block.text);
      const special = blockText
        ? (command(blockText.text, blockText.cut) ?? tagged(blockText.text))
        : null;
      if (special && 'hidden' in special) {
        out.hidden.push(special.hidden);
      } else if (special) {
        flush();
        out.bodies.push(special);
      } else {
        addPart(parts, textPart(blockText, L.textBytes), out);
      }
    } else if (block.type === 'image') {
      addPart(parts, imagePart(block), out);
    } else if (block.type === 'tool_result') {
      flush();
      const result = toolResult(block, line.omitted);
      results.push(result);
      out.bodies.push(result);
    } else {
      flush();
      out.bodies.push(
        unknown(`block:${typeof block.type === 'string' ? block.type : 'invalid'}`, 0),
      );
    }
  }
  flush();
  applyToolUseResult(record.toolUseResult, results);
  // Claude Code's own result for a call that was cut short, written when the
  // conversation goes on (K20): its record says so, whatever its text.
  if (isClaudeInterruptedDenial(record)) for (const result of results) result.interrupted = true;
  return out;
}

function addPart(parts: MessagePart[], part: MessagePart, out: Collected): void {
  if (parts.length < L.parts) parts.push(part);
  else out.hidden.push('block:overflow');
}

function compactSummary(text: Text | null): Body {
  const detail = text?.text ? headBytes(text.text, L.markerDetailBytes) : null;
  // The reader may have cut the summary before this bound did (fork 58).
  const cut = text !== null && detail !== null && (text.cut || detail.length < text.text.length);
  return { kind: 'marker', marker: 'compact_summary', detail, detail_cut: cut };
}

/**
 * The bounded head and tail of a tool result's text, and what else it held.
 * `omitted`: the reader dropped values from this record without a `Cut`.
 */
function toolResult(block: JsonObject, omitted: boolean): ToolResultBody {
  const texts: Text[] = [];
  let images = 0;
  let unknownItems = 0;
  const references: string[] = [];
  const mediaTypes: string[] = [];
  let documents = 0;
  const content = block.content;
  const whole = textOf(content);
  if (whole) texts.push(whole);
  for (const item of items(content)) {
    if (!isObject(item)) {
      unknownItems += 1;
    } else if (item.type === 'text') {
      const text = textOf(item.text);
      if (text) texts.push(text);
    } else if (item.type === 'image') {
      images += 1;
    } else if (item.type === 'tool_reference') {
      const name = label(item.tool_name ?? item.name, L.referenceChars);
      if (name && references.length < L.references) references.push(name);
    } else if (item.type === 'document') {
      documents += 1;
      const source = isObject(item.source) ? item.source : {};
      const media = label(source.media_type, L.mediaTypeChars);
      if (media && mediaTypes.length < L.documentTypes && !mediaTypes.includes(media)) {
        mediaTypes.push(media);
      }
    } else {
      unknownItems += 1;
    }
  }
  // Tool output normalises \r\n for display. The size counts the text as written.
  const totalBytes =
    texts.reduce((sum, text) => sum + text.bytes, 0) + Math.max(0, texts.length - 1);
  // Cut when a text was cut, items were left out of the list (an array Cut), or
  // the reader dropped values from the record unmarked.
  const droppedItems =
    Array.isArray(content) && content.some((item) => item instanceof Cut && item.kind === 'array');
  const cut = omitted || droppedItems || texts.some((text) => text.cut);
  const joined = texts.map((text) => text.text.replace(/\r\n/g, '\n')).join('\n');
  const head = headBytes(joined, L.resultHeadBytes);
  // A cut result has no known end, so it has no tail.
  const rest = cut ? '' : joined.slice(head.length);
  const tail = tailBytes(rest, L.resultTailBytes);
  return {
    kind: 'tool_result',
    tool_id: label(block.tool_use_id, L.uuidChars) ?? '',
    is_error: block.is_error === true,
    head,
    tail,
    cut,
    // The browser cannot tell from `total_bytes`, which counts \r\n (fork 58).
    gap: tail.length < rest.length,
    total_bytes: totalBytes,
    images,
    references,
    documents: { count: documents, media_types: mediaTypes },
    unknown_items: unknownItems,
    interrupted: false,
    agent_id: null,
  };
}

const AGENT_ID = /^[0-9a-f]{1,64}$/;

/**
 * Reads only `interrupted` and `agentId` from the record-level structured
 * result. An interrupted result carries the flag and adds no marker: the note
 * Claude writes after it becomes the one `interrupted` marker (R13).
 */
function applyToolUseResult(value: unknown, results: ToolResultBody[]): void {
  if (!isObject(value) || results.length === 0) return;
  if (value.interrupted === true) {
    for (const result of results) result.interrupted = true;
  }
  // Which key carries the subagent's id is fact R6. One result per record is the
  // surveyed shape, so the id is only attached when it cannot be ambiguous.
  const agentId = value.agentId;
  if (results.length === 1 && typeof agentId === 'string' && AGENT_ID.test(agentId)) {
    results[0]!.agent_id = agentId;
  }
}

// ----------------------------------------------------------- assistant records

const ERROR_KINDS = new Set(['rate_limit', 'server_error', 'authentication_failed']);

function assistant(record: JsonObject, line: RecordLine): Collected {
  const message = isObject(record.message) ? record.message : {};
  if (record.isApiErrorMessage === true) {
    return { bodies: [apiErrorRow(record, message)], hidden: [] };
  }
  // Claude Code's placeholder reply, never the model's (K20): counted, no row.
  if (isClaudeNoResponseReply(record)) return { bodies: [], hidden: [CLAUDE_SYNTHETIC_LABEL] };
  const messageId = ident(message.id, L.uuidChars);
  const exact = line.parse === 'json' && !line.truncated;
  const out: Collected = { bodies: [], hidden: [] };
  let parts: MessagePart[] = [];
  const flush = () => {
    if (parts.length === 0) return;
    out.bodies.push({
      kind: 'message',
      role: 'assistant',
      parts,
      message_id: messageId,
      model: label(message.model, L.modelChars),
      stop_reason: ident(message.stop_reason, L.stopReasonChars),
      thinking_ms: amount(record.thinkingDurationMs),
    });
    parts = [];
  };
  const content = message.content;
  countCutBlocks(content, out.hidden);
  const whole = textOf(content);
  if (whole) parts.push(textPart(whole, L.textBytes));
  for (const block of items(content)) {
    if (!isObject(block)) {
      flush();
      out.bodies.push(unknown('block:invalid', 0));
    } else if (block.type === 'text') {
      addPart(parts, textPart(textOf(block.text), L.textBytes), out);
    } else if (block.type === 'thinking') {
      const thinking = boundedText(block.thinking, L.thinkingBytes);
      addPart(
        parts,
        {
          type: 'thinking',
          text: thinking && thinking.bytes > 0 ? thinking.text : null,
          bytes: thinking?.bytes ?? 0,
          cut: thinking?.cut ?? false,
        },
        out,
      );
    } else if (block.type === 'image') {
      addPart(parts, imagePart(block), out);
    } else if (block.type === 'tool_use') {
      flush();
      out.bodies.push(toolCall(block, messageId, exact));
    } else {
      flush();
      out.bodies.push(
        unknown(`block:${typeof block.type === 'string' ? block.type : 'invalid'}`, 0),
      );
    }
  }
  flush();
  if (out.bodies.length === 0 && out.hidden.length === 0) out.hidden.push('assistant:empty');
  return out;
}

const SUMMARY_KEYS: Record<string, readonly string[]> = {
  Bash: ['command'],
  PowerShell: ['command'],
  Read: ['file_path', 'path'],
  Write: ['file_path', 'path'],
  Edit: ['file_path', 'path'],
  MultiEdit: ['file_path', 'path'],
  NotebookEdit: ['notebook_path', 'file_path'],
  NotebookRead: ['notebook_path', 'file_path'],
  Grep: ['pattern'],
  Glob: ['pattern'],
  WebFetch: ['url'],
  WebSearch: ['query'],
  Agent: ['description', 'prompt'],
  Task: ['description', 'prompt'],
  Skill: ['skill', 'name'],
};

const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

function toolCall(block: JsonObject, messageId: string | null, exact: boolean): Body {
  const name = label(block.name, L.nameChars) ?? '';
  const input = block.input;
  // The digest and size are only exact for input JSON.parse held whole (3.2).
  const canonical = exact ? sortedKeyJson(input) : null;
  let summary: string | null = null;
  if (isObject(input)) {
    for (const key of SUMMARY_KEYS[name] ?? []) {
      summary = firstLine(input[key], L.summaryChars);
      if (summary) break;
    }
  }
  return {
    kind: 'tool_call',
    tool_id: label(block.id, L.uuidChars) ?? '',
    name,
    summary,
    input_preview: preview(input, L.inputPreviewBytes),
    input_bytes: canonical === null ? null : Buffer.byteLength(canonical, 'utf8'),
    input_sha256:
      canonical === null ? null : createHash('sha256').update(canonical, 'utf8').digest('hex'),
    ...(SUBAGENT_TOOLS.has(name) ? { subagent: { agent_id: null } } : {}),
    message_id: messageId,
  };
}

/**
 * JSON text of a value for display, cut to `maxBytes`. A cut string shows its
 * head, other cut values and anything nested over 64 levels show as `…`. Stops
 * building once the budget is spent.
 */
function preview(value: unknown, maxBytes: number): string {
  const parts: string[] = [];
  let length = 0;
  const push = (text: string) => {
    parts.push(text);
    length += text.length;
  };
  const walk = (item: unknown, depth: number): void => {
    if (length > maxBytes) return;
    if (item instanceof Cut) {
      push(item.kind === 'string' ? `${JSON.stringify(item.head).slice(0, -1)}…"` : '…');
    } else if (item === null || typeof item !== 'object') {
      push(JSON.stringify(item) ?? 'null');
    } else if (depth >= 64) {
      push('…');
    } else if (Array.isArray(item)) {
      push('[');
      item.forEach((element, index) => {
        if (index > 0) push(',');
        walk(element, depth + 1);
      });
      push(']');
    } else {
      push('{');
      Object.entries(item as JsonObject).forEach(([key, member], index) => {
        if (index > 0) push(',');
        push(`${JSON.stringify(key)}:`);
        walk(member, depth + 1);
      });
      push('}');
    }
  };
  walk(value, 0);
  return headBytes(parts.join(''), maxBytes);
}

function apiErrorRow(record: JsonObject, message: JsonObject): Body {
  const content = message.content;
  const first = items(content).find((block) => isObject(block) && block.type === 'text');
  const text = textOf(content) ?? (isObject(first) ? textOf(first.text) : null);
  const quota = isObject(record.quotaLimits) ? record.quotaLimits : {};
  const kind =
    typeof record.error === 'string' && ERROR_KINDS.has(record.error) ? record.error : 'other';
  const message_head = text?.text ? headBytes(text.text, L.errorMessageBytes) : null;
  // "You've reached your Fable limit" names the model the limit is for (K19).
  const family =
    kind === 'rate_limit' && message_head ? claudeUsageScopes.limitFamily(message_head) : null;
  return {
    kind: 'error',
    error: kind as 'rate_limit' | 'server_error' | 'authentication_failed' | 'other',
    status: integer(record.apiErrorStatus),
    message_head,
    resets_at: resetTime(quota.resetsAt),
    limit_type: label(quota.rateLimitType, L.limitTypeChars),
    ...(family === null ? {} : { limit_model: claudeUsageScopes.familyLabel(family) }),
    retry: null,
  };
}

const integer = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

/**
 * `quotaLimits.resetsAt` as an ISO time. Its unit is fact R14, unconfirmed.
 * Values below 1e11 are read as seconds, larger ones as milliseconds: 1e11
 * seconds is the year 5138, and 1e11 milliseconds is 1973.
 */
function resetTime(value: unknown): string | null {
  let millis: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    millis = value < 1e11 ? value * 1000 : value;
  } else if (typeof value === 'string' && value.length <= 64) {
    millis = Date.parse(value);
  }
  if (millis === null || !Number.isFinite(millis) || Math.abs(millis) > 8.64e15) return null;
  return new Date(millis).toISOString();
}

// -------------------------------------------------------------- system records

const API_ERROR_TYPES: Record<string, 'rate_limit' | 'server_error' | 'authentication_failed'> = {
  rate_limit: 'rate_limit',
  rate_limit_error: 'rate_limit',
  server_error: 'server_error',
  api_error: 'server_error',
  overloaded_error: 'server_error',
  authentication_failed: 'authentication_failed',
  authentication_error: 'authentication_failed',
};

function system(record: JsonObject, bytes: number): Collected {
  const subtype = typeof record.subtype === 'string' ? record.subtype : null;
  if (subtype === 'compact_boundary') {
    const metadata = isObject(record.compactMetadata) ? record.compactMetadata : {};
    const detail = label(metadata.trigger, LABEL_BYTES);
    return { bodies: [{ kind: 'marker', marker: 'compaction', detail }], hidden: [] };
  }
  if (subtype === 'api_error') return { bodies: [systemApiError(record)], hidden: [] };
  if (subtype === CLAUDE_RECAP_SUBTYPE) {
    const recap = recapBody(record.content);
    if (recap) return { bodies: [recap], hidden: [] };
  }
  if (subtype !== null && isClaudeHiddenSystemSubtype(subtype)) {
    return { bodies: [], hidden: [hiddenLabel(`system:${subtype}`)] };
  }
  return { bodies: [unknown(subtype ? `system:${subtype}` : 'system', bytes)], hidden: [] };
}

/**
 * The recap Claude Code writes when a conversation is taken up again after a
 * pause (finding R4, 2.1.303): a `system` record whose `content` is the text,
 * read whatever its `isMeta` says. A content that is not a string, or holds
 * only white space, gives null, so the record stays `unknown`.
 */
function recapBody(content: unknown): Body | null {
  const text = boundedText(content, L.noticeTextBytes);
  if (!text || text.text.trim() === '') return null;
  return { kind: 'recap', text: text.text, cut: text.cut };
}

function systemApiError(record: JsonObject): Body {
  const outer = isObject(record.error) ? record.error : {};
  const inner = isObject(outer.error) ? outer.error : {};
  const type = [record.error, inner.type, outer.type].find(
    (value): value is string => typeof value === 'string' && value in API_ERROR_TYPES,
  );
  const message = textOf(inner.message) ?? textOf(outer.message);
  return {
    kind: 'error',
    error: type ? API_ERROR_TYPES[type]! : 'other',
    status: integer(outer.status),
    message_head: message?.text ? headBytes(message.text, L.errorMessageBytes) : null,
    resets_at: null,
    limit_type: null,
    retry: {
      attempt: count(record.retryAttempt),
      max: count(record.maxRetries),
      in_ms: amount(record.retryInMs),
    },
  };
}

// ---------------------------------------------------------- attachment records

function attachment(record: JsonObject, bytes: number): Collected {
  const value = isObject(record.attachment) ? record.attachment : {};
  const type = typeof value.type === 'string' ? value.type : null;
  if (type === 'queued_command') return queued(value.prompt, bytes);
  return { bodies: [], hidden: [hiddenLabel(type ? `attachment:${type}` : 'attachment')] };
}

/**
 * Input typed while Claude was busy (R16). The surveyed `prompt` is a string.
 * A list of blocks, as a pasted image might give, keeps the text of its text
 * blocks and counts the rest as hidden. Any other prompt is `unknown`, so the
 * queued words never vanish without trace. A task's notice that arrived while
 * Claude was busy reads as that notice, without its tags (K17).
 */
function queued(prompt: unknown, bytes: number): Collected {
  const notice = (text: string): Body =>
    isClaudeTaskNotice(text)
      ? taskNotice(text)
      : { kind: 'notice', notice: 'queued', text_head: headBytes(text, L.noticeTextBytes) };
  const whole = textOf(prompt);
  if (whole) return { bodies: [notice(whole.text)], hidden: [] };
  if (!Array.isArray(prompt)) {
    return { bodies: [unknown('attachment:queued_command', bytes)], hidden: [] };
  }
  const hidden: string[] = [];
  const texts: string[] = [];
  let length = 0;
  for (const block of items(prompt)) {
    const text = isObject(block) && block.type === 'text' ? textOf(block.text) : null;
    if (text) {
      // Stop collecting once the notice is full: the head is cut to its bound below.
      if (length <= L.noticeTextBytes) texts.push(text.text);
      length += text.text.length + 1;
    } else {
      hidden.push(isObject(block) && block.type === 'image' ? 'queued:image' : 'queued:block');
    }
  }
  countCutBlocks(prompt, hidden);
  return { bodies: [notice(texts.join('\n'))], hidden };
}
