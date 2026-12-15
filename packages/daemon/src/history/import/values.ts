/**
 * Builds one JSON value from `stream-json` tokens with bounded memory (memory
 * and history M3, roadmap section 4.2). Strings arrive in chunks. A string is
 * held while it stays within 1 MiB (`SPOOL_THRESHOLD_BYTES`) and within what is
 * left of the value's budget; past either it goes to the spool file in chunks
 * and becomes a spooled text, so no string over 1 MiB is ever held. Keys,
 * numbers and nesting have their own caps, and a value that passes one fails
 * with a reason the reader reports.
 */
import {
  SPOOL_THRESHOLD_BYTES,
  type JsonObject,
  type JsonValue,
  type SpoolWriter,
} from '../archive/model.js';
import { VALUE_LIMITS } from './limits.js';
import { setOwn, type SpoolFile } from './spool.js';

/** Spooled text is written in pieces of at least this many UTF-16 code units. */
const SPOOL_GATHER_CHARS = 32 * 1024;

/** The `stream-json` tokens the reader uses (keys, strings and numbers streamed, never packed). */
export type Token =
  | { name: 'startObject' | 'endObject' | 'startArray' | 'endArray' }
  | { name: 'startKey' | 'endKey' | 'startString' | 'endString' | 'startNumber' | 'endNumber' }
  | { name: 'stringChunk' | 'numberChunk'; value: string }
  | { name: 'nullValue'; value: null }
  | { name: 'trueValue'; value: true }
  | { name: 'falseValue'; value: false }
  | { name: string; value?: unknown };

export type ValueFault = 'value_too_large' | 'too_deep' | 'key_too_long' | 'number_too_long';

export class ValueError extends Error {
  constructor(readonly reason: ValueFault) {
    super(reason);
  }
}

/** Held bytes shared by every value of one record. */
export class ValueBudget {
  held = 0;

  constructor(readonly limit: number = VALUE_LIMITS.heldBytes) {}

  get remaining(): number {
    return Math.max(0, this.limit - this.held);
  }

  charge(bytes: number): void {
    this.held += bytes;
    if (this.held > this.limit) throw new ValueError('value_too_large');
  }

  release(bytes: number): void {
    this.held -= bytes;
  }
}

/** Observes the held part of the string being read, in UTF-8 bytes (a test hook). */
export type HoldObserver = (bytes: number) => void;

type Frame = { array: JsonValue[]; object?: undefined } | { object: JsonObject; array?: undefined };

interface PendingString {
  /** The held text, or once spooled, text gathered for the next write. */
  parts: string[];
  /** UTF-8 bytes held, before spooling. */
  bytes: number;
  /** UTF-16 code units gathered, after spooling. */
  gathered: number;
  writer: SpoolWriter | null;
}

export class ValueBuilder {
  private readonly stack: Frame[] = [];
  private key: string | null = null;
  private keyParts: string[] | null = null;
  private keyBytes = 0;
  private text: PendingString | null = null;
  private number: string | null = null;
  private root: JsonValue | undefined;
  done = false;

  constructor(
    private readonly spool: SpoolFile,
    private readonly budget: ValueBudget,
    private readonly hold?: HoldObserver,
  ) {}

  /** The finished value. */
  get value(): JsonValue {
    if (!this.done) throw new Error('value not finished');
    return this.root as JsonValue;
  }

