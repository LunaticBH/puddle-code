import {
  TRANSCRIPT_LIMITS,
  TRANSCRIPT_PAGE_LIMITS,
  type TranscriptEntry,
  type TranscriptTail,
} from '@puddle/shared';
import { backwardChain, forwardChain, type ChainLine, type ChainResult } from './chain.js';
import type { TranscriptChainLink } from './chain.js';
import {
  CURSOR_LIMITS,
  TranscriptPageError,
  cursorHash,
  decodeCursor,
  encodeCursor,
  hashesAt,
  verifyCursor,
  type TranscriptCursorState,
} from './cursor.js';
import {
  LINE_LIMITS,
  TranscriptLinesError,
  findLineStarts,
  readLines,
  readSpans,
  type LineFileIdentity,
  type LineFiles,
  type TranscriptLine,
} from './lines.js';
import { computeTail } from './tail.js';

/**
 * Transcript pages (roadmap chat-mode 3.3). Agent neutral: an adapter's
 * projector turns lines into entries and chain links.
 *
 * With no cursor the newest page is built backwards from the end of the
 * complete lines. `before` builds backwards from a cursor and `after` reads
 * forwards from one, including the line at the cursor. Entries are always
 * oldest first, and a page holds whole lines only. Each entry carries the
 * cursor of its line's start, so a view can be restored with `before` and
 * `after` at that cursor.
 *
 * Bounds: at most `limit` entries (1 to 200) except that a page always holds
 * at least one line, a page that leaves the service room for its events and
 * conflict copies within the 256 KiB reply, and per page at most 8 MiB
 * of backward scanning plus 8 MiB of line reading (one line may run on to
 * 8 MiB plus a chunk, see `readLines`), and for a page that reaches the end
 * 1 MiB each of tail scanning and reading. A line whose entries alone would
 * break the entry or byte bound becomes one `oversized` entry, never a silent
 * gap. Reads yield to the event loop between lines.
 */
/** JSON bytes of one string character at worst: a control character or a lone surrogate. */
const ESCAPED_CHAR_BYTES = 6;

/**
 * The most bytes the transcript service adds to a page: 50 events, each with
 * a 64-character time and two 64-character account labels escaped at worst,
 * and eight conflict copy labels likewise, plus their keys. The page builder
 * leaves this room, so the service never has to drop an event to keep the
 * reply within 256 KiB.
 */
const SERVICE_BYTES =
  TRANSCRIPT_PAGE_LIMITS.events *
    (128 +
      ESCAPED_CHAR_BYTES *
        (TRANSCRIPT_LIMITS.timestampChars + 2 * TRANSCRIPT_PAGE_LIMITS.eventLabelChars)) +
  TRANSCRIPT_PAGE_LIMITS.conflictCopies *
    (8 + ESCAPED_CHAR_BYTES * TRANSCRIPT_PAGE_LIMITS.conflictLabelChars) +
  256;

export const PAGE_LIMITS = Object.freeze({
  defaultLimit: 50,
  maxLimit: 200,
  replyBytes: 256 * 1024,
  /** Room left in the reply for the service's events and conflict copies (`SERVICE_BYTES`). */
  serviceBytes: SERVICE_BYTES,
  /**
   * Room left in the reply for everything that is not an entry: `chain` up to
   * 12 KiB, two cursors of 1 KiB, the tail, 33 hidden labels of at most 64
   * characters, eight versions and the rest, about 21 KiB at worst.
   */
  reserveBytes: 24 * 1024,
  /** Most bytes `chain` takes in the reply. Older uuids are dropped first. */
  chainBytes: 12 * 1024,
  /** A hidden label longer than this is counted as `other`. */
  hiddenLabelChars: 64,
  /** Builds of one page before a file that keeps changing under it is refused. */
  attempts: 3,
  scanBytes: 8 * 1024 * 1024,
  readBytes: 8 * 1024 * 1024,
  batchLines: 256,
  tailLines: 128,
  tailScanBytes: 1024 * 1024,
  tailReadBytes: 1024 * 1024,
  newerVersions: 8,
  hiddenTypes: 32,
});

