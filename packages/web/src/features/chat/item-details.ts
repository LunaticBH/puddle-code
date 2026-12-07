import type { TranscriptEntry } from '@puddle/shared';
import type { ChatItem } from './state/turns';

/**
 * What the chat's secondary items show when opened (chat-mode C13, roadmap
 * 3.7): an error's message, status, reset time and retry, a notice's whole
 * text, a command's arguments and output, and the type and size of records it
 * cannot show. Pure, so the wording is tested without a DOM. Every value is
 * one the daemon already bounded.
 */

type EntryOf<K extends TranscriptEntry['kind']> = Extract<TranscriptEntry, { kind: K }>;

/** A size in bytes, KiB or MiB. */
export function byteSize(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** A time in the reader's locale. */
export function localTime(at: string): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * The detail lines of an error row, empty when its line says everything.
 * `headline` is the row's closed line: a one-line message that equals it is
 * not repeated.
 */
export function errorDetails(
  entry: EntryOf<'error'>,
  headline: string,
  formatTime: (at: string) => string = localTime,
): string[] {
  const lines: string[] = [];
  const message = entry.message_head?.trim() ?? '';
  if (message && (message.includes('\n') || message !== headline)) lines.push(message);
  if (entry.status !== null) lines.push(`Status ${entry.status}`);
  if (entry.resets_at !== null && !Number.isNaN(Date.parse(entry.resets_at)))
    lines.push(`Resets ${formatTime(entry.resets_at)}`);
  if (entry.limit_type) lines.push(`Limit ${entry.limit_type}`);
  const retry = entry.retry;
  if (retry && (retry.attempt !== null || retry.in_ms !== null)) {
    let line = 'Retry';
    if (retry.attempt !== null) line += ` ${retry.attempt}`;
    if (retry.attempt !== null && retry.max !== null) line += ` of ${retry.max}`;
    if (retry.in_ms !== null) line += ` in ${Math.round(retry.in_ms / 1000)} s`;
    lines.push(line);
  }
  return lines;
}

/** A notice's whole text when it runs over its first line, else null. */
export function noticeDetails(entry: EntryOf<'notice'>): string | null {
  return entry.text_head.trim().includes('\n') ? entry.text_head : null;
}

/** A command's arguments when they run over one line and its output, or null. */
export function commandDetails(
  item: Extract<ChatItem, { kind: 'command' }>,
): { args: string | null; output: string | null } | null {
  const args = item.args?.trim().includes('\n') ? item.args : null;
  const output = item.output_head || null;
  return args === null && output === null ? null : { args, output };
}

/** The type, count and size of records the chat cannot show, or null for other items. */
export function unknownDetails(item: ChatItem): string | null {
  if (item.kind === 'unknown')
    return `${item.count} ${item.count === 1 ? 'record' : 'records'} of type ${item.type}, ${byteSize(item.bytes)}${item.count === 1 ? '' : ' in all'}.`;
  if (item.kind === 'oversized') return `One line of ${byteSize(item.entry.bytes)}.`;
  return null;
}