  /** Feeds one token. Returns a promise only while a spool write is pending. */
  push(token: Token): void | Promise<void> {
    switch (token.name) {
      case 'startObject':
      case 'startArray': {
        if (this.stack.length >= VALUE_LIMITS.depth) throw new ValueError('too_deep');
        this.budget.charge(VALUE_LIMITS.valueCost);
        const frame: Frame = token.name === 'startObject' ? { object: {} } : { array: [] };
        this.place(frame.object ?? frame.array!);
        this.stack.push(frame);
        return;
      }
      case 'endObject':
      case 'endArray':
        this.stack.pop();
        if (this.stack.length === 0) this.done = true;
        return;
      case 'startKey':
        this.keyParts = [];
        this.keyBytes = 0;
        return;
      case 'endKey': {
        const key = (this.keyParts ?? []).join('');
        this.keyParts = null;
        this.budget.charge(this.keyBytes);
        this.key = key;
        return;
      }
      case 'startString':
        this.budget.charge(VALUE_LIMITS.valueCost);
        this.text = { parts: [], bytes: 0, gathered: 0, writer: null };
        return;
      case 'stringChunk':
        return this.chunk(token.value as string);
      case 'endString':
        return this.endString();
      case 'startNumber':
        this.budget.charge(VALUE_LIMITS.valueCost);
        this.number = '';
        return;
      case 'numberChunk':
        this.number = (this.number ?? '') + (token.value as string);
        if (this.number.length > VALUE_LIMITS.numberChars) throw new ValueError('number_too_long');
        return;
      case 'endNumber':
        this.place(Number(this.number ?? ''));
        this.number = null;
        this.finishScalar();
        return;
      case 'nullValue':
      case 'trueValue':
      case 'falseValue':
        this.budget.charge(VALUE_LIMITS.valueCost);
        this.place(token.name === 'nullValue' ? null : token.name === 'trueValue');
        this.finishScalar();
        return;
      default:
        return;
    }
  }

  private chunk(chunk: string): void | Promise<void> {
    if (this.keyParts !== null) {
      this.keyBytes += Buffer.byteLength(chunk);
      if (this.keyBytes > VALUE_LIMITS.keyBytes) throw new ValueError('key_too_long');
      this.keyParts.push(chunk);
      return;
    }
    const text = this.text;
    if (!text) return;
    if (text.writer) {
      // Chunks are often a few characters between escapes. Gathering them saves a write,
      // and an await, per chunk.
      text.parts.push(chunk);
      text.gathered += chunk.length;
      if (text.gathered >= SPOOL_GATHER_CHARS) return this.writeGathered(text, text.writer);
      return;
    }
    const bytes = Buffer.byteLength(chunk);
    const allowed = Math.min(SPOOL_THRESHOLD_BYTES, text.bytes + this.budget.remaining);
    if (text.bytes + bytes <= allowed) {
      text.parts.push(chunk);
      text.bytes += bytes;
      this.budget.charge(bytes);
      this.hold?.(text.bytes);
      return;
    }
    return this.spoolText(text, chunk);
  }

  private async spoolText(text: PendingString, chunk: string): Promise<void> {
    const writer = this.spool.create();
    text.writer = writer;
    const held = text.parts;
    this.budget.release(text.bytes);
    text.parts = [];
    text.bytes = 0;
    this.hold?.(0);
    // Written separately: joined, the held text and the chunk would pass 1 MiB in one string.
    await writer.write(held.join(''));
    await writer.write(chunk);
  }

  private writeGathered(text: PendingString, writer: SpoolWriter): Promise<void> {
    const gathered = text.parts.length === 1 ? text.parts[0]! : text.parts.join('');
    text.parts = [];
    text.gathered = 0;
    return writer.write(gathered);
  }

  private endString(): void | Promise<void> {
    const text = this.text;
    this.text = null;
    if (!text) return;
    if (text.writer) return this.endSpooled(text, text.writer);
    this.place(text.parts.join(''));
    this.hold?.(0);
    this.finishScalar();
  }

  private async endSpooled(text: PendingString, writer: SpoolWriter): Promise<void> {
    if (text.gathered > 0) await this.writeGathered(text, writer);
    this.place(await writer.finish());
    this.finishScalar();
  }

  private place(value: JsonValue): void {
    const parent = this.stack.at(-1);
    if (!parent) {
      this.root = value;
      return;
    }
    if (parent.array) {
      parent.array.push(value);
      return;
    }
    setOwn(parent.object, this.key ?? '', value);
    this.key = null;
  }

  /** A scalar at the top is the whole value. */
  private finishScalar(): void {
    if (this.stack.length === 0) this.done = true;
  }
}
