import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { assertNotSymlink } from './owned-dir.js';

export type JsonObject = Record<string, unknown>;

export type JsonFileErrorCode = 'corrupt' | 'contended';

/**
 * Failures carry a fixed message naming only the file. Node's `JSON.parse`
 * errors quote part of the input, and these files can hold account details, so
 * the parse error is never attached or repeated.
 */
export class JsonFileError extends Error {
  constructor(
    readonly code: JsonFileErrorCode,
    readonly file: string,
  ) {
    super(
      code === 'corrupt'
        ? `${file}: not a valid JSON object`
        : `${file}: changed by another writer during every attempt`,
    );
    this.name = 'JsonFileError';
  }
}

export interface UpdateJsonFileOptions {
  /**
   * `abort` throws and leaves a corrupt file untouched. `replace` treats it as
   * an empty object, which only the older settings writers still use.
   */
  onCorrupt: 'abort' | 'replace';
  /** Permissions for the replacement file. Defaults to 0o600. */
  mode?: number;
}

const ATTEMPTS = 3;

/**
 * Read, mutate and atomically replace a JSON object file. The mutation gets a
 * fresh copy of the current object (an empty one when the file is absent) and
 * returns the object to write, or `undefined` to leave the file alone.
 *
 * The new content goes to a temporary file in the same directory, which is
 * renamed over the original, so a reader never sees a half-written file. When
 * the file changed between read and rename, another writer got there first:
 * the attempt is discarded and the mutation reruns on the new content, up to
 * three times. An existing symlink at `file` is refused and never followed.
 *
 * Returns whether the file was written.
 */
export function updateJsonFile(
  file: string,
  mutate: (current: JsonObject) => JsonObject | undefined,
  options: UpdateJsonFileOptions,
): boolean {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    assertNotSymlink(file);
    const raw = readRaw(file);
    const next = mutate(parse(file, raw, options.onCorrupt));
    if (next === undefined) return false;
    const temp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
    writeTemp(temp, `${JSON.stringify(next, null, 2)}\n`, options.mode ?? 0o600);
    try {
      assertNotSymlink(file);
      if (!sameContent(raw, readRaw(file))) {
        rmSync(temp, { force: true });
        continue;
      }
      renameSync(temp, file);
      return true;
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
  throw new JsonFileError('contended', file);
}

/**
 * Reads a JSON object file without writing anything: an empty object when the
 * file is absent. A symlink is refused and never followed, and a corrupt file
 * throws `JsonFileError('corrupt')`, as `updateJsonFile` with `abort` does.
 */
export function readJsonFile(file: string): JsonObject {
  assertNotSymlink(file);
  return parse(file, readRaw(file), 'abort');
}

function readRaw(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function parse(file: string, raw: Buffer | null, onCorrupt: 'abort' | 'replace'): JsonObject {
  if (raw === null) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    value = undefined;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as JsonObject;
  if (onCorrupt === 'replace') return {};
  throw new JsonFileError('corrupt', file);
}

function sameContent(a: Buffer | null, b: Buffer | null): boolean {
  if (a === null || b === null) return a === b;
  return a.equals(b);
}

function writeTemp(temp: string, content: string, mode: number): void {
  const fd = openSync(temp, 'wx', mode);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  closeSync(fd);
}
