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
 *   fit an empty page is sent alone: its parts are listed until one spends
 *   the page, and `rest` names the next part, which `part` continues from.
 *   Every part says its offset, length and the bytes it shows. A page reads
 *   forward from `from` or backward before `before`, under the same caps.
 * - `readBlock` serves a byte range only when it lies inside one part of the
 *   message holding it, checked from the file by `partHolding`, which reads
 *   from the message's marker only as far as the range's end proves it.
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveMessage,
  type HistoryArchivePage,
  type HistoryArchivePartType,
} from '@puddle/shared';
import { HistoryError } from '../errors.js';
import type { HistoryPaths } from '../paths.js';
import type { MessageOffset } from './format.js';
import { HEADER_BYTES, parseChatHeader } from './header.js';
import { readOffsetsFrom, type OffsetsRead } from './offsets.js';
import {
  layoutMessage,
  partHolding,
  recordEndHolds,
  partText,
  type MessageLayout,
  type PartSpan,
} from './parts.js';
import { unescapeProseBytes } from './prose.js';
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

/** What a part may show at most in a page: a fenced block its preview, prose all of it. */
function capOf(span: PartSpan): number {
  return span.type === 'prose' ? Infinity : HISTORY_ARCHIVE_LIMITS.blockPreviewBytes;
}

async function messageOf(
  file: ArchiveTextFile,
  layout: MessageLayout,
  budget: { remaining: number },
): Promise<HistoryArchiveMessage> {
  budget.remaining -= MESSAGE_OVERHEAD_BYTES;
  const parts = [];
  for (const span of layout.parts) {
    const allowance = Math.max(0, Math.min(capOf(span), budget.remaining - PART_OVERHEAD_BYTES));
    const { text, shown } = await partText(file, span, allowance);
    budget.remaining -= PART_OVERHEAD_BYTES + shown;
    parts.push({ ...span, text, shown });
  }
  return {
    number: layout.number,
    sender: layout.sender,
    time: layout.time,
    uuid: layout.uuid,
    first_part: layout.firstPart,
    parts,
    rest: layout.rest,
  };
}

/**
 * Message `record` for a page with `budget` left, or `'full'` when it does not
 * fit beside the messages the page already holds. A message on a page of its
 * own always fits: its listing stops at the part that spends the page, and
 * `rest` says where the next part starts, so a long message is never read to
 * its end for one page.
 */
async function take(
  file: ArchiveTextFile,
  record: MessageOffset,
  budget: { remaining: number },
  alone: boolean,
  skip = 0,
): Promise<{ message: HistoryArchiveMessage; endsLine: boolean } | 'full' | Stale> {
  // A message whose bytes pass what is left never fits beside others: it starts the next page.
  if (!alone && record.length + MESSAGE_OVERHEAD_BYTES > budget.remaining) return 'full';
  let left = budget.remaining - MESSAGE_OVERHEAD_BYTES;
  let overflow = false;
  const layout = await layoutMessage(file, record, {
    skip,
    full: (span) => {
      left -= PART_OVERHEAD_BYTES + Math.min(span.length, capOf(span));
      if (left < 0) overflow = true;
      return left <= PART_OVERHEAD_BYTES;
    },
  });
  if (!layout) return STALE;
  if (!alone && (overflow || layout.restCause === 'full')) return 'full';
  return { message: await messageOf(file, layout, budget), endsLine: layout.endsLine };
}

/**
 * Whether every taken record ends where its message does (X1). A record
 * whose layout read to a newline at its end, and whose next message was laid
 * out from there with its own marker, is proven by those reads. Any other
 * costs one small read.
 */
async function endsHold(
  file: ArchiveTextFile,
  taken: Array<{ record: MessageOffset; endsLine: boolean }>,
): Promise<boolean> {
  const numberAt = new Map(taken.map(({ record }) => [record.offset, record.number]));
  for (const { record, endsLine } of taken) {
    const end = record.offset + record.length;
    if (endsLine && numberAt.get(end) === record.number + 1) continue;
    if (!(await recordEndHolds(file, record))) return false;
  }
  return true;
}

/** Which messages a page holds: forward from `from`, backward before `before`, or one message's parts. */
export interface PageQuery {
  from?: number;
  before?: number;
  part?: number;
  limit?: number;
}

