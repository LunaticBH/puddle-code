/**
 * The archive file's structure lines (memory and history M2, roadmap section
 * 4.2): message markers, Puddle's own fences and their info strings, the one
 * escape prose needs, and `scanMarkers`, the marker scanner the archive store
 * (M4) and the reader (M6) reuse. Pure, and every measure works on chunks.
 *
 * How content is kept from forging structure:
 *
 * - A marker is a whole line `<!-- puddle:m <n>[ <sender>][ <time>][ <uuid>] -->`
 *   at the start of a line, outside Puddle's fences (`MARKER`).
 * - A Puddle fence opens with a line of three or more backticks followed by one
 *   of the fixed info kinds (`FENCE_KINDS`) and closes with a line holding
 *   exactly as many backticks and nothing else. It is one backtick longer than
 *   the longest run inside, so nothing inside can close it, and its content is
 *   written verbatim.
 * - Prose is written whole, with one escape: a line that starts with any number
 *   of backslashes followed by `<!-- puddle:` or by a Puddle fence opener gets
 *   one more backslash in front (`ProseEscaper`). Markdown shows `\<` as `<`,
 *   so the line is visible, and `unescapeProse` removes exactly one backslash,
 *   so the escape is reversible. The escaped forms are a superset of what the
 *   scanner accepts, so no prose line can read as structure.
 */

/** The info string kinds of Puddle's fences, in the order section 4.2 names them. */
export const FENCE_KINDS = [
  'thinking',
  'tool-call',
  'tool-result',
  'attachment',
  'unknown',
] as const;
export type FenceKind = (typeof FENCE_KINDS)[number];

/** A name from the export in an info string is cut to this many code points. */
export const INFO_NAME_CHARS = 120;
/** What a name that is missing, empty or only spaces becomes. */
export const UNNAMED = 'unnamed';

const SENDER = /^[a-z][a-z0-9_]{0,39}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One whole marker line. The fields are told apart by shape: a sender is a
 * lower-case identifier without `-`, a time starts with a digit and a uuid has
 * dashes, so a field left out never shifts another's meaning.
 */
const MARKER =
  /^<!-- puddle:m ([1-9][0-9]{0,8})(?: ([a-z][a-z0-9_]{0,39}))?(?: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z))?(?: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))? -->$/;
/** What follows a fence's backticks on a Puddle opener line. */
const OPENER = /^(?:thinking|tool-call|tool-result|attachment|unknown)(?: |$)/;
/** Prose lines that get one more backslash: a superset of `MARKER` and Puddle openers. */
const ESCAPED =
  /^(\\+)(?=<!-- puddle:|`{3,}(?:thinking|tool-call|tool-result|attachment|unknown)(?:[ \t\r]|$))/;
const MARKER_PREFIX = '<!-- puddle:';

export interface MarkerFields {
  number: number;
  sender?: string;
  time?: string;
  uuid?: string;
}

export interface ArchiveMarker extends MarkerFields {
  /** Byte offset of the marker line's first byte. */
  offset: number;
}

/** The marker line for a message, without its newline. Fields of the wrong shape are left out. */
export function markerLine(fields: MarkerFields): string {
  if (!Number.isInteger(fields.number) || fields.number < 1 || fields.number > 999_999_999) {
    throw new Error('message number out of range');
  }
  const parts = [`<!-- puddle:m ${fields.number}`];
  if (fields.sender !== undefined && SENDER.test(fields.sender)) parts.push(fields.sender);
  if (fields.time !== undefined && TIME.test(fields.time)) parts.push(fields.time);
  if (fields.uuid !== undefined && UUID.test(fields.uuid)) parts.push(fields.uuid);
  return `${parts.join(' ')} -->`;
}

/** The fields of a marker line (without its newline), or null when it is not one. */
export function parseMarkerLine(line: string): MarkerFields | null {
  const match = MARKER.exec(line);
  if (!match) return null;
  const fields: MarkerFields = { number: Number(match[1]) };
  if (match[2] !== undefined) fields.sender = match[2];
  if (match[3] !== undefined) fields.time = match[3];
  if (match[4] !== undefined) fields.uuid = match[4];
  return fields;
}

/** The fence for content whose longest backtick run is `run`: one longer, at least three. */
export function fenceFor(run: number): string {
  return '`'.repeat(Math.max(3, run + 1));
}

