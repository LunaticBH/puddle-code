import { parser, type Token } from 'stream-json/parser.js';

/**
 * Bounded JSON for transcript lines too large for JSON.parse (over 64 KiB).
 *
 * A stream-json token pass keeps the record's shape but cuts what it retains:
 * strings to 16 KiB (keeping their exact byte length), arrays to 256 items,
 * nesting to 64 levels and the whole retained record to 256 KiB. The top-level
 * `type` is noted as soon as it is seen, wherever it sits in the line, so a
 * caller can skip housekeeping records without building them.
 *
 * Once the 256 KiB budget is spent, short scalars (strings of at most 256
 * bytes, numbers, booleans, null) that are members of the record or of an
 * object directly inside it are still kept, from a separate 16 KiB reserve.
 * A record's identifiers can then come after a heavy body: Claude writes
 * `uuid` after `message`, and the conversation's links must survive a tool
 * result full of screenshots.
 *
 * Results never carry parser messages: those quote the input, and transcript
 * input is conversation content.
 */
export const BOUNDED_JSON_LIMITS = Object.freeze({
  stringBytes: 16 * 1024,
  arrayItems: 256,
  depth: 64,
  recordBytes: 256 * 1024,
  /** Kept for short shallow scalars after the record budget is spent. */
  reserveBytes: 16 * 1024,
  /** Longest string, and key, the reserve keeps. */
  reserveStringBytes: 256,
  /** Members of the record (1) or of an object directly inside it (2). */
  reserveDepth: 2,
  /** A member whose key is longer is left out and the record marked truncated. */
  keyBytes: 256,
  numberChars: 64,
  typeChars: 128,
});

/** Fixed charge per retained value, so many tiny values still spend the budget. */
const VALUE_COST = 16;

/**
 * Stands in for a value that was not kept whole. `string` keeps a head of at
 * most 16 KiB and the string's exact UTF-8 byte length. `array` is appended as
 * the last item of a cut array and counts the items left out. `depth` replaces
 * a container nested too deeply, `number` a number literal over 64 characters.
 */
export class Cut {
  constructor(
    readonly kind: 'string' | 'array' | 'depth' | 'number',
    readonly bytes = 0,
    readonly count = 0,
    readonly head = '',
  ) {}
}

export type BoundedJsonStatus = 'ok' | 'skipped' | 'invalid';

export interface BoundedJsonResult {
  /** The retained value. Undefined unless the status is `ok`. */
  value: unknown;
  /** The top-level `type` when it is a string of at most 128 characters. */
  type: string | null;
  status: BoundedJsonStatus;
  /** True when any part of the value was cut or left out. */
  truncated: boolean;
  /**
   * True when a value or member was left out with no `Cut` in its place: once
   * the 256 KiB budget is spent, later values are dropped unmarked, and so is
   * a member whose key was cut. A reader cannot tell what is missing.
   */
  omitted: boolean;
  /** What the retained value was charged against the 256 KiB budget. */
  retainedBytes: number;
}

export interface BoundedJsonOptions {
  /** Called once with the top-level type. Returning true stops building the record. */
  skipType?: (type: string) => boolean;
}

type Frame =
  /** `key` is where the next value is kept (null: leave it out), `name` the key as read. */
  | { kind: 'object'; value: Record<string, unknown>; key: string | null; name: string }
  | { kind: 'array'; value: unknown[]; overflow: number };

interface Scalar {
  kind: 'key' | 'string' | 'number';
  keep: boolean;
  /** Kept from the reserve, and only whole, because the budget was spent. */
  reserve: boolean;
  /** Retained text: the key, the string head or the number literal. */
  text: string;
  textBytes: number;
  /** Exact UTF-8 bytes of the whole value. */
  bytes: number;
  /** The value is the record's top-level `type`. */
  isType: boolean;
  typeText: string;
}

/** UTF-8 bytes of a piece of a JS string, exact even when a surrogate pair is split across pieces. */
function utf8Bytes(piece: string): number {
  if (!piece) return 0;
  let bytes = Buffer.byteLength(piece, 'utf8');
  const first = piece.charCodeAt(0);
  const last = piece.charCodeAt(piece.length - 1);
  // Buffer counts a lone surrogate as a 3-byte replacement. One half of a pair is 2 bytes.
  if (first >= 0xdc00 && first <= 0xdfff) bytes -= 1;
  if (last >= 0xd800 && last <= 0xdbff) bytes -= 1;
  return bytes;
}

