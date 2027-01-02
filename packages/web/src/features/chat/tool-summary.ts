import type { TranscriptEntry } from '@puddle/shared';
import type { ChatTool } from './state/turns';

/**
 * How the chat names tool activity (chat-mode C13, roadmap 3.7). Pure, so the
 * wording is tested without a DOM. Every line is fixed text or the one-line
 * summary and previews the daemon already bounded (2 KiB of input, 4 KiB and
 * 1 KiB of a result), never more. Tool names and their summary keys follow the
 * desktop-app survey; whether the CLI writes the same is fact R1, unconfirmed.
 */

type ToolCall = Extract<TranscriptEntry, { kind: 'tool_call' }>;
type ToolResult = Extract<TranscriptEntry, { kind: 'tool_result' }>;

export const TOOL_TEXT = Object.freeze({
  cut: 'Shown in part. The terminal holds all of it.',
  /** The cut note where no terminal is offered (memory and history M10b). */
  cutHere: 'Shown in part.',
  input: 'Input',
  result: 'Result',
  noResult: 'No result yet.',
  stoppedResult: 'It stopped before it wrote a result.',
  emptyResult: 'No output.',
  noCall: 'The call is in an earlier part of the conversation.',
  aTool: 'A tool',
});

/** `stopped`: no result, and something later ended it (K15). */
export type ToolState = 'running' | 'done' | 'failed' | 'interrupted' | 'stopped';

export interface ToolLabel {
  /** One line naming what the tool did. */
  text: string;
  /** The whole path or URL for the tooltip when the line shortens it, else null. */
  title: string | null;
}

/**
 * The last part of a path written with either separator, so a Windows path
 * from a session on another host reads the same as a POSIX one. A path with
 * no last part (a drive or the root) is kept whole.
 */
export function pathBasename(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
  const last = parts.at(-1);
  if (last === undefined || /^[A-Za-z]:$/.test(last)) return path;
  return last;
}

/**
 * The server and tool of an MCP tool name (`mcp__<server>__<tool>`), split at
 * the first double underscore after the prefix, or null for any other name.
 */
export function mcpTool(name: string): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice('mcp__'.length);
  const at = rest.indexOf('__');
  if (at <= 0) return null;
  const tool = rest.slice(at + 2);
  return tool ? { server: rest.slice(0, at), tool } : null;
}

const FILE_VERBS: Record<string, string> = {
  Read: 'Read',
  NotebookRead: 'Read',
  Write: 'Wrote',
  Edit: 'Edited',
  MultiEdit: 'Edited',
  NotebookEdit: 'Edited',
};