/**
 * A name from the export (a tool name, a file name, a block type) made safe for
 * an info string: line breaks, other control characters and backticks become
 * spaces, runs of spaces become one, the ends are trimmed and it is cut to
 * `INFO_NAME_CHARS` code points. Empty, missing or not a string: `unnamed`.
 */
export function infoName(raw: unknown): string {
  if (typeof raw !== 'string') return UNNAMED;
  const cleaned = raw
    .replace(/[\p{Cc}\u2028\u2029`]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(cleaned).slice(0, INFO_NAME_CHARS).join('').trimEnd();
  return cut === '' ? UNNAMED : cut;
}

/** The info string of a fence: `thinking`, or the kind and a safe name. */
export function infoString(kind: FenceKind, name?: unknown): string {
  return kind === 'thinking' ? kind : `${kind} ${infoName(name)}`;
}

/** Counts UTF-8 bytes of chunked text, carrying a surrogate half between chunks. */
export class Utf8Measure {
  private total = 0;
  private high = '';

  push(chunk: string): void {
    const text = this.high + chunk;
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.high = text.slice(-1);
      this.total += Buffer.byteLength(text.slice(0, -1));
    } else {
      this.high = '';
      this.total += Buffer.byteLength(text);
    }
  }

  /** Total bytes, a trailing lone high surrogate counted as the 3 bytes it encodes to. */
  end(): number {
    const total = this.total + Buffer.byteLength(this.high);
    this.high = '';
    this.total = 0;
    return total;
  }
}

/** Encodes chunked text to UTF-8, carrying a surrogate half between chunks. */
export class Utf8Encoder {
  private high = '';

  encode(chunk: string): Buffer {
    const text = this.high + chunk;
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.high = text.slice(-1);
      return Buffer.from(text.slice(0, -1), 'utf8');
    }
    this.high = '';
    return Buffer.from(text, 'utf8');
  }

  end(): Buffer {
    const rest = Buffer.from(this.high, 'utf8');
    this.high = '';
    return rest;
  }
}

/** Measures the longest run of backticks across chunks. */
export class BacktickMeasure {
  longest = 0;
  private run = 0;

  push(chunk: string): void {
    for (let i = chunk.indexOf('`'); i !== -1;) {
      let end = i;
      while (end < chunk.length && chunk.charCodeAt(end) === 0x60) end++;
      // A run that reaches the chunk's start continues the previous chunk's run.
      this.run = i === 0 ? this.run + (end - i) : end - i;
      if (this.run > this.longest) this.longest = this.run;
      if (end === chunk.length) return;
      this.run = 0;
      i = chunk.indexOf('`', end);
    }
    if (chunk.length > 0) this.run = 0;
  }
}

export function longestBacktickRun(text: string): number {
  const measure = new BacktickMeasure();
  measure.push(text);
  return measure.longest;
}

/**
 * Applies the prose escape to chunked text. Each line is passed through as soon
 * as its first few characters decide it, so the carry is a count of leading
 * backslashes and backticks plus at most a dozen characters.
 */
export class ProseEscaper {
  private deciding = true;
  private backslashes = 0;
  private ticks = 0;
  private rest = '';

  push(chunk: string): string {
    let out = '';
    let i = 0;
    while (i < chunk.length) {
      if (!this.deciding) {
        const newline = chunk.indexOf('\n', i);
        if (newline === -1) {
          out += chunk.slice(i);
          return out;
        }
        out += chunk.slice(i, newline + 1);
        i = newline + 1;
        this.reset();
        continue;
      }
      const c = chunk[i]!;
      i++;
      if (c === '\n') {
        out += this.decided(this.decide(true)) + '\n';
        this.reset();
        continue;
      }
      if (this.rest === '' && this.ticks === 0 && c === '\\') this.backslashes++;
      else if (this.rest === '' && c === '`') this.ticks++;
      else this.rest += c;
      const verdict = this.decide(false);
      if (verdict !== 'pending') {
        out += this.decided(verdict);
        this.deciding = false;
      }
    }
    return out;
  }