/**
 * The chat's header and one page of messages: forward from `from` (1 when
 * neither is given), or backward from `before - 1` under the same caps, so a
 * client paging back from a page's `first` meets every message once. With
 * `part`, message `from` alone, listed from that part.
 */
export function readPage(
  deps: ArchiveReadDeps,
  uuid: string,
  query: PageQuery,
): Promise<HistoryArchivePage> {
  const limit = Math.min(
    query.limit ?? HISTORY_ARCHIVE_LIMITS.pageMessages,
    HISTORY_ARCHIVE_LIMITS.pageMessages,
  );
  const backward = query.before !== undefined && query.from === undefined;
  const skip = query.part !== undefined && !backward ? query.part : null;
  return withFreshOffsets(deps, uuid, () =>
    withArchiveText(deps.paths, { kind: 'chat', uuid }, deps.text ?? {}, async (file) => {
      const reads = await withOffsets(deps, uuid, file.size, async (read) => {
        const first = await read({ from: 1, to: 1 });
        if (first.state !== 'ok') return [first, first];
        let range: { from: number; to: number };
        if (backward) {
          const before = Math.min(query.before!, first.total + 1);
          range = { from: Math.max(1, before - limit), to: before - 1 };
        } else {
          const from = query.from ?? 1;
          range = { from, to: skip === null ? from + limit - 1 : from };
        }
        return [first, await read(range)];
      });
      if (reads === STALE || reads.some((read) => read.state !== 'ok')) return STALE;
      const [first, page] = reads as [OffsetsOk, OffsetsOk];
      const chat = await header(file, uuid, first.messages[0]?.offset ?? file.size);
      const budget = { remaining: HISTORY_ARCHIVE_LIMITS.pageBytes };
      const messages: HistoryArchiveMessage[] = [];
      const taken: Array<{ record: MessageOffset; endsLine: boolean }> = [];
      const records = backward ? [...page.messages].reverse() : page.messages;
      for (const record of records) {
        const took = await take(file, record, budget, messages.length === 0, skip ?? 0);
        if (took === STALE) return STALE;
        if (took === 'full') break;
        messages.push(took.message);
        taken.push({ record, endsLine: took.endsLine });
      }
      if (!(await endsHold(file, taken))) return STALE;
      if (backward) messages.reverse();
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

/** The record of the last message starting at or before `offset`, by binary search. */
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
  return found;
}

/** A range of one part: its bytes, and the type of the part they lie in. */
export interface ArchiveBlock {
  bytes: Buffer;
  type: HistoryArchivePartType;
}

/**
 * Bytes `offset` to `offset + length` of the chat file, only when they lie
 * inside one part of one message, as the file says. A fence's bytes come as
 * they are. Prose comes with the archive's escape removed from every line
 * that starts inside the range, so it can be shorter than `length`: the next
 * range still starts at `offset + length`.
 */
export function readBlock(
  deps: ArchiveReadDeps,
  uuid: string,
  offset: number,
  length: number,
): Promise<ArchiveBlock> {
  if (length < 1 || length > HISTORY_ARCHIVE_LIMITS.rangeBytes || offset < 0)
    return Promise.reject(new HistoryError('history_range_invalid'));
  return withFreshOffsets(deps, uuid, () =>
    withArchiveText(deps.paths, { kind: 'chat', uuid }, deps.text ?? {}, async (file) => {
      if (offset + length > file.size) throw new HistoryError('history_range_invalid');
      const record = await withOffsets(deps, uuid, file.size, (read) => recordAt(read, offset));
      if (record === STALE) return STALE;
      if (record === null) throw new HistoryError('history_range_invalid');
      // Its end decides which message holds the range, so it is checked first (X1).
      if (!(await recordEndHolds(file, record))) return STALE;
      if (offset >= record.offset + record.length) throw new HistoryError('history_range_invalid');
      const holding = await partHolding(file, record, offset, length);
      if (holding === null) return STALE;
      if (holding === false) throw new HistoryError('history_range_invalid');
      const bytes = await file.read(offset, length);
      if (holding.type !== 'prose') return { bytes, type: holding.type };
      const end = record.offset + record.length;
      return {
        bytes: await unescapeProseBytes(file, bytes, offset, holding.offset, end),
        type: holding.type,
      };
    }),
  );
}