/** What an agent adapter supplies to page its transcript. */
export interface TranscriptProjector {
  /** Entries and hidden labels for one line. `cursor` is placed on every entry. */
  project(line: TranscriptLine, cursor: string): { entries: TranscriptEntry[]; hidden: string[] };
  /** For lines over 64 KiB: skip the record once its type is known. */
  skipType(type: string): boolean;
  /** The record's place in the conversation tree, or null outside it. */
  chainLink(value: unknown): TranscriptChainLink | null;
  /** The leaf a record names as the newest of the active chain, else null. */
  leafUuid(value: unknown): string | null;
  /** The agent version the projection was checked against, or null. */
  checkedVersion: string | null;
  isUncheckedVersion(version: string): boolean;
}

export interface TranscriptPageRequest {
  path: string;
  ref: string;
  /** The subagent whose file this is, or null for the conversation itself. */
  agent?: string | null;
  before?: string;
  after?: string;
  limit?: number;
  identity?: LineFileIdentity;
  files?: LineFiles;
  pause?: () => Promise<void>;
  /**
   * The tail at byte offset `end` (the end of the complete lines), when the
   * caller already knows it, such as the live follower's ring. Null leaves it
   * to the page's own bounded tail read.
   */
  knownTail?: (end: number) => TranscriptTail | null;
}

export interface TranscriptPage {
  agent_session_ref: string;
  checked_version: string | null;
  /** Record versions on the page newer than `checked_version`, at most 8. */
  newer_versions: string[];
  entries: TranscriptEntry[];
  /** Cursor for the next older page, null at the start of the file (or while `pending`). */
  older: string | null;
  /** Cursor for the next forward read. Null only while `pending`. */
  newer: string | null;
  /**
   * The newest page could not be built yet: the file ends in an unfinished
   * line too long to find the start of within the scan budget. The page is
   * empty, `older` and `newer` are null and say nothing about the file, and
   * the caller should ask again once the line is written.
   */
  pending: boolean;
  /** The newest page's leaf, else null. */
  leaf: string | null;
  /** The page's chain uuids in file order, at most 256. */
  chain: string[];
  hidden: number;
  /** Hidden records and blocks by label, at most 32 labels plus `other`. */
  hidden_types: Record<string, number>;
  /** Present when the page reaches the end of the complete lines. */
  tail: TranscriptTail | null;
  /** A forward page saw the rewind shape: reload the newest page. */
  rebranch: boolean;
}

interface PageLine {
  line: TranscriptLine;
  entries: TranscriptEntry[];
  hidden: string[];
  chain: ChainLine;
  bytes: number;
}

interface Context {
  request: TranscriptPageRequest;
  projector: TranscriptProjector;
  agent: string | null;
  limit: number;
  /** As long as any entry cursor of this ref and agent, so measured sizes hold. */
  placeholder: string;
}

/** The page alone, leaving room for what the service adds. */
const PAGE_BYTES = PAGE_LIMITS.replyBytes - PAGE_LIMITS.serviceBytes;
const ENTRY_BYTES = PAGE_BYTES - PAGE_LIMITS.reserveBytes;
/** Line reads hash the bytes before each line boundary as cursors do. */
const BOUNDARY = { bytes: CURSOR_LIMITS.hashBytes, hash: cursorHash };

/** The longest entry cursor for this ref and agent: entry cursors carry no `i`, `s` or `w`. */
function placeholderCursor(ref: string, agent: string | null): string {
  return encodeCursor({
    ref,
    agent,
    offset: Number.MAX_SAFE_INTEGER,
    inside: null,
    scan: null,
    wanted: null,
    hash: '0'.repeat(16),
  });
}