  end(): string {
    const out = this.deciding ? this.decided(this.decide(true)) : '';
    this.reset();
    return out;
  }

  private reset(): void {
    this.deciding = true;
    this.backslashes = 0;
    this.ticks = 0;
    this.rest = '';
  }

  private decided(verdict: 'escape' | 'keep' | 'pending'): string {
    return (
      (verdict === 'escape' ? '\\' : '') +
      '\\'.repeat(this.backslashes) +
      '`'.repeat(this.ticks) +
      this.rest
    );
  }

  /** Whether the line so far needs the escape, or more characters to tell. */
  private decide(ended: boolean): 'escape' | 'keep' | 'pending' {
    const rest = this.rest;
    if (this.ticks === 0) {
      if (rest.startsWith(MARKER_PREFIX)) return 'escape';
      if (!ended && MARKER_PREFIX.startsWith(rest)) return 'pending';
      return 'keep';
    }
    if (rest === '' && !ended) return 'pending';
    if (this.ticks < 3) return 'keep';
    for (const kind of FENCE_KINDS) {
      if (rest.length <= kind.length) {
        if (rest === kind && ended) return 'escape';
        if (!ended && kind.startsWith(rest)) return 'pending';
      } else if (rest.startsWith(kind) && /[ \t\r]/.test(rest[kind.length]!)) {
        return 'escape';
      }
    }
    return 'keep';
  }
}

/** Prose with the escape applied, for text already in memory. */
export function escapeProse(text: string): string {
  const escaper = new ProseEscaper();
  return escaper.push(text) + escaper.end();
}

/**
 * Whether a prose line in the file carries the escape, so its first backslash
 * is not the owner's. `line` may be only the line's start, as long as it
 * holds every backslash and backtick it begins with and the dozen characters
 * after them, or the whole line.
 */
export function isEscapedProseLine(line: string): boolean {
  return ESCAPED.test(line);
}

/** Reverses `escapeProse`: one leading backslash fewer on each escaped line. */
export function unescapeProse(text: string): string {
  return text
    .split('\n')
    .map((line) => (isEscapedProseLine(line) ? line.slice(1) : line))
    .join('\n');
}

/** Bytes kept from the start of a line, after its leading backticks, to classify it. */
export const LINE_PREFIX_BYTES = 1024;

/** A Puddle fence's info string read back: its kind and the name after it, if any. */
export interface FenceInfo {
  kind: FenceKind;
  name: string | null;
}

const INFO = /^(thinking|tool-call|tool-result|attachment|unknown)(?: ([^]*))?$/;

/** The info of an opener line's text after its backticks, or null when it is not an opener. */
export function parseFenceInfo(text: string): FenceInfo | null {
  if (!OPENER.test(text)) return null;
  const match = INFO.exec(text);
  if (!match) return null;
  return { kind: match[1] as FenceKind, name: match[2] ?? null };
}

/**
 * What one line of an archive file is, by the rules above: a message marker,
 * a Puddle fence's opener or closer, a line inside a fence, or text (prose,
 * headings and the header). `start` is the line's first byte, `contentEnd`
 * the byte after its last one before the newline, and `end` the byte after
 * the newline (or the end of the input).
 */
export type ArchiveLine =
  | { kind: 'marker'; start: number; contentEnd: number; end: number; fields: MarkerFields }
  | { kind: 'opener'; start: number; contentEnd: number; end: number; info: FenceInfo }
  | { kind: 'closer' | 'inside'; start: number; contentEnd: number; end: number }
  /** `head` is the line's start, decoded, when it holds at most `LINE_PREFIX_BYTES` and no backtick. */
  | { kind: 'text'; start: number; contentEnd: number; end: number; head: string | null };

/**
 * Classifies every line of an archive file read as chunks of bytes, from
 * `base` (the byte offset of the first chunk's first byte, which must start
 * a line outside Puddle's fences). It follows Puddle's fences, so a marker
 * line inside a tool result or thinking block is not a message. The carry is
 * bounded: each line keeps a count of its leading backticks and at most
 * `LINE_PREFIX_BYTES` more, enough for any marker or opener Puddle writes,
 * and a longer line is neither. The marker scanner and the reader (M6) both
 * use it, so they can never disagree about structure.
 */