function host(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && parsed.hostname ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/** One line naming what a call did, from its name and the daemon's one-line summary. */
export function toolLabel(call: ToolCall | null): ToolLabel {
  if (call === null || call.name === '') return { text: TOOL_TEXT.aTool, title: null };
  const { name } = call;
  const summary = call.summary?.trim() || null;
  const fileVerb = FILE_VERBS[name];
  if (fileVerb !== undefined) {
    if (summary === null) return { text: name, title: null };
    const base = pathBasename(summary);
    return { text: `${fileVerb} ${base}`, title: base === summary ? null : summary };
  }
  switch (name) {
    case 'Bash':
      return { text: summary ? `Ran ${summary}` : 'Ran a command', title: null };
    case 'PowerShell':
      return {
        text: summary ? `Ran ${summary} in PowerShell` : 'Ran a PowerShell command',
        title: null,
      };
    case 'Grep':
      return { text: summary ? `Searched for ${summary}` : 'Searched', title: null };
    case 'Glob':
      return { text: summary ? `Listed ${summary}` : 'Listed files', title: null };
    case 'WebSearch':
      return {
        text: summary ? `Searched the web for ${summary}` : 'Searched the web',
        title: null,
      };
    case 'WebFetch': {
      if (summary === null) return { text: 'Fetched a page', title: null };
      const site = host(summary);
      return site
        ? { text: `Fetched ${site}`, title: summary }
        : { text: `Fetched ${summary}`, title: null };
    }
    case 'Agent':
    case 'Task':
      return { text: summary ? `Subagent: ${summary}` : 'Subagent', title: null };
    case 'Skill':
      return { text: summary ? `Used the ${summary} skill` : 'Used a skill', title: null };
  }
  const mcp = mcpTool(name);
  if (mcp) return { text: `${mcp.tool} on ${mcp.server}`, title: null };
  return { text: summary ? `${name} ${summary}` : name, title: null };
}

/**
 * Where a call stands: still waiting for its result, done, failed, interrupted
 * or stopped. A stopped call stays stopped when a result comes later that says
 * it was interrupted or failed (K20), so its row reads the same before and
 * after Claude Code writes that result. Only a result that succeeded says done.
 */
export function toolState(tool: ChatTool): ToolState {
  if (tool.stopped && (tool.result === null || tool.result.interrupted || tool.result.is_error))
    return 'stopped';
  if (tool.result === null) return 'running';
  if (tool.result.interrupted) return 'interrupted';
  return tool.result.is_error ? 'failed' : 'done';
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string) => encoder.encode(text).length;

/**
 * A call's input as the daemon previewed it, pretty-printed when it is whole.
 * It is cut when the reader cut the input (`input_bytes` null) or the preview
 * is shorter than the whole input in UTF-8 bytes.
 */
export function inputPreview(call: ToolCall): { text: string; cut: boolean } {
  const cut = call.input_bytes === null || utf8Bytes(call.input_preview) < call.input_bytes;
  if (cut) return { text: call.input_preview, cut };
  try {
    return { text: JSON.stringify(JSON.parse(call.input_preview), null, 2), cut };
  } catch {
    return { text: call.input_preview, cut };
  }
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Whether text was left out between a result's head and tail. A fork 58 host
 * says so. An older one sends a size that counts `\r\n` as written while the
 * head and tail show `\n`, so the kept bytes are compared with it only when
 * there is a tail: a result with Windows line endings can then read as cut,
 * never a cut one as whole.
 */
function resultGap(result: ToolResult): boolean {
  if (result.tail === '') return false;
  if (result.gap !== undefined) return result.gap;
  return utf8Bytes(result.head) + utf8Bytes(result.tail) < result.total_bytes;
}

/**
 * A result's head and tail as the daemon kept them, and short notes for what
 * the chat cannot show (images, documents, references, unknown items), which
 * are named by count and type only. The head and tail join with a marked gap
 * only when text was left out between them.
 */
export function resultPreview(result: ToolResult): { text: string; cut: boolean; notes: string[] } {
  const gap = resultGap(result);
  const text = gap ? `${result.head}\n…\n${result.tail}` : result.head + result.tail;
  const cut = result.cut || gap;
  const notes: string[] = [];
  if (result.images > 0) notes.push(plural(result.images, 'image', 'images'));
  if (result.documents.count > 0) {
    const types = result.documents.media_types.join(', ');
    const documents = plural(result.documents.count, 'document', 'documents');
    notes.push(types ? `${documents} (${types})` : documents);
  }
  if (result.references.length > 0) notes.push(`Loaded ${result.references.join(', ')}`);
  if (result.unknown_items > 0)
    notes.push(`${plural(result.unknown_items, 'item', 'items')} the chat cannot show`);
  return { text, cut, notes };
}

const MAX_TOOL_NAMES = 3;

function namesList(names: readonly string[]): string {
  if (names.length <= MAX_TOOL_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_TOOL_NAMES).join(', ')} and ${names.length - MAX_TOOL_NAMES} more`;
}

const STATE_SUFFIX: Record<ToolState, string> = {
  running: '. Running',
  done: '',
  failed: '. Failed',
  interrupted: '. Interrupted',
  stopped: '. Stopped',
};

/**
 * The closed line of an activity group: a single tool by what it did, several
 * by their names once each, with those still running and how many failed.
 */
export function activityHeadline(tools: readonly ChatTool[]): string {
  if (tools.length === 1) {
    const only = tools[0]!;
    return `${toolLabel(only.call).text}${STATE_SUFFIX[toolState(only)]}`;
  }
  const names: string[] = [];
  const running: string[] = [];
  let failed = 0;
  for (const tool of tools) {
    const full = tool.call?.name ?? '';
    const name = mcpTool(full)?.tool ?? (full || TOOL_TEXT.aTool);
    if (!names.includes(name)) names.push(name);
    const state = toolState(tool);
    if (state === 'running' && tool.call && !running.includes(name)) running.push(name);
    if (state === 'failed') failed += 1;
  }
  let line = `Used ${namesList(names)}`;
  if (running.length > 0) line += `. Running ${namesList(running)}`;
  if (failed > 0) line += `. ${failed} failed`;
  return line;
}