function project(context: Context, line: TranscriptLine): PageLine {
  const { projector } = context;
  const { placeholder } = context;
  const value = line.kind === 'record' ? line.value : undefined;
  const link = value === undefined ? null : projector.chainLink(value);
  const chain: ChainLine = {
    link,
    leaf: value === undefined ? null : projector.leafUuid(value),
    // It may have been a chain record: the walk must not see past it as certain.
    broken:
      line.kind === 'oversized' ||
      line.kind === 'invalid' ||
      (line.kind === 'record' && line.omitted && link === null),
  };
  let { entries, hidden } = projector.project(line, placeholder);
  let bytes = entries.length + Buffer.byteLength(JSON.stringify(entries), 'utf8');
  if (entries.length > PAGE_LIMITS.maxLimit || bytes > ENTRY_BYTES) {
    // Too much for any page: one honest row instead of a gap.
    const first = entries[0]!;
    entries = [
      {
        id: `o${line.offset}`,
        cursor: placeholder,
        uuid: link?.uuid ?? null,
        parent: link?.parent ?? null,
        at: first.at,
        version: first.version,
        branch: null,
        kind: 'oversized',
        bytes: line.bytes,
      },
    ];
    hidden = [];
    bytes = entries.length + Buffer.byteLength(JSON.stringify(entries), 'utf8');
  }
  return { line, entries, hidden, chain, bytes };
}

class Budget {
  entries = 0;
  bytes = 0;
  constructor(private readonly limit: number) {}
  full(): boolean {
    return this.entries >= this.limit;
  }
  /** Whether the line fits. An empty page always takes its first line. */
  take(line: PageLine, empty: boolean): boolean {
    const entries = this.entries + line.entries.length;
    const bytes = this.bytes + line.bytes;
    if (!empty && (entries > this.limit || bytes > ENTRY_BYTES)) return false;
    this.entries = entries;
    this.bytes = bytes;
    return true;
  }
}

function linesError(error: unknown): never {
  if (error instanceof TranscriptLinesError && error.code === 'beyond_end')
    throw new TranscriptPageError('cursor_stale');
  throw error;
}

/**
 * Read the lines starting at `starts`, ending at `end`, oldest first. A gap
 * between starts too long for any line becomes an `oversized` line without
 * being read. `budget` raw bytes at most, spending from the newest line, so
 * the oldest starts are dropped when it is short; the newest line is always
 * read. Returns the lines, the bytes read and the first start kept.
 */
async function readRange(
  context: Context,
  starts: readonly number[],
  end: number,
  budget: number,
): Promise<{ lines: TranscriptLine[]; raw: number; from: number }> {
  const { request, projector } = context;
  const spans = starts.map((start, index) => ({ start, end: starts[index + 1] ?? end }));
  const long = (span: { start: number; end: number }) =>
    span.end - span.start - 2 > LINE_LIMITS.maxLineBytes;
  // Drop the oldest spans that do not fit the budget, keeping at least one.
  let cost = 0;
  let first = spans.length;
  while (first > 0) {
    const span = spans[first - 1]!;
    const spanCost = long(span) ? 1 : span.end - span.start;
    if (first < spans.length && cost + spanCost > budget) break;
    cost += spanCost;
    first -= 1;
  }
  const kept = spans.slice(first);
  const oversized = kept.filter(long);
  const { buffers } = oversized.length
    ? await readSpans(
        request.path,
        oversized.map((span) => ({ position: span.end - 2, length: 1 })),
        { identity: request.identity, files: request.files },
      )
    : { buffers: [] as Buffer[] };
  const lines: TranscriptLine[] = [];
  let raw = oversized.length;
  let run: { start: number; end: number } | null = null;
  const flush = async () => {
    if (!run) return;
    let from = run.start;
    while (from < run.end) {
      const result = await readLines(request.path, {
        from,
        end: run.end,
        maxRawBytes: Math.max(1, run.end - from),
        skipType: (type) => projector.skipType(type),
        identity: request.identity,
        files: request.files,
        pause: request.pause,
        boundaryHash: BOUNDARY,
      }).catch(linesError);
      raw += result.stats.rawBytes;
      lines.push(...result.lines);
      if (result.next <= from || result.inside !== null) break;
      from = result.next;
      if (result.done) break;
    }
    run = null;
  };
  for (const span of kept) {
    if (!long(span)) {
      run = run ? { start: run.start, end: span.end } : { ...span };
      continue;
    }
    await flush();
    const cr = buffers[oversized.indexOf(span)]?.[0] === 0x0d ? 1 : 0;
    lines.push({
      kind: 'oversized',
      offset: span.start,
      end: span.end,
      bytes: span.end - span.start - 1 - cr,
    });
  }
  await flush();
  return { lines, raw, from: kept[0]?.start ?? end };
}