export class ArchiveLines {
  private offset: number;
  private lineStart: number;
  private atStart = true;
  private ticks = 0;
  private readonly prefix = Buffer.alloc(LINE_PREFIX_BYTES);
  private prefixLength = 0;
  private overflow = false;
  /** The open Puddle fence's length, or 0 outside one. */
  private fence = 0;

  constructor(
    private readonly onLine: (line: ArchiveLine) => void,
    base = 0,
  ) {
    this.offset = base;
    this.lineStart = base;
  }

  /** Whether the input so far ends inside a Puddle fence. */
  get insideFence(): boolean {
    return this.fence > 0;
  }

  /** The open Puddle fence's length in backticks, or 0 outside one. */
  get fenceTicks(): number {
    return this.fence;
  }

  /** The first byte of the line not yet classified (the input's end when none is open). */
  get pendingStart(): number {
    return this.lineStart;
  }

  /** The byte after the last one pushed. */
  get position(): number {
    return this.offset;
  }

  push(chunk: Uint8Array): void {
    let i = 0;
    while (i < chunk.length) {
      if (this.atStart) {
        while (i < chunk.length && chunk[i] === 0x60) {
          this.ticks++;
          i++;
        }
        if (i === chunk.length) break;
        this.atStart = false;
      }
      const newline = chunk.indexOf(0x0a, i);
      const end = newline === -1 ? chunk.length : newline;
      const room = LINE_PREFIX_BYTES - this.prefixLength;
      const take = Math.min(room, end - i);
      if (take > 0) {
        this.prefix.set(chunk.subarray(i, i + take), this.prefixLength);
        this.prefixLength += take;
      }
      if (end - i > take) this.overflow = true;
      if (newline === -1) break;
      this.classify(this.offset + newline, this.offset + newline + 1);
      i = newline + 1;
      this.newLine(this.offset + i);
    }
    this.offset += chunk.length;
  }

  /** Classifies a last line without a newline. */
  end(): void {
    if (this.offset > this.lineStart) this.classify(this.offset, this.offset);
    this.newLine(this.offset);
  }

  private newLine(start: number): void {
    this.lineStart = start;
    this.atStart = true;
    this.ticks = 0;
    this.prefixLength = 0;
    this.overflow = false;
  }

  private classify(contentEnd: number, end: number): void {
    const start = this.lineStart;
    if (this.fence > 0) {
      if (this.ticks === this.fence && this.prefixLength === 0 && !this.overflow) {
        this.fence = 0;
        this.onLine({ kind: 'closer', start, contentEnd, end });
      } else {
        this.onLine({ kind: 'inside', start, contentEnd, end });
      }
      return;
    }
    const text = this.overflow ? null : this.prefix.toString('utf8', 0, this.prefixLength);
    if (text !== null && this.ticks === 0) {
      const fields = parseMarkerLine(text);
      if (fields) {
        this.onLine({ kind: 'marker', start, contentEnd, end, fields });
        return;
      }
    } else if (text !== null && this.ticks >= 3) {
      const info = parseFenceInfo(text);
      if (info) {
        this.fence = this.ticks;
        this.onLine({ kind: 'opener', start, contentEnd, end, info });
        return;
      }
    }
    this.onLine({ kind: 'text', start, contentEnd, end, head: this.ticks === 0 ? text : null });
  }
}

/** Finds every marker in an archive file read as chunks of bytes, with each marker's byte offset. */
export class MarkerScanner {
  readonly markers: ArchiveMarker[] = [];
  private readonly lines = new ArchiveLines((line) => {
    if (line.kind === 'marker') this.markers.push({ offset: line.start, ...line.fields });
  });

  push(chunk: Uint8Array): void {
    this.lines.push(chunk);
  }

  /** Classifies a last line without a newline and returns every marker found. */
  end(): ArchiveMarker[] {
    this.lines.end();
    return this.markers;
  }
}

/** Every marker in an archive file's bytes, with its byte offset (M4 and M6 reuse this). */
export async function scanMarkers(
  chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
): Promise<ArchiveMarker[]> {
  const scanner = new MarkerScanner();
  for await (const chunk of chunks) scanner.push(chunk);
  return scanner.end();
}
