import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fstatSync,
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

export type JsonFileErrorCode = 'corrupt' | 'contended' | 'too_large';

const MESSAGES: Record<JsonFileErrorCode, string> = {
  corrupt: 'not a valid JSON object',
  contended: 'changed by another writer during every attempt',
  too_large: 'larger than Puddle reads',
};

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
    super(`${file}: ${MESSAGES[code]}`);
    this.name = 'JsonFileError';
  }
}

export interface ReadJsonFileOptions {
  /**
   * A file larger than this is refused with `JsonFileError('too_large')`
   * before it is read, so an agent's ever-growing file never blocks the
   * daemon on one synchronous read and parse. Unbounded when absent.
   */
  maxBytes?: number;
}

export interface UpdateJsonFileOptions extends ReadJsonFileOptions {
  /**
   * `abort` throws and leaves a corrupt file untouched. `replace` treats it as
   * an empty object, which only the older settings writers still use.
   */
  onCorrupt: 'abort' | 'replace';
  /**
   * `empty` (the default) hands the mutation an empty object for a missing
   * file, which the write then creates. `skip` returns false without calling
   * the mutation, and a file removed before the rename is never recreated.
   */
  onAbsent?: 'empty' | 'skip';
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
 * On Windows a rename refused because the file is briefly open is tried again
 * (`replaceIfUnchanged`).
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
    const raw = readRaw(file, options.maxBytes);
    // A file removed since an earlier attempt is caught here too.
    if (raw === null && options.onAbsent === 'skip') return false;
    const next = mutate(parse(file, raw, options.onCorrupt));
    if (next === undefined) return false;
    const temp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
    writeTemp(temp, `${JSON.stringify(next, null, 2)}\n`, options.mode ?? 0o600);
    try {
      const unchanged = () => {
        assertNotSymlink(file);
        return sameContent(raw, readRaw(file, options.maxBytes));
      };
      if (!replaceIfUnchanged(temp, file, unchanged)) {
        rmSync(temp, { force: true });
        continue;
      }
      return true;
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
  throw new JsonFileError('contended', file);
}

/** Refusals a Windows rename over a briefly open file gives: a scanner, an editor, the agent. */
const RENAME_BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_TRIES = 3;
const RENAME_PAUSE_MS = 50;

/**
 * Renames `temp` over `file` when `unchanged` still holds, and returns false
 * without renaming when it does not. On Windows a rename over a file another
 * process holds open is refused, so a busy refusal is tried again up to three
 * times, 50 ms apart, checking the content again each time. Any other error,
 * or the last busy one, is thrown. POSIX renames once.
 */
export function replaceIfUnchanged(
  temp: string,
  file: string,
  unchanged: () => boolean,
  platform: NodeJS.Platform = process.platform,
  rename: (from: string, to: string) => void = renameSync,
  pause: (ms: number) => void = pauseSync,
): boolean {
  for (let tries = 1; ; tries += 1) {
    if (!unchanged()) return false;
    try {
      rename(temp, file);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || !RENAME_BUSY.has(code) || tries >= RENAME_TRIES) throw error;
    }
    pause(RENAME_PAUSE_MS);
  }
}

function pauseSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Reads a JSON object file without writing anything: an empty object when the
 * file is absent. A symlink is refused and never followed, and a corrupt file
 * throws `JsonFileError('corrupt')`, as `updateJsonFile` with `abort` does.
 */
export function readJsonFile(file: string, options: ReadJsonFileOptions = {}): JsonObject {
  assertNotSymlink(file);
  return parse(file, readRaw(file, options.maxBytes), 'abort');
}

/** The file's bytes, or null when it is absent. The size is checked on the open file. */
function readRaw(file: string, maxBytes?: number): Buffer | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    if (maxBytes !== undefined && fstatSync(fd).size > maxBytes) {
      throw new JsonFileError('too_large', file);
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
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