interface Built {
  lines: PageLine[];
  older: { offset: number; scan: number | null } | null;
  newer: number | null;
  newerInside: number | null;
  reachedEnd: boolean;
  /** The newest page found no line start before an unfinished last line. */
  pending?: true;
}

/** Build backwards from `before`, or from the end of the complete lines. */
async function backward(context: Context, cursor: TranscriptCursorState | null): Promise<Built> {
  const { request } = context;
  const fileOptions = { identity: request.identity, files: request.files };
  const budget = new Budget(context.limit);
  let scanLeft = PAGE_LIMITS.scanBytes;
  let readLeft = PAGE_LIMITS.readBytes;
  let low: number;
  let scanFrom: number | null = cursor?.scan ?? null;
  let prefetched: Awaited<ReturnType<typeof findLineStarts>> | null = null;

  if (cursor) {
    low = cursor.offset;
  } else {
    const { size } = await readSpans(request.path, [], fileOptions);
    if (size === 0)
      return { lines: [], older: null, newer: 0, newerInside: null, reachedEnd: true };
    const last = (await readSpans(request.path, [{ position: size - 1, length: 1 }], fileOptions))
      .buffers[0]!;
    const found = await findLineStarts(request.path, {
      before: size,
      count: PAGE_LIMITS.batchLines,
      maxRawBytes: scanLeft,
      ...fileOptions,
    }).catch(linesError);
    scanLeft -= Math.max(0, size - 1 - found.scannedFrom);
    low = size;
    if (last[0] !== 0x0a) {
      // The file ends in an unfinished line: the page ends at its start.
      // With no start found at all the scan stopped inside it (a start-of-file
      // scan always yields 0), so there is no page until the line is written.
      const partial = found.starts.pop();
      if (partial === undefined)
        return {
          lines: [],
          older: null,
          newer: null,
          newerInside: null,
          reachedEnd: false,
          pending: true,
        };
      low = partial;
    }
    prefetched = found;
  }

  const end = low;
  const taken: PageLine[] = [];
  let older: Built['older'] = null;
  for (;;) {
    const found =
      prefetched ??
      (await findLineStarts(request.path, {
        before: low,
        scannedFrom: scanFrom ?? undefined,
        count: PAGE_LIMITS.batchLines,
        maxRawBytes: Math.max(1, scanLeft),
        ...fileOptions,
      }).catch(linesError));
    if (!prefetched)
      scanLeft -= Math.max(0, (scanFrom ?? Math.max(0, low - 1)) - found.scannedFrom);
    prefetched = null;
    scanFrom = null;
    const starts = found.starts.filter((start) => start < low);
    if (!starts.length) {
      if (!found.reachedStart && low > 0) older = { offset: low, scan: found.scannedFrom };
      break;
    }
    const { lines, raw, from } = await readRange(context, starts, low, readLeft);
    readLeft -= raw;
    let stopped = false;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = project(context, lines[index]!);
      if ((budget.full() && line.entries.length > 0) || !budget.take(line, taken.length === 0)) {
        stopped = true;
        break;
      }
      taken.push(line);
      low = line.line.offset;
    }
    // Blank lines produce no line, so a fully read batch moves to its first start.
    if (!stopped) low = from;
    if (stopped || from !== starts[0]) {
      if (low > 0) older = { offset: low, scan: null };
      break;
    }
    if (low === 0) break;
    if (scanLeft <= 0 || readLeft <= 0 || budget.full()) {
      older = { offset: low, scan: null };
      break;
    }
  }
  return { lines: taken.reverse(), older, newer: end, newerInside: null, reachedEnd: !cursor };
}