/** The longest prefix of `piece` within `maxBytes` of UTF-8 that never splits a character. */
function prefixWithin(piece: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(piece, 'utf8') <= maxBytes) return piece;
  let bytes = 0;
  let index = 0;
  while (index < piece.length) {
    const code = piece.charCodeAt(index);
    const pair = code >= 0xd800 && code <= 0xdbff && index + 1 < piece.length;
    const size = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + size > maxBytes) break;
    bytes += size;
    index += pair ? 2 : 1;
  }
  return piece.slice(0, index);
}

export class BoundedJson {
  private readonly parser = parser.asStream({ packValues: false });
  private readonly stack: Frame[] = [];
  private readonly skipType: ((type: string) => boolean) | undefined;
  private scalar: Scalar | null = null;
  /** Depth of a container being skipped, counted in containers still open. */
  private skipping = 0;
  private root: unknown = undefined;
  private hasRoot = false;
  private failed = false;
  private skippedType = false;
  private exhausted = false;
  private truncated = false;
  private omitted = false;
  private retained = 0;
  private reserved = 0;
  private type: string | null = null;
  private closed: Promise<void> | null = null;

  constructor(options: BoundedJsonOptions = {}) {
    this.skipType = options.skipType;
    this.parser.on('data', (token: Token) => this.token(token));
    this.parser.on('error', () => this.fail());
  }

  /** True once the top-level type matched `skipType`: further writes are ignored. */
  get skipped(): boolean {
    return this.skippedType;
  }

  /** True once the input is known to be malformed: further writes are ignored. */
  get invalid(): boolean {
    return this.failed;
  }

  async write(text: string): Promise<void> {
    if (this.failed || this.skippedType || !text) return;
    // Skipping or failing destroys the parser mid-write. Its close settles the write too.
    await new Promise<void>((resolve) => {
      const done = () => {
        this.parser.off('close', done);
        resolve();
      };
      this.parser.once('close', done);
      this.parser.write(text, done);
    });
  }

  async finish(): Promise<BoundedJsonResult> {
    if (!this.failed && !this.skippedType) {
      this.closed ??= new Promise<void>((resolve) => {
        this.parser.once('close', resolve);
        this.parser.end();
      });
      await this.closed;
    }
    if (this.skippedType)
      return {
        value: undefined,
        type: this.type,
        status: 'skipped',
        truncated: true,
        omitted: true,
        retainedBytes: this.retained,
      };
    const complete = !this.failed && this.hasRoot && !this.stack.length && !this.scalar;
    return complete
      ? {
          value: this.root,
          type: this.type,
          status: 'ok',
          truncated: this.truncated,
          omitted: this.omitted,
          retainedBytes: this.retained,
        }
      : {
          value: undefined,
          type: null,
          status: 'invalid',
          truncated: false,
          omitted: false,
          retainedBytes: 0,
        };
  }

  dispose(): void {
    this.parser.destroy();
    this.release();
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.parser.destroy();
    this.release();
  }

  private release(): void {
    this.root = undefined;
    this.stack.length = 0;
    this.scalar = null;
  }

  /** Charge the budget, or report that the value cannot be kept. */
  private charge(bytes: number): boolean {
    if (this.exhausted) return false;
    if (this.retained + bytes > BOUNDED_JSON_LIMITS.recordBytes) {
      this.exhausted = true;
      this.truncated = true;
      this.omitted = true;
      return false;
    }
    this.retained += bytes;
    return true;
  }

  /**
   * Whether the next value is a member of a shallow object that the reserve
   * may keep: the budget is spent and the member's key was kept. `forKey`
   * asks the same for the key being read.
   */
  private reservable(forKey = false): boolean {
    const top = this.stack.at(-1);
    return (
      this.exhausted &&
      top?.kind === 'object' &&
      (forKey || top.key !== null) &&
      this.stack.length <= BOUNDED_JSON_LIMITS.reserveDepth
    );
  }

  private chargeReserve(bytes: number): boolean {
    if (this.reserved + bytes > BOUNDED_JSON_LIMITS.reserveBytes) return false;
    this.reserved += bytes;
    return true;
  }

