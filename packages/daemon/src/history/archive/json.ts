/**
 * JSON text for the archive's values, written piece by piece so a spooled
 * string is escaped chunk by chunk and never joined (memory and history M2).
 * Two forms: the canonical one the source digest hashes (keys sorted, no
 * whitespace, see digest.ts) and the indented one the archive shows in tool
 * call and unknown block fences, which equals `JSON.stringify(value, null, 2)`.
 */
import { longestBacktickRun } from './fences.js';
import { isSpooled, type JsonValue } from './model.js';

/** A piece of output. May return a promise, which is awaited before the next piece. */
export type Emit = (text: string) => void | Promise<void>;

/**
 * Escapes chunked string content the way `JSON.stringify` escapes a whole
 * string: `"` and `\`, the named escapes, other control characters as `\u00xx`
 * and a lone surrogate as `\udxxx`, everything else as it is. A high surrogate
 * at a chunk's end waits for the next chunk, so a pair split between chunks is
 * written as the character it is.
 */
export class JsonStringEscaper {
  private high = '';

  push(chunk: string): string {
    const text = this.high + chunk;
    if (text === '') return '';
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.high = text.slice(-1);
      return escapeWhole(text.slice(0, -1));
    }
    this.high = '';
    return escapeWhole(text);
  }

  end(): string {
    const rest = escapeWhole(this.high);
    this.high = '';
    return rest;
  }
}

function escapeWhole(text: string): string {
  return text === '' ? '' : JSON.stringify(text).slice(1, -1);
}

/** A number as `JSON.stringify` writes it: the shortest round-trip form, `null` if not finite. */
export function jsonNumber(value: number): string {
  return JSON.stringify(value);
}

async function emitString(value: JsonValue, emit: Emit): Promise<void> {
  if (typeof value === 'string') {
    await emit(JSON.stringify(value));
    return;
  }
  if (!isSpooled(value)) return;
  await emit('"');
  const escaper = new JsonStringEscaper();
  for await (const chunk of value.chunks()) {
    const piece = escaper.push(chunk);
    if (piece !== '') await emit(piece);
  }
  await emit(escaper.end() + '"');
}

/** Sorted by UTF-16 code units, `Array.prototype.sort`'s default order. */
function sortedKeys(value: Record<string, JsonValue>): string[] {
  return Object.keys(value).sort();
}

/** The canonical JSON of `value`: keys sorted, no whitespace (pinned in digest.ts). */
export async function writeCanonicalJson(value: JsonValue, emit: Emit): Promise<void> {
  if (value === null || typeof value === 'boolean') return void (await emit(String(value)));
  if (typeof value === 'number') return void (await emit(jsonNumber(value)));
  if (typeof value === 'string' || isSpooled(value)) return emitString(value, emit);
  if (Array.isArray(value)) {
    await emit('[');
    for (let i = 0; i < value.length; i++) {
      if (i > 0) await emit(',');
      await writeCanonicalJson(value[i]!, emit);
    }
    await emit(']');
    return;
  }
  await emit('{');
  let first = true;
  for (const key of sortedKeys(value)) {
    await emit(`${first ? '' : ','}${JSON.stringify(key)}:`);
    first = false;
    await writeCanonicalJson(value[key]!, emit);
  }
  await emit('}');
}

/** `value` as `JSON.stringify(value, null, 2)` would write it, in pieces. */
export async function writeIndentedJson(value: JsonValue, emit: Emit, depth = 0): Promise<void> {
  if (value === null || typeof value === 'boolean') return void (await emit(String(value)));
  if (typeof value === 'number') return void (await emit(jsonNumber(value)));
  if (typeof value === 'string' || isSpooled(value)) return emitString(value, emit);
  const inner = '  '.repeat(depth + 1);
  const outer = '  '.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return void (await emit('[]'));
    await emit('[');
    for (let i = 0; i < value.length; i++) {
      await emit(`${i > 0 ? ',' : ''}\n${inner}`);
      await writeIndentedJson(value[i]!, emit, depth + 1);
    }
    await emit(`\n${outer}]`);
    return;
  }
  // Object.keys gives JSON.stringify's own order: integer keys first, then insertion order.
  const keys = Object.keys(value);
  if (keys.length === 0) return void (await emit('{}'));
  await emit('{');
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    await emit(`${i > 0 ? ',' : ''}\n${inner}${JSON.stringify(key)}: `);
    await writeIndentedJson(value[key]!, emit, depth + 1);
  }
  await emit(`\n${outer}}`);
}

/** The longest backtick run in any key or string of `value`, which bounds its JSON text's. */
export function jsonBacktickRun(value: JsonValue): number {
  if (typeof value === 'string') return longestBacktickRun(value);
  if (isSpooled(value)) return value.longestBacktickRun;
  if (value === null || typeof value !== 'object') return 0;
  let longest = 0;
  if (Array.isArray(value)) {
    for (const item of value) longest = Math.max(longest, jsonBacktickRun(item));
    return longest;
  }
  for (const [key, item] of Object.entries(value)) {
    longest = Math.max(longest, longestBacktickRun(key), jsonBacktickRun(item));
  }
  return longest;
}
