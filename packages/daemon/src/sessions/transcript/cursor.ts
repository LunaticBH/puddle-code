import { createHash } from 'node:crypto';
import { readSpans, type LineFileIdentity, type LineFiles } from './lines.js';

/**
 * Transcript page cursors (roadmap chat-mode 3.3). Agent neutral.
 *
 * A cursor is opaque base64url JSON of at most 1 KiB:
 * `{ v: 1, r: ref, a: agent id or null, o: byte offset, h: hash, i?, s?, w? }`.
 * `h` is 16 hex of SHA-256 over the up to 256 bytes before `o`. On use the
 * offset must be within the file, the byte before the line start must be a
 * `\n` and the hash must match, or the cursor is stale. The check needs no
 * daemon state and no file identity, so a cursor survives another account's
 * link to the same file, a daemon restart and the prefix rename the shared
 * store performs when it replaces a file with a longer copy that extends it.
 *
 * - `i` is the start of an oversized line that `o` lies inside. The `\n`
 *   check is then made at `i`, and the hash still covers the bytes before `o`.
 * - `s` resumes a backward scan that ran out of budget inside a long line:
 *   the next older page scans only below it.
 * - `w` holds the newest known chain records (at most 32) as 12 hex of
 *   SHA-256 over each uuid, so 32 of them fit in 1 KiB. Absent means unknown.
 */
export const CURSOR_LIMITS = Object.freeze({
  maxChars: 1024,
  hashBytes: 256,
  wanted: 32,
  refChars: 128,
});

export interface TranscriptCursorState {
  ref: string;
  agent: string | null;
  offset: number;
  inside: number | null;
  scan: number | null;
  hash: string;
  wanted: string[] | null;
}

export type TranscriptPageErrorCode = 'cursor_invalid' | 'cursor_stale' | 'invalid_request';

const ERROR_TEXT: Record<TranscriptPageErrorCode, string> = {
  cursor_invalid: 'The transcript cursor is not valid for this conversation.',
  cursor_stale: 'The transcript changed since this cursor was made.',
  invalid_request: 'The transcript page request is not valid.',
};

/** Fixed wording only: never a path, a cursor or file content. */
export class TranscriptPageError extends Error {
  constructor(readonly code: TranscriptPageErrorCode) {
    super(ERROR_TEXT[code]);
    this.name = 'TranscriptPageError';
  }
}

/** The key a chain record is known by in `w`. */
export function chainKey(uuid: string): string {
  return createHash('sha256').update(uuid, 'utf8').digest('hex').slice(0, 12);
}

/** 16 hex of SHA-256 over the bytes before a cursor's offset. */
export function cursorHash(before: Buffer): string {
  return createHash('sha256').update(before).digest('hex').slice(0, 16);
}

const isOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Encode a cursor, dropping the oldest `w` keys until it fits in 1 KiB. */
export function encodeCursor(state: TranscriptCursorState): string {
  const wanted = state.wanted ? state.wanted.slice(-CURSOR_LIMITS.wanted) : null;
  for (;;) {
    const body: Record<string, unknown> = {
      v: 1,
      r: state.ref,
      a: state.agent,
      o: state.offset,
      h: state.hash,
    };
    if (state.inside !== null) body.i = state.inside;
    if (state.scan !== null) body.s = state.scan;
    if (wanted) body.w = wanted;
    const text = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
    if (text.length <= CURSOR_LIMITS.maxChars) return text;
    if (!wanted?.length) throw new TranscriptPageError('invalid_request');
    wanted.shift();
  }
}

const KEYS = new Set(['v', 'r', 'a', 'o', 'h', 'i', 's', 'w']);

/** Parse a cursor for this conversation, or refuse it as `cursor_invalid`. */
export function decodeCursor(
  text: string,
  expect: { ref: string; agent: string | null },
): TranscriptCursorState {
  const invalid = () => new TranscriptPageError('cursor_invalid');
  if (
    typeof text !== 'string' ||
    !text ||
    text.length > CURSOR_LIMITS.maxChars ||
    !/^[A-Za-z0-9_-]+$/.test(text)
  )
    throw invalid();
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some((key) => !KEYS.has(key))) throw invalid();
  if (value.v !== 1 || value.r !== expect.ref || (value.a ?? null) !== expect.agent)
    throw invalid();
  if (!isOffset(value.o) || typeof value.h !== 'string' || !/^[0-9a-f]{16}$/.test(value.h))
    throw invalid();
  const offset = value.o;
  const inside = value.i === undefined ? null : value.i;
  const scan = value.s === undefined ? null : value.s;
  if (inside !== null && (!isOffset(inside) || inside >= offset)) throw invalid();
  if (scan !== null && (!isOffset(scan) || scan > offset || inside !== null)) throw invalid();
  let wanted: string[] | null = null;
  if (value.w !== undefined) {
    if (
      !Array.isArray(value.w) ||
      value.w.length > CURSOR_LIMITS.wanted ||
      value.w.some((key) => typeof key !== 'string' || !/^[0-9a-f]{12}$/.test(key))
    )
      throw invalid();
    wanted = value.w as string[];
  }
  return { ref: expect.ref, agent: expect.agent, offset, inside, scan, hash: value.h, wanted };
}

export interface CursorFileOptions {
  identity?: LineFileIdentity;
  files?: LineFiles;
}

const hashSpan = (offset: number) => ({
  position: Math.max(0, offset - CURSOR_LIMITS.hashBytes),
  length: Math.min(CURSOR_LIMITS.hashBytes, offset),
});

/**
 * Check a decoded cursor against the file and return the file's size. Any
 * mismatch is `cursor_stale`.
 */
export async function verifyCursor(
  path: string,
  cursor: TranscriptCursorState,
  options: CursorFileOptions = {},
): Promise<number> {
  const lineStart = cursor.inside ?? cursor.offset;
  const spans = [hashSpan(cursor.offset)];
  if (lineStart > 0) spans.push({ position: lineStart - 1, length: 1 });
  const { size, buffers } = await readSpans(path, spans, options);
  const stale = () => new TranscriptPageError('cursor_stale');
  if (cursor.offset > size) throw stale();
  if (buffers[0]!.length !== spans[0]!.length || cursorHash(buffers[0]!) !== cursor.hash)
    throw stale();
  if (lineStart > 0 && buffers[1]![0] !== 0x0a) throw stale();
  return size;
}

/** The hashes for cursors at these offsets, read through one handle. */
export async function hashesAt(
  path: string,
  offsets: readonly number[],
  options: CursorFileOptions = {},
): Promise<Map<number, string>> {
  const unique = [...new Set(offsets)];
  const { buffers } = await readSpans(path, unique.map(hashSpan), options);
  const hashes = new Map<number, string>();
  unique.forEach((offset, index) => hashes.set(offset, cursorHash(buffers[index]!)));
  return hashes;
}
