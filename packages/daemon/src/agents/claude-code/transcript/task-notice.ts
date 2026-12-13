import { TRANSCRIPT_LIMITS } from '@puddle/shared';
import { headBytes } from './records.js';

/**
 * A background task's notice as the chat shows it (K17): one plain line, and
 * the task's result below it when it has one. Claude Code writes the notice
 * as tagged user text, `<task-notification>` around `<task-id>`, `<status>`,
 * `<summary>` and, for a subagent, `<result>`, with a file path and usage
 * beside them. On a real account (2.1.303, 2026-12-11) the chat showed its
 * first line, a raw `<task-id>` tag. Only that tag was seen in a record. The
 * others, and the statuses `completed`, `failed`, `killed` and `blocked`, are
 * from the 2.1.303 binary's own description of the notice, read as strings.
 *
 * The line is the summary when there is one, else the text itself when it
 * holds no tag, else a fixed line for the status. Ids, paths and usage are
 * never shown. An element the reader cut before its end tag keeps only the
 * text before the next `<`, so no tag, whole or cut, reaches the chat.
 */

export const CLAUDE_TASK_NOTICE_TAG = 'task-notification';

const OPEN = `<${CLAUDE_TASK_NOTICE_TAG}>`;
const CLOSE = `</${CLAUDE_TASK_NOTICE_TAG}>`;

/** The line when nothing else says what happened: a notice is written when a task ends. */
const FINISHED = 'Background task finished';

/**
 * Lines for the statuses Claude Code writes. Another plain word is shown as it
 * is. A map, so a status such as `constructor` never reads an object's
 * inherited keys (K17 review).
 */
const STATUS_LINES: ReadonlyMap<string, string> = new Map([
  ['completed', FINISHED],
  ['failed', 'Background task failed'],
  ['killed', 'Background task stopped'],
]);
const STATUS_WORD = /^[a-z][a-z _-]{0,31}$/;

/** Whether a user text is a task notice. */
export function isClaudeTaskNotice(text: string): boolean {
  return text.trimStart().startsWith(OPEN);
}

/** The notice's text for `text_head`, within the notice bound. */
export function claudeTaskNoticeText(text: string): string {
  const start = text.trimStart();
  const from = start.startsWith(OPEN) ? OPEN.length : 0;
  const end = start.indexOf(CLOSE, from);
  const inner = (end < 0 ? start.slice(from) : start.slice(from, end)).trim();
  const result = element(inner, 'result');
  const line = headBytes(summaryLine(inner), TRANSCRIPT_LIMITS.noticeTextBytes);
  return headBytes(result ? `${line}\n${result}` : line, TRANSCRIPT_LIMITS.noticeTextBytes);
}

function summaryLine(inner: string): string {
  const summary = oneLine(element(inner, 'summary') ?? '');
  if (summary) return summary;
  if (!inner.includes('<')) {
    const plain = oneLine(inner);
    if (plain) return plain;
  }
  const status = closedElement(inner, 'status')?.trim().toLowerCase() ?? '';
  const known = STATUS_LINES.get(status);
  if (known !== undefined) return known;
  return STATUS_WORD.test(status) ? `Background task ${status}` : FINISHED;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** An element's text when its end tag is there, else null. */
function closedElement(inner: string, tag: string): string | null {
  const open = `<${tag}>`;
  const start = inner.indexOf(open);
  if (start < 0) return null;
  const end = inner.indexOf(`</${tag}>`, start + open.length);
  return end < 0 ? null : inner.slice(start + open.length, end);
}

/**
 * An element's text, trimmed. Without its end tag (the reader cut the record,
 * or Claude Code left it open) only the text before the next `<` is kept.
 */
function element(inner: string, tag: string): string | null {
  const closed = closedElement(inner, tag);
  if (closed !== null) return closed.trim() || null;
  const open = `<${tag}>`;
  const start = inner.indexOf(open);
  if (start < 0) return null;
  const rest = inner.slice(start + open.length);
  const next = rest.indexOf('<');
  return (next < 0 ? rest : rest.slice(0, next)).trim() || null;
}