  /** Decide whether a value starting now can be kept, before it is built. */
  private admit(cost = VALUE_COST): boolean {
    if (this.exhausted) {
      this.truncated = true;
      this.omitted = true;
      return false;
    }
    const top = this.stack.at(-1);
    if (top?.kind === 'object' && top.key === null) {
      this.truncated = true;
      this.omitted = true;
      return false;
    }
    if (top?.kind === 'array' && top.value.length >= BOUNDED_JSON_LIMITS.arrayItems) {
      top.overflow += 1;
      this.truncated = true;
      return false;
    }
    return this.charge(cost);
  }

  private attach(value: unknown): void {
    const top = this.stack.at(-1);
    if (!top) {
      if (this.hasRoot) return this.fail();
      this.root = value;
      this.hasRoot = true;
    } else if (top.kind === 'array') top.value.push(value);
    else if (top.key !== null)
      // Own data property, as JSON.parse makes, even for a `__proto__` key.
      Object.defineProperty(top.value, top.key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }

  private atTypeKey(): boolean {
    const top = this.stack[0];
    return this.stack.length === 1 && top?.kind === 'object' && top.name === 'type';
  }

  private noteType(text: string | null): void {
    this.type = text;
    if (text === null || !this.skipType?.(text)) return;
    this.skippedType = true;
    this.parser.destroy();
    this.release();
  }

  private token(token: Token): void {
    if (this.failed || this.skippedType) return;
    if (this.skipping) {
      if (token.name === 'startObject' || token.name === 'startArray') this.skipping += 1;
      else if (token.name === 'endObject' || token.name === 'endArray') this.skipping -= 1;
      return;
    }
    switch (token.name) {
      case 'startObject':
      case 'startArray': {
        if (this.stack.length >= BOUNDED_JSON_LIMITS.depth) {
          if (this.admit()) this.attach(new Cut('depth'));
          this.truncated = true;
          this.skipping = 1;
          return;
        }
        if (this.atTypeKey()) this.noteType(null);
        if (this.skippedType) return;
        // An array also reserves room for the Cut that may close it.
        if (!this.admit(token.name === 'startArray' ? 2 * VALUE_COST : VALUE_COST)) {
          this.skipping = 1;
          return;
        }
        const frame: Frame =
          token.name === 'startObject'
            ? { kind: 'object', value: {}, key: null, name: '' }
            : { kind: 'array', value: [], overflow: 0 };
        this.attach(frame.value);
        this.stack.push(frame);
        return;
      }
      case 'endObject':
      case 'endArray': {
        const frame = this.stack.pop();
        if (frame?.kind === 'array' && frame.overflow)
          frame.value.push(new Cut('array', 0, frame.overflow));
        return;
      }
      case 'startKey':
      case 'startString':
      case 'startNumber': {
        const kind =
          token.name === 'startKey' ? 'key' : token.name === 'startString' ? 'string' : 'number';
        const isType = kind !== 'key' && this.atTypeKey();
        const keep = kind === 'key' ? true : this.admit();
        const reserve = !keep && kind !== 'key' && this.reservable();
        this.scalar = {
          kind,
          keep: keep || reserve,
          reserve,
          text: '',
          textBytes: 0,
          bytes: 0,
          isType,
          typeText: '',
        };
        if (isType && kind === 'string') this.type = null;
        return;
      }
      case 'stringChunk':
      case 'numberChunk':
        return this.chunk(token.value);
      case 'endKey':
      case 'endString':
      case 'endNumber':
        return this.endScalar();
      case 'nullValue':
      case 'trueValue':
      case 'falseValue':
        if (this.atTypeKey()) this.noteType(null);
        if (this.skippedType) return;
        if (this.admit() || (this.reservable() && this.chargeReserve(VALUE_COST)))
          this.attach(token.value);
        return;
      default:
        return;
    }
  }

  private chunk(piece: string): void {
    const scalar = this.scalar;
    if (!scalar) return;
    const bytes = utf8Bytes(piece);
    scalar.bytes += bytes;
    if (scalar.isType && scalar.typeText.length <= BOUNDED_JSON_LIMITS.typeChars)
      scalar.typeText += piece.slice(0, BOUNDED_JSON_LIMITS.typeChars + 1 - scalar.typeText.length);
    if (scalar.kind === 'number') {
      if (scalar.text.length <= BOUNDED_JSON_LIMITS.numberChars)
        scalar.text += piece.slice(0, BOUNDED_JSON_LIMITS.numberChars + 1 - scalar.text.length);
      return;
    }
    const cap =
      scalar.kind === 'key'
        ? BOUNDED_JSON_LIMITS.keyBytes
        : scalar.reserve
          ? BOUNDED_JSON_LIMITS.reserveStringBytes
          : BOUNDED_JSON_LIMITS.stringBytes;
    if (!scalar.keep || scalar.textBytes >= cap) return;
    const kept =
      scalar.textBytes + bytes <= cap ? piece : prefixWithin(piece, cap - scalar.textBytes);
    scalar.text += kept;
    scalar.textBytes += kept === piece ? bytes : Buffer.byteLength(kept, 'utf8');
  }

  private endScalar(): void {
    const scalar = this.scalar;
    this.scalar = null;
    if (!scalar) return;
    if (scalar.kind === 'key') {
      const top = this.stack.at(-1);
      if (top?.kind !== 'object') return;
      // A key's own text is charged only when it is kept, which also bounds key count.
      // A cut key leaves its member out: its head is not the real name, and two
      // long keys sharing a head would otherwise overwrite each other.
      const whole = scalar.textBytes === scalar.bytes;
      top.name = whole ? scalar.text : '';
      const kept =
        whole &&
        (this.charge(scalar.textBytes) ||
          (scalar.textBytes <= BOUNDED_JSON_LIMITS.reserveStringBytes &&
            this.reservable(true) &&
            this.chargeReserve(scalar.textBytes)));
      top.key = kept ? scalar.text : null;
      if (top.key === null) {
        this.truncated = true;
        this.omitted = true;
      }
      return;
    }
    if (scalar.isType) {
      const text =
        scalar.kind === 'string' && scalar.typeText.length <= BOUNDED_JSON_LIMITS.typeChars
          ? scalar.typeText
          : null;
      this.noteType(text);
      if (this.skippedType) return;
    }
    if (!scalar.keep) return;
    if (scalar.reserve) {
      // Whole or not at all: a cut identifier would be a wrong one.
      if (scalar.kind === 'number') {
        if (scalar.text.length <= BOUNDED_JSON_LIMITS.numberChars && this.chargeReserve(VALUE_COST))
          this.attach(Number(scalar.text));
      } else if (
        scalar.textBytes === scalar.bytes &&
        this.chargeReserve(VALUE_COST + scalar.textBytes)
      )
        this.attach(scalar.text);
      return;
    }
    if (scalar.kind === 'number') {
      if (scalar.text.length > BOUNDED_JSON_LIMITS.numberChars) {
        this.truncated = true;
        this.attach(new Cut('number', scalar.bytes));
      } else this.attach(Number(scalar.text));
      return;
    }
    // The head is charged in full. A string that no longer fits is kept as a cut head.
    const room = BOUNDED_JSON_LIMITS.recordBytes - this.retained;
    const head = scalar.textBytes <= room ? scalar.text : prefixWithin(scalar.text, room);
    const headBytes = head === scalar.text ? scalar.textBytes : Buffer.byteLength(head, 'utf8');
    this.retained += headBytes;
    if (head !== scalar.text) this.exhausted = true;
    if (headBytes === scalar.bytes) this.attach(head);
    else {
      this.truncated = true;
      this.attach(new Cut('string', scalar.bytes, 0, head));
    }
  }
}

/** Build one bounded value from a whole text. */
export async function boundedJson(
  text: string,
  options: BoundedJsonOptions = {},
): Promise<BoundedJsonResult> {
  const builder = new BoundedJson(options);
  try {
    await builder.write(text);
    return await builder.finish();
  } finally {
    builder.dispose();
  }
}

/** A type pass: the top-level `type` of a record, retaining nothing else. */
export async function boundedType(text: string): Promise<string | null> {
  let found: string | null = null;
  const result = await boundedJson(text, {
    skipType: (type) => {
      found = type;
      return true;
    },
  });
  return result.status === 'skipped' ? found : null;
}
