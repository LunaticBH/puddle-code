import { TRANSCRIPT_LIMITS, type TranscriptEntry } from '@puddle/shared';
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

/**
 * What a notice opens to when it runs over its first line, else null: a
 * queued message whole, and a task's result, the lines below the summary its
 * line already shows (K17).
 */
export function noticeDetails(entry: EntryOf<'notice'>): string | null {
  const text = entry.text_head.trim();
  const end = text.indexOf('\n');
  if (end < 0) return null;
  if (entry.notice !== 'task') return entry.text_head;
  return text.slice(end + 1).trim() || null;
}

const encoder = new TextEncoder();

/**
 * Whether a text the daemon cut to `maxBytes` is only a head. A fork 58 host
 * says so. An older one sends no flag, and its cut stops within three bytes of
 * the bound, so a text that fills the bound reads as cut. That can call a
 * whole text of exactly that size cut, never a cut one whole.
 */
function headCut(text: string, flag: boolean | undefined, maxBytes: number): boolean {
  if (flag !== undefined) return flag;
  return encoder.encode(text).length > maxBytes - 4;
}

/**
 * A command's arguments when they run over one line and its output, or null.
 * `outputCut` when the output is only its head. The output comes from the
 * command's last record, which also carries the flag.
 */
export function commandDetails(
  item: Extract<ChatItem, { kind: 'command' }>,
): { args: string | null; output: string | null; outputCut: boolean } | null {
  const args = item.args?.trim().includes('\n') ? item.args : null;
  const output = item.output_head || null;
  if (args === null && output === null) return null;
  const flag = item.entries.at(-1)?.output_cut;
  const outputCut = output !== null && headCut(output, flag, TRANSCRIPT_LIMITS.commandOutputBytes);
  return { args, output, outputCut };
}

/** Whether a compaction summary's text is only its head. */
export function markerDetailCut(entry: EntryOf<'marker'>): boolean {
  if (entry.detail === null) return false;
  return headCut(entry.detail, entry.detail_cut, TRANSCRIPT_LIMITS.markerDetailBytes);
}

/** The type, count and size of records the chat cannot show, or null for other items. */
export function unknownDetails(item: ChatItem): string | null {
  if (item.kind === 'unknown')
    return `${item.count} ${item.count === 1 ? 'record' : 'records'} of type ${item.type}, ${byteSize(item.bytes)}${item.count === 1 ? '' : ' in all'}.`;
  if (item.kind === 'oversized') return `One line of ${byteSize(item.entry.bytes)}.`;
  return null;
}
