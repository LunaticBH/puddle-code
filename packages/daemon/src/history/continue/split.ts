/**
 * Long lines cut into pieces of at most 1,000 code points (memory and
 * history M15a, contract C5). A line of at most 1,000 bytes is never cut and
 * its code points are never counted. A longer one is walked code point by
 * code point: a lead byte followed by exactly the continuation bytes it
 * announces is one code point, and any other byte counts as one alone.
 * Each window holds `CONTINUE_PIECE_CODE_POINTS`. When it ends before the
 * line does, the cut falls after the last ASCII space within the window's
 * last `CONTINUE_SPLIT_WINDOW` code points, else at the window's end. Every
 * piece but the last gains the mark ` ↩`. A cut never falls inside a code
 * point, but it may separate a combining mark from its base or split a flag
 * pair: the exact text stays in `history/transcript.md`.
 *
 * A later piece of a prose line can start like a marker or a fence opener,
 * so the caller escapes it (`escapePiece`). 997 plus that backslash plus the
 * mark's two code points is 1,000.
 */
import {
  CONTINUE_LINE_MARK,
  CONTINUE_PART_LIMITS,
  CONTINUE_PIECE_CODE_POINTS,
  CONTINUE_SPLIT_WINDOW,
} from './limits.js';

const MARK = Buffer.from(CONTINUE_LINE_MARK, 'utf8');
/** Bytes the splitter holds at most: one window of four-byte code points and one partial. */
const HOLD = CONTINUE_PIECE_CODE_POINTS * 4 + 4;
/** A line of at most this many bytes is never cut. */
const UNSPLIT_BYTES = CONTINUE_PART_LIMITS.lineCodePoints;

/** Bytes of the code point starting at `bytes[i]`, or 0 when it is not yet whole. */
function codePointLength(bytes: Uint8Array, i: number, length: number): number {
  const lead = bytes[i]!;
  const need =
    lead >= 0xf0 && lead <= 0xf4
      ? 4
      : lead >= 0xe0 && lead <= 0xef
        ? 3
        : lead >= 0xc2 && lead <= 0xdf
          ? 2
          : 1;
  if (need === 1) return 1;
  for (let k = 1; k < need; k++) {
    if (i + k >= length) return 0;
    if ((bytes[i + k]! & 0xc0) !== 0x80) return 1;
  }
  return need;
}

/**
 * The incremental splitter: fed one line's bytes in any pieces, it emits each
 * piece once its cut is known, the mark appended. It holds at most about
 * 4,000 bytes. `end` emits the last piece.
 */
export class LineSplitter {
  private buffer = new Uint8Array(HOLD);
  private length = 0;
  private splitting = false;

  constructor(private readonly emit: (piece: Uint8Array) => void) {}

  push(bytes: Uint8Array): void {
    let offset = 0;
    while (offset < bytes.length) {
      const take = Math.min(bytes.length - offset, HOLD - this.length);
      this.buffer.set(bytes.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      if (!this.splitting && this.length > UNSPLIT_BYTES) this.splitting = true;
      if (this.splitting) this.cutWhole();
    }
  }

  /** Ends the line and emits its last piece (an empty line emits one empty piece). */
  end(): void {
    if (this.splitting) this.cutWhole();
    this.emit(this.buffer.slice(0, this.length));
    this.length = 0;
    this.splitting = false;
  }

  /** Emits every piece whose window ends before the bytes held do. */
  private cutWhole(): void {
    for (;;) {
      let i = 0;
      let count = 0;
      let lastSpace = -1;
      while (count < CONTINUE_PIECE_CODE_POINTS && i < this.length) {
        const size = codePointLength(this.buffer, i, this.length);
        if (size === 0) break;
        if (this.buffer[i] === 0x20 && count >= CONTINUE_PIECE_CODE_POINTS - CONTINUE_SPLIT_WINDOW)
          lastSpace = i;
        i += size;
        count++;
      }
      // The window must be full and more bytes must follow it. Else wait for
      // more, or, once the line has ended, what is held is the last piece.
      if (count < CONTINUE_PIECE_CODE_POINTS || i >= this.length) return;
      const cut = lastSpace >= 0 ? lastSpace + 1 : i;
      const piece = new Uint8Array(cut + MARK.length);
      piece.set(this.buffer.subarray(0, cut));
      piece.set(MARK, cut);
      this.emit(piece);
      this.buffer.copyWithin(0, cut, this.length);
      this.length -= cut;
    }
  }
}

/** The line cut as above, each piece but the last with the mark. */
export function splitLongLine(bytes: Uint8Array): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  const splitter = new LineSplitter((piece) => pieces.push(piece));
  splitter.push(bytes);
  splitter.end();
  return pieces;
}

const BACKSLASH = 0x5c;
const BACKTICK = 0x60;
const MARKER_START = Buffer.from('<!-- puddle:', 'latin1');
const OPENER_KIND = /^(?:thinking|tool-call|tool-result|attachment|unknown)(?:[ \t\r]|$)/;

/**
 * A later piece of a prose line with one backslash more when it starts, after
 * any number of backslashes, none included, with `<!-- puddle:` or a Puddle
 * fence opener: the archive's own prose escaping rule, tested on the piece as
 * written, its mark included.
 */
export function escapePiece(piece: Uint8Array): Uint8Array {
  let i = 0;
  while (i < piece.length && piece[i] === BACKSLASH) i++;
  let ticks = 0;
  while (i + ticks < piece.length && piece[i + ticks] === BACKTICK) ticks++;
  let forged: boolean;
  if (ticks === 0) {
    forged = Buffer.from(piece.subarray(i, i + MARKER_START.length)).equals(MARKER_START);
  } else {
    const after = Buffer.from(piece.subarray(i + ticks, i + ticks + 16)).toString('latin1');
    forged = ticks >= 3 && OPENER_KIND.test(after);
  }
  if (!forged) return piece;
  const out = new Uint8Array(piece.length + 1);
  out[0] = BACKSLASH;
  out.set(piece, 1);
  return out;
}