/** Read forwards from a cursor's line, including it. */
async function forward(context: Context, cursor: TranscriptCursorState): Promise<Built> {
  const { request, projector } = context;
  const budget = new Budget(context.limit);
  const taken: PageLine[] = [];
  let readLeft = PAGE_LIMITS.readBytes;
  let position = cursor.offset;
  let inside = cursor.inside;
  let reachedEnd = false;
  reading: for (;;) {
    const result = await readLines(request.path, {
      from: position,
      inside: inside ?? undefined,
      maxLines: PAGE_LIMITS.batchLines,
      maxRawBytes: Math.max(1, readLeft),
      skipType: (type) => projector.skipType(type),
      identity: request.identity,
      files: request.files,
      pause: request.pause,
      boundaryHash: BOUNDARY,
    }).catch(linesError);
    readLeft -= result.stats.rawBytes;
    for (const raw of result.lines) {
      const line = project(context, raw);
      if ((budget.full() && line.entries.length > 0) || !budget.take(line, taken.length === 0)) {
        position = raw.offset;
        inside = null;
        break reading;
      }
      taken.push(line);
    }
    position = result.next;
    inside = result.inside;
    if (result.done) {
      reachedEnd = inside === null;
      break;
    }
    if (readLeft <= 0 || budget.full()) break;
  }
  return { lines: taken, older: null, newer: position, newerInside: inside, reachedEnd };
}

/** The tail from the newest lines before `end`. */
async function readTail(context: Context, end: number): Promise<TranscriptTail> {
  const { request } = context;
  const found = await findLineStarts(request.path, {
    before: end,
    count: PAGE_LIMITS.tailLines,
    maxRawBytes: PAGE_LIMITS.tailScanBytes,
    identity: request.identity,
    files: request.files,
  }).catch(linesError);
  if (!found.starts.length) return computeTail([]);
  const { lines } = await readRange(context, found.starts, end, PAGE_LIMITS.tailReadBytes);
  const { projector, placeholder } = context;
  return computeTail(lines.map((line) => projector.project(line, placeholder).entries));
}

function compareVersions(a: string, b: string): number {
  return b.localeCompare(a, 'en', { numeric: true });
}

/** The newest uuids of `chain` within `PAGE_LIMITS.chainBytes`. */
function capChain(chain: readonly string[]): string[] {
  let bytes = 2;
  let first = chain.length;
  while (first > 0) {
    const size = Buffer.byteLength(JSON.stringify(chain[first - 1]), 'utf8') + 1;
    if (bytes + size > PAGE_LIMITS.chainBytes) break;
    bytes += size;
    first -= 1;
  }
  return chain.slice(first);
}

/**
 * The page bound (the reply bound less the service's room), checked on the
 * finished page. The entry budget and the reserve keep a page within it, so
 * this only drops older `chain` uuids if escaped text made the other fields
 * larger than the reserve allows.
 */
function fitReply(page: TranscriptPage): TranscriptPage {
  let excess = Buffer.byteLength(JSON.stringify(page), 'utf8') - PAGE_BYTES;
  let drop = 0;
  while (excess > 0 && drop < page.chain.length) {
    excess -= Buffer.byteLength(JSON.stringify(page.chain[drop]), 'utf8') + 1;
    drop += 1;
  }
  return drop ? { ...page, chain: page.chain.slice(drop) } : page;
}

/** Build one page. Throws `TranscriptPageError` or `TranscriptLinesError`. */
export async function buildTranscriptPage(
  projector: TranscriptProjector,
  request: TranscriptPageRequest,
): Promise<TranscriptPage> {
  const limit = request.limit ?? PAGE_LIMITS.defaultLimit;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > PAGE_LIMITS.maxLimit ||
    (request.before !== undefined && request.after !== undefined) ||
    typeof request.ref !== 'string' ||
    !request.ref ||
    request.ref.length > 128
  )
    throw new TranscriptPageError('invalid_request');
  const agent = request.agent ?? null;
  const placeholder = placeholderCursor(request.ref, agent);
  const context: Context = { request, projector, agent, limit, placeholder };
  // A file rewritten between the line reads and the cursor hashes is built
  // again, so cursors always match the bytes the entries came from.
  for (let attempt = 0; attempt < PAGE_LIMITS.attempts; attempt += 1) {
    const page = await buildOnce(context);
    if (page) return fitReply(page);
  }
  throw new TranscriptPageError('cursor_stale');
}

