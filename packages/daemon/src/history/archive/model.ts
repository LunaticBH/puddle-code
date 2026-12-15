/**
 * The parsed conversation the archive writer takes (memory and history M2,
 * roadmap section 4.2). It is the export's own JSON, read as values, so the
 * source digest (D10) hashes exactly what the export held and the writer reads
 * the same values. Nothing here needs a whole conversation, or one large
 * string, in memory:
 *
 * - A string the reader judged too large to hold (roadmap section 4.2 says
 *   over 1 MiB) arrives as a `SpooledText`: its UTF-8 length, its longest run of
 *   backticks measured when it was spooled, and a way to read it as chunks.
 * - A conversation is its header fields plus `messages()`, an async sequence the
 *   writer may read more than once (the import reader spools each conversation
 *   to disk first, M3), one message at a time.
 *
 * Pure: no file system, clock or randomness. The real spool lives in the
 * import's `spool/` folder (M3). `memorySpool` keeps chunks in memory, for
 * tests and for content that is small anyway.
 */
import { BacktickMeasure, Utf8Measure } from './fences.js';

/** A string over this many UTF-8 bytes is spooled rather than held (roadmap section 4.2). */
export const SPOOL_THRESHOLD_BYTES = 1024 * 1024;

/** The artifact page limit: a larger recovered artifact stays only in the chat file. */
export const ARTIFACT_FILE_BYTES = 16 * 1024 * 1024;

/** Brands a spooled text. A symbol key, so no JSON object from an export can pass for one. */
export const SPOOLED: unique symbol = Symbol('puddle.archive.spooled');

export interface SpooledText {
  readonly [SPOOLED]: true;
  /** UTF-8 bytes of the whole text. */
  readonly bytes: number;
  /** The longest run of backticks anywhere in the text, measured as it was spooled. */
  readonly longestBacktickRun: number;
  /**
   * The text in order, as chunks of any size. A chunk may end inside a
   * surrogate pair, and every consumer here carries the half over.
   */
  chunks(): AsyncIterable<string>;
}

export type ArchiveText = string | SpooledText;

export type JsonValue = null | boolean | number | ArchiveText | JsonValue[] | JsonObject;

export interface JsonObject {
  [key: string]: JsonValue;
}

/** One conversation of the export. */
export interface ArchiveConversation {
  /** The conversation's own fields except `chat_messages` (`uuid`, `name`, `created_at`...). */
  readonly header: JsonObject;
  /** Its `chat_messages`, in order. Each call starts again from the first. */
  messages(): AsyncIterable<JsonValue>;
}

/** Writes one text to a spool and hands back its `SpooledText`. */
export interface SpoolWriter {
  write(chunk: string): Promise<void>;
  finish(): Promise<SpooledText>;
}

/** Where large texts go while a conversation is written (M3 supplies the import's `spool/`). */
export interface Spool {
  create(): SpoolWriter;
}

export function isSpooled(value: unknown): value is SpooledText {
  return typeof value === 'object' && value !== null && SPOOLED in value;
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isSpooled(value);
}

export function isArchiveText(value: JsonValue | undefined): value is ArchiveText {
  return typeof value === 'string' || isSpooled(value);
}

/** A field of an object, or undefined for anything else. */
export function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (!isJsonObject(value) || !Object.hasOwn(value, key)) return undefined;
  return value[key];
}

/** A field that holds a plain string (never a spooled one: header and name fields are short). */
export function stringField(value: JsonValue | undefined, key: string): string | undefined {
  const found = field(value, key);
  return typeof found === 'string' ? found : undefined;
}

export function textBytes(text: ArchiveText): number {
  return typeof text === 'string' ? Buffer.byteLength(text) : text.bytes;
}

/** The text as chunks, for a string or a spooled text alike. */
export async function* textChunks(text: ArchiveText): AsyncIterable<string> {
  if (typeof text === 'string') {
    if (text !== '') yield text;
    return;
  }
  yield* text.chunks();
}

/** Reads a whole text into memory. Callers bound its size first. */
export async function readText(text: ArchiveText): Promise<string> {
  if (typeof text === 'string') return text;
  let out = '';
  for await (const chunk of text.chunks()) out += chunk;
  return out;
}

/** A spool that keeps its chunks in memory, measuring them as a real spool must. */
export function memorySpool(): Spool {
  return {
    create(): SpoolWriter {
      const chunks: string[] = [];
      const bytes = new Utf8Measure();
      const backticks = new BacktickMeasure();
      let finished = false;
      return {
        async write(chunk: string): Promise<void> {
          if (finished) throw new Error('spool already finished');
          if (chunk === '') return;
          chunks.push(chunk);
          bytes.push(chunk);
          backticks.push(chunk);
        },
        async finish(): Promise<SpooledText> {
          finished = true;
          return spooledFrom(chunks, bytes.end(), backticks.longest);
        },
      };
    },
  };
}

function spooledFrom(chunks: readonly string[], bytes: number, run: number): SpooledText {
  return {
    [SPOOLED]: true,
    bytes,
    longestBacktickRun: run,
    async *chunks(): AsyncIterable<string> {
      yield* chunks;
    },
  };
}

/** Spools `chunks` whole through `spool`. */
export async function spoolChunks(
  spool: Spool,
  chunks: Iterable<string> | AsyncIterable<string>,
): Promise<SpooledText> {
  const writer = spool.create();
  for await (const chunk of chunks) await writer.write(chunk);
  return writer.finish();
}

/**
 * A conversation already parsed into memory (`JSON.parse` of one element of
 * `conversations.json`), for tests and small inputs. M3 builds the streamed form.
 */
export function conversationFromJson(value: JsonObject): ArchiveConversation {
  const header: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (key !== 'chat_messages') header[key] = item;
  }
  const raw = value['chat_messages'];
  const messages: JsonValue[] = Array.isArray(raw) ? raw : [];
  return {
    header,
    async *messages(): AsyncIterable<JsonValue> {
      yield* messages;
    },
  };
}
