/**
 * One Puddle fence of a message, kept up to a cap or dropped (memory and
 * history M15a, brief section 4, step 3). Only kept bytes are held, so a
 * 100 MiB tool result costs one pass and at most the cap in memory.
 *
 * `total` counts the bytes between the archive's opener and closer lines,
 * the newlines inside included. The kept bytes stop at the kind's cap, after
 * `CONTINUE_FENCE_LINES` archive lines, or just before the first backtick
 * run of `CONTINUE_FENCE_RUN_LIMIT`, whichever comes first, at a code point
 * boundary. `shown` counts the archive bytes kept, before any mark. The
 * fence is chosen again over the kept bytes, so content cannot close it.
 */
import type { FenceKind } from '../archive/fences.js';
import { fenceFor } from '../archive/fences.js';
import { utf8Boundary } from '../archive/text-reader.js';
import { cutNote, thinkingNote, type KeptFenceKind } from './lines.js';
import {
  CONTINUE_ATTACHMENT_BYTES,
  CONTINUE_FENCE_LINES,
  CONTINUE_FENCE_RUN_LIMIT,
  CONTINUE_TOOL_CALL_BYTES,
  CONTINUE_TOOL_RESULT_BYTES,
  CONTINUE_UNKNOWN_BYTES,
} from './limits.js';
import { splitLongLine } from './split.js';

const CAPS: Record<KeptFenceKind, number> = {
  'tool-call': CONTINUE_TOOL_CALL_BYTES,
  'tool-result': CONTINUE_TOOL_RESULT_BYTES,
  attachment: CONTINUE_ATTACHMENT_BYTES,
  unknown: CONTINUE_UNKNOWN_BYTES,
};

const encoder = new TextEncoder();

/** The lines a fence becomes in a part, without newlines. */
export class FenceBlock {
  private total = 0;
  /** Archive bytes after the opener held, at most the cap plus one partial code point. */
  private readonly kept: Uint8Array;
  private keptLength = 0;
  /** Where keeping stopped for lines or a backtick run, or -1. */
  private stop = -1;
  private lines = 0;
  private run = 0;
  private runStart = 0;
  private atLineStart = true;

  constructor(
    private readonly kind: FenceKind,
    private readonly info: string,
  ) {
    this.kept = new Uint8Array(kind === 'thinking' ? 0 : CAPS[kind] + 4);
  }

  /** Bytes of one content line (no newline). */
  data(bytes: Uint8Array): void {
    this.total += bytes.length;
    if (this.kind === 'thinking' || this.stop >= 0) return;
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!;
      if (byte === 0x60) {
        if (this.run === 0) this.runStart = this.keptLength;
        this.run++;
        if (this.run >= CONTINUE_FENCE_RUN_LIMIT) {
          this.stop = this.runStart;
          return;
        }
      } else {
        this.run = 0;
      }
      if (!this.push(byte)) return;
    }
  }

  /** The end of one content line: its newline. */
  lineEnd(): void {
    this.total += 1;
    this.run = 0;
    if (this.kind === 'thinking' || this.stop >= 0) return;
    if (!this.push(0x0a)) return;
    this.lines++;
    if (this.lines >= CONTINUE_FENCE_LINES) this.stop = this.keptLength;
  }

  private push(byte: number): boolean {
    if (this.keptLength === this.kept.length) {
      this.stop = this.kept.length;
      return false;
    }
    this.kept[this.keptLength++] = byte;
    return true;
  }

  /** The block's output lines for message `m`. */
  finish(m: number): Uint8Array[] {
    if (this.kind === 'thinking') return [encoder.encode(thinkingNote(this.total, m))];
    const kind = this.kind;
    const cap = CAPS[kind];
    let shown = this.stop >= 0 ? Math.min(this.stop, this.keptLength) : this.keptLength;
    if (shown > cap) shown = utf8Boundary(this.kept.subarray(0, shown), cap);
    else if (shown < this.total)
      shown = utf8Boundary(this.kept.subarray(0, this.keptLength), shown);
    const bytes = this.kept.subarray(0, shown);
    let longest = 0;
    let run = 0;
    for (const byte of bytes) {
      run = byte === 0x60 ? run + 1 : 0;
      if (run > longest) longest = run;
    }
    const out: Uint8Array[] = [encoder.encode(`${fenceFor(longest)}${this.info}`)];
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(0x0a, start);
      const end = newline === -1 ? bytes.length : newline;
      out.push(...splitLongLine(bytes.subarray(start, end)));
      start = end + 1;
    }
    out.push(encoder.encode(fenceFor(longest)));
    if (shown < this.total) out.push(encoder.encode(cutNote(kind, shown, this.total, m)));
    return out;
  }
}
