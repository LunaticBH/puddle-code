/**
 * Pages of an archived chat (memory and history M6, roadmap section 4.2 and
 * D12), read on the daemon's thread without reading the file from its start.
 *
 * - The offsets file gives each message's byte offset and length. Only its
 *   header and the records a page needs are read (positioned reads), so a
 *   page never parses a large offsets file. Each record is checked against
 *   the chat file: its range must start with that message's marker (number
 *   and uuid) and hold no other.
 * - A missing offsets file, one recording another size than the chat file, or
 *   a record that does not check, is stale. The caller's `rebuild` (the
 *   history worker, never this thread) writes it again with one marker scan
 *   and the read starts over once. Stale again is `history_archive_changed`.
 * - A page holds at most `pageMessages` messages and `pageBytes` of text. A
 *   fenced block shows at most `blockPreviewBytes`. A message that does not
 *   fit a page holding others starts the next page, and one that does not
 *   fit an empty page is sent alone with its parts cut to what is left.
 *   Every part says its offset, length and the bytes it shows.
 * - `readBlock` serves a byte range only when it lies inside one part of the
 *   message holding it, checked from the file by `partHolding`, which reads
 *   from the message's marker only as far as the range's end proves it.
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveMessage,
  type HistoryArchivePage,
} from '@puddle/shared';
import { HistoryError } from '../errors.js';
import type { HistoryPaths } from '../paths.js';
import type { MessageOffset } from './format.js';
import { HEADER_BYTES, parseChatHeader } from './header.js';
import { readOffsetsFrom, type OffsetsRead } from './offsets.js';
import { layoutMessage, partHolding, partText, type MessageLayout } from './parts.js';
import { withArchiveText, type ArchiveTextFile, type TextReaderOptions } from './text-reader.js';

/** What a part and a message cost a page beyond their text, for their other fields. */
export const PART_OVERHEAD_BYTES = 64;
export const MESSAGE_OVERHEAD_BYTES = 128;

export interface ArchiveReadDeps {
  paths: HistoryPaths;
  text?: TextReaderOptions;
  /** Rebuilds chat `uuid`'s offsets file in the history worker. */
  rebuild(uuid: string): Promise<void>;
}

const STALE = Symbol('stale');
type Stale = typeof STALE;
type OffsetsOk = Extract<OffsetsRead, { state: 'ok' }>;
type RangeRead = (range: { from: number; to: number }) => Promise<OffsetsRead>;

/** Runs `attempt`, and once more after a rebuild when it finds the offsets stale. */
async function withFreshOffsets<T>(
  deps: ArchiveReadDeps,
  uuid: string,
  attempt: () => Promise<T | Stale>,
): Promise<T> {
  const first = await attempt();
  if (first !== STALE) return first;
  // Every handle is closed by now, so a rename on Windows is not refused by this reader.
  await deps.rebuild(uuid);
  const second = await attempt();
  if (second === STALE) throw new HistoryError('history_archive_changed');
  return second;
}

/**
 * Opens the offsets file through the guard and lets `work` read ranges of it.
 * Stale when it is missing.
 */
async function withOffsets<T>(
  deps: ArchiveReadDeps,
  uuid: string,
  chatBytes: number,
  work: (read: RangeRead) => Promise<T | Stale>,
): Promise<T | Stale> {
  try {
    return await withArchiveText(deps.paths, { kind: 'offsets', uuid }, deps.text ?? {}, (file) =>
      work((range) =>
        readOffsetsFrom(
          async (buffer, offset, length, position) => {
            const bytes = await file.read(position, length);
            bytes.copy(buffer, offset);
            return { bytesRead: bytes.length };
          },
          file.size,
          chatBytes,
          range,
        ),
      ),
    );
  } catch (error) {
    if (error instanceof HistoryError && error.code === 'history_archive_missing') return STALE;
    throw error;
  }
}

async function header(file: ArchiveTextFile, uuid: string, firstOffset: number) {
  const end = Math.min(firstOffset, file.size);
  const bytes = await file.read(0, Math.min(end, HEADER_BYTES));
  const parsed = parseChatHeader(uuid, bytes, end <= HEADER_BYTES);
  if (!parsed) throw new HistoryError('history_archive_changed');
  return parsed;
}

