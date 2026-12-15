/**
 * How a value is stored in a spool record (memory and history M3). Plain JSON
 * cannot say "this string is spooled", and any marker object could also come
 * from an export. So every array is written with a leading tag: `[0, ...items]`
 * is an array and `[1, start, end, bytes, run]` is a spooled text. Objects,
 * strings, numbers, booleans and null are written as they are, and no export
 * value can pass for a spooled text.
 */
import { isSpooled, type JsonObject, type JsonValue } from '../archive/model.js';
import { setOwn, spoolLocation, type SpoolFile } from './spool.js';

const ARRAY = 0;
const SPOOLED_TEXT = 1;

type Tagged = null | boolean | number | string | Tagged[] | { [key: string]: Tagged };

export function encodeRecord(value: JsonValue): string {
  return JSON.stringify(tag(value));
}

function tag(value: JsonValue): Tagged {
  if (value === null || typeof value !== 'object') return value;
  if (isSpooled(value)) {
    const where = spoolLocation(value);
    if (!where) throw new Error('a spooled text from another spool cannot be recorded');
    return [SPOOLED_TEXT, where[0], where[1], value.bytes, value.longestBacktickRun];
  }
  if (Array.isArray(value)) return [ARRAY, ...value.map(tag)];
  const out: { [key: string]: Tagged } = {};
  for (const key of Object.keys(value)) setOwn(out, key, tag(value[key]!));
  return out;
}

/** Reads a record back, its spooled texts reading from `file`. */
export function decodeRecord(json: string, file: SpoolFile): JsonValue {
  return untag(JSON.parse(json) as Tagged, file);
}

function untag(value: Tagged, file: SpoolFile): JsonValue {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    if (value[0] === SPOOLED_TEXT) {
      const [, start, end, bytes, run] = value as [number, number, number, number, number];
      return file.text(start, end, bytes, run);
    }
    if (value[0] !== ARRAY) throw new Error('bad spool record');
    const out: JsonValue[] = [];
    for (let i = 1; i < value.length; i++) out.push(untag(value[i]!, file));
    return out;
  }
  const out: JsonObject = {};
  for (const key of Object.keys(value)) setOwn(out, key, untag(value[key]!, file));
  return out;
}