/** One build, or null when the file changed between the line reads and the hashes. */
async function buildOnce(context: Context): Promise<TranscriptPage | null> {
  const { request, projector, agent } = context;
  const fileOptions = { identity: request.identity, files: request.files };
  const expect = { ref: request.ref, agent };

  let built: Built;
  let chainResult: ChainResult;
  let mode: 'newest' | 'before' | 'after';
  if (request.after !== undefined) {
    const cursor = decodeCursor(request.after, expect);
    if (cursor.scan !== null) throw new TranscriptPageError('cursor_invalid');
    await verifyCursor(request.path, cursor, fileOptions);
    built = await forward(context, cursor);
    chainResult = forwardChain(
      built.lines.map((line) => line.chain),
      cursor.wanted,
    );
    mode = 'after';
  } else if (request.before !== undefined) {
    const cursor = decodeCursor(request.before, expect);
    if (cursor.inside !== null) throw new TranscriptPageError('cursor_invalid');
    await verifyCursor(request.path, cursor, fileOptions);
    built = await backward(context, cursor);
    chainResult = backwardChain(
      built.lines.map((line) => line.chain),
      { pending: cursor.wanted },
    );
    mode = 'before';
  } else {
    built = await backward(context, null);
    chainResult = backwardChain(
      built.lines.map((line) => line.chain),
      { newest: true },
    );
    mode = 'newest';
  }

  const entryLines = built.lines.filter((line) => line.entries.length > 0);
  const offsets = entryLines.map((line) => line.line.offset);
  if (built.older) offsets.push(built.older.offset);
  if (built.newer !== null) offsets.push(built.newer);
  const hashes = await hashesAt(request.path, offsets, fileOptions);
  // The reads hashed each line boundary they crossed: those must agree.
  const seen = new Map<number, string>();
  for (const { line } of built.lines) {
    if (line.hashBefore !== undefined) seen.set(line.offset, line.hashBefore);
    if (line.hashAfter !== undefined) seen.set(line.end, line.hashAfter);
  }
  for (const [offset, hash] of hashes) {
    const read = seen.get(offset);
    if (read !== undefined && read !== hash) return null;
  }
  const cursorAt = (
    offset: number,
    extra: Partial<Pick<TranscriptCursorState, 'inside' | 'scan' | 'wanted'>> = {},
  ) =>
    encodeCursor({
      ref: request.ref,
      agent,
      offset,
      inside: null,
      scan: null,
      wanted: null,
      hash: hashes.get(offset)!,
      ...extra,
    });

  const entries: TranscriptEntry[] = [];
  const hiddenTypes = new Map<string, number>();
  let hidden = 0;
  const versions = new Set<string>();
  built.lines.forEach((line, index) => {
    for (const label of line.hidden) {
      hidden += 1;
      const key =
        label.length <= PAGE_LIMITS.hiddenLabelChars &&
        (hiddenTypes.has(label) || hiddenTypes.size < PAGE_LIMITS.hiddenTypes)
          ? label
          : 'other';
      hiddenTypes.set(key, (hiddenTypes.get(key) ?? 0) + 1);
    }
    if (!line.entries.length) return;
    const cursor = cursorAt(line.line.offset);
    const branch = chainResult.branch[index] ?? null;
    for (const entry of line.entries) {
      entries.push({ ...entry, cursor, branch });
      if (entry.version && projector.isUncheckedVersion(entry.version)) versions.add(entry.version);
    }
  });

  let tail: TranscriptTail | null = null;
  if (built.reachedEnd && built.newer !== null) {
    const records = built.lines.filter((line) => line.entries.length > 0);
    tail =
      request.knownTail?.(built.newer) ??
      (mode === 'newest' && (records.length >= 32 || built.older === null)
        ? computeTail(records.map((line) => line.entries))
        : await readTail(context, built.newer));
  }

  return {
    agent_session_ref: request.ref,
    checked_version: projector.checkedVersion,
    newer_versions: [...versions].sort(compareVersions).slice(0, PAGE_LIMITS.newerVersions),
    entries,
    older: built.older
      ? cursorAt(built.older.offset, {
          scan: built.older.scan,
          wanted: mode === 'after' ? null : chainResult.pending,
        })
      : null,
    newer:
      built.newer === null
        ? null
        : cursorAt(built.newer, { inside: built.newerInside, wanted: chainResult.known }),
    pending: built.pending === true,
    leaf: chainResult.leaf,
    chain: capChain(chainResult.chain),
    hidden,
    hidden_types: Object.fromEntries(hiddenTypes),
    tail,
    rebranch: mode === 'after' && chainResult.rebranch,
  };
}