async function messageOf(
  file: ArchiveTextFile,
  layout: MessageLayout,
  budget: { remaining: number },
): Promise<HistoryArchiveMessage> {
  budget.remaining -= MESSAGE_OVERHEAD_BYTES;
  const parts = [];
  for (const span of layout.parts) {
    const cap = span.type === 'prose' ? Infinity : HISTORY_ARCHIVE_LIMITS.blockPreviewBytes;
    const allowance = Math.max(0, Math.min(cap, budget.remaining - PART_OVERHEAD_BYTES));
    const { text, shown } = await partText(file, span, allowance);
    budget.remaining -= PART_OVERHEAD_BYTES + shown;
    parts.push({ ...span, text, shown });
  }
  return {
    number: layout.number,
    sender: layout.sender,
    time: layout.time,
    uuid: layout.uuid,
    parts,
    rest: layout.rest,
  };
}

/** What a message costs a page holding others: every part shown up to its cap. */
function fullCost(layout: MessageLayout): number {
  let cost = MESSAGE_OVERHEAD_BYTES;
  for (const span of layout.parts) {
    const cap = span.type === 'prose' ? Infinity : HISTORY_ARCHIVE_LIMITS.blockPreviewBytes;
    cost += PART_OVERHEAD_BYTES + Math.min(span.length, cap);
  }
  return cost;
}

/** The chat's header and the page of messages from `from`. */
export function readPage(
  deps: ArchiveReadDeps,
  uuid: string,
  query: { from?: number; limit?: number },
): Promise<HistoryArchivePage> {
  const from = query.from ?? 1;
  const limit = Math.min(
    query.limit ?? HISTORY_ARCHIVE_LIMITS.pageMessages,
    HISTORY_ARCHIVE_LIMITS.pageMessages,
  );
  return withFreshOffsets(deps, uuid, () =>
    withArchiveText(deps.paths, { kind: 'chat', uuid }, deps.text ?? {}, async (file) => {
      const reads = await withOffsets(deps, uuid, file.size, async (read) => [
        await read({ from: 1, to: 1 }),
        await read({ from, to: from + limit - 1 }),
      ]);
      if (reads === STALE || reads.some((read) => read.state !== 'ok')) return STALE;
      const [first, page] = reads as [OffsetsOk, OffsetsOk];
      const chat = await header(file, uuid, first.messages[0]?.offset ?? file.size);
      const budget = { remaining: HISTORY_ARCHIVE_LIMITS.pageBytes };
      const messages: HistoryArchiveMessage[] = [];
      for (const record of page.messages) {
        // A message whose bytes pass what is left never fits beside others: it starts the next page.
        if (messages.length > 0 && record.length + MESSAGE_OVERHEAD_BYTES > budget.remaining) break;
        const layout = await layoutMessage(file, record);
        if (!layout) return STALE;
        if (messages.length > 0 && fullCost(layout) > budget.remaining) break;
        messages.push(await messageOf(file, layout, budget));
      }
      return {
        chat,
        total: page.total,
        first: messages[0]?.number ?? null,
        last: messages.at(-1)?.number ?? null,
        messages,
      };
    }),
  );
}

/** The record of the message whose range holds `offset`, by binary search. */
async function recordAt(read: RangeRead, offset: number): Promise<MessageOffset | null | Stale> {
  const head = await read({ from: 1, to: 0 });
  if (head.state !== 'ok') return STALE;
  let low = 1;
  let high = head.total;
  let found: MessageOffset | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const step = await read({ from: middle, to: middle });
    if (step.state !== 'ok' || !step.messages[0]) return STALE;
    const record = step.messages[0];
    if (record.offset <= offset) {
      found = record;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found && offset < found.offset + found.length ? found : null;
}

/**
 * Bytes `offset` to `offset + length` of the chat file, only when they lie
 * inside one part of one message, as the file says.
 */
export function readBlock(
  deps: ArchiveReadDeps,
  uuid: string,
  offset: number,
  length: number,
): Promise<Buffer> {
  if (length < 1 || length > HISTORY_ARCHIVE_LIMITS.rangeBytes || offset < 0)
    return Promise.reject(new HistoryError('history_range_invalid'));
  return withFreshOffsets(deps, uuid, () =>
    withArchiveText(deps.paths, { kind: 'chat', uuid }, deps.text ?? {}, async (file) => {
      if (offset + length > file.size) throw new HistoryError('history_range_invalid');
      const record = await withOffsets(deps, uuid, file.size, (read) => recordAt(read, offset));
      if (record === STALE) return STALE;
      if (record === null) throw new HistoryError('history_range_invalid');
      const holding = await partHolding(file, record, offset, length);
      if (holding === null) return STALE;
      if (holding === false) throw new HistoryError('history_range_invalid');
      return file.read(offset, length);
    }),
  );
}
