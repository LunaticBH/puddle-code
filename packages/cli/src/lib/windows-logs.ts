import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LogsOptions } from './logs.js';
import { sleep } from './transport/net.js';
import { CliError } from './types.js';

/**
 * `puddle logs` on a Windows host, with no `tail` or journald: the same
 * 256 KiB session tail and 200-line daemon tail, read in process with
 * positioned reads, and `--follow` by polling sizes (fs.watch is unreliable
 * for files another process appends to). The resident supervisor writes
 * `logs\supervisor.log` and its daemon's output to `logs\puddled.out.log`,
 * each moved aside to `<file>.1` past 10 MiB when it is opened (stage 4
 * plan, S4-7): a tail shorter than 200 lines continues from that rotated
 * copy, and a followed file that shrinks or is replaced was rotated: the end
 * it gained in `<file>.1` is printed, then the new file from its start.
 */

const SESSION_TAIL_BYTES = 262_144;
const DAEMON_TAIL_LINES = 200;
const FOLLOW_INTERVAL_MS = 500;
/** At most this much of one file per poll, so a burst never becomes one huge read. */
const FOLLOW_CHUNK_BYTES = 1024 * 1024;

export async function showWindowsLogs(home: string, opts: LogsOptions): Promise<void> {
  if (opts.session !== undefined) {
    const file = join(home, 'logs', opts.session, `${opts.term ?? 'agent'}.log`);
    if (!existsSync(file)) {
      throw new CliError(
        'unknown_session',
        `no log at ${file}`,
        'list sessions with: puddle status — the id is the log directory name',
      );
    }
    const size = statSync(file).size;
    const start = Math.max(0, size - SESSION_TAIL_BYTES);
    opts.write(readRange(file, start, size).toString('utf8'));
    if (opts.follow) await follow([{ file, offset: size }], opts);
    return;
  }

  const files = DAEMON_LOGS.map((name) => join(home, 'logs', name)).filter(
    (file) => existsSync(file) || existsSync(`${file}.1`),
  );
  if (files.length === 0) {
    opts.write(`no daemon logs found — the supervisor writes them to ${join(home, 'logs')}\n`);
    return;
  }
  const tracked = files.map((file, index) => {
    const size = existsSync(file) ? statSync(file).size : 0;
    // Like tail with several files: a header names each one.
    const separator = index === 0 ? '' : '\n';
    opts.write(`${separator}==> ${file} <==\n${rotatedTail(file, size, DAEMON_TAIL_LINES)}`);
    return { file, offset: size };
  });
  if (opts.follow) await follow(tracked, opts);
}

/** The supervisor's own log, then its daemon's output. */
const DAEMON_LOGS = ['supervisor.log', 'puddled.out.log'];

/** The last `count` lines of `file`, continued from its rotated `<file>.1` when short. */
function rotatedTail(file: string, size: number, count: number): string {
  const current = size === 0 ? '' : lastLines(file, size, count);
  const have = current === '' ? 0 : current.split('\n').length - (current.endsWith('\n') ? 1 : 0);
  const rotated = `${file}.1`;
  if (have >= count || !existsSync(rotated)) return current;
  let older = lastLines(rotated, statSync(rotated).size, count - have);
  if (older !== '' && !older.endsWith('\n')) older += '\n';
  return older + current;
}

function readRange(file: string, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  if (buffer.length === 0) return buffer;
  const fd = openSync(file, 'r');
  try {
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** The last `count` lines, reading backwards in chunks so a large log is never loaded whole. */
export function lastLines(file: string, size: number, count: number): string {
  const chunk = 64 * 1024;
  let start = size;
  // Bytes, decoded once at the end: a chunk boundary may fall inside a
  // multibyte character, and decoding each chunk alone would print U+FFFD.
  const chunks: Buffer[] = [];
  let newlines = 0;
  while (start > 0) {
    const from = Math.max(0, start - chunk);
    const data = readRange(file, from, start);
    chunks.push(data);
    for (const byte of data) if (byte === 0x0a) newlines += 1;
    start = from;
    // One more newline than lines: the last line's terminator.
    if (newlines > count) break;
  }
  // Only the earliest chunk's start can fall mid-character, and when more
  // lines were read than asked for that partial first line is sliced off.
  const text = Buffer.concat(chunks.reverse()).toString('utf8');
  const lines = text.split('\n');
  const trailing = lines.at(-1) === '' ? lines.pop() : undefined;
  return lines.slice(-count).join('\n') + (trailing === '' ? '\n' : '');
}

async function follow(
  files: Array<{ file: string; offset: number }>,
  opts: LogsOptions,
): Promise<void> {
  // Appends may end mid-character; each file keeps its own decoder. The
  // identity tells a rotation from growth even when the new file is
  // already as long as the old offset.
  const tracked: Followed[] = files.map((entry) => ({
    ...entry,
    identity: fileIdentity(entry.file),
    decoder: new StringDecoder('utf8'),
  }));
  let last = tracked.at(-1)!.file;
  while (!opts.signal?.aborted) {
    await sleep(FOLLOW_INTERVAL_MS);
    for (const entry of tracked) {
      let size: number;
      let identity: string;
      try {
        const stats = statSync(entry.file, { bigint: true });
        size = Number(stats.size);
        identity = `${stats.dev}:${stats.ino}`;
      } catch {
        continue; // Rotated away for a moment.
      }
      const replaced = entry.identity !== undefined && identity !== entry.identity;
      if (replaced || size < entry.offset) {
        // Rotated: the supervisor renamed the file to `<file>.1` past 10 MiB.
        // What the old file gained since the last poll (often the crash
        // that caused the restart) is now at the end of that copy: print it,
        // then start again from the new file's beginning with a fresh
        // decoder, since a character split at the old end never continues.
        const header = tracked.length > 1 && last !== entry.file;
        if (drainRotated(entry, opts, header)) last = entry.file;
        entry.offset = 0;
        entry.decoder = new StringDecoder('utf8');
      }
      entry.identity = identity;
      if (size === entry.offset) continue;
      const data = readRange(
        entry.file,
        entry.offset,
        Math.min(size, entry.offset + FOLLOW_CHUNK_BYTES),
      );
      entry.offset += data.length;
      if (tracked.length > 1 && last !== entry.file) opts.write(`\n==> ${entry.file} <==\n`);
      last = entry.file;
      opts.write(entry.decoder.write(data));
    }
  }
}

interface Followed {
  file: string;
  offset: number;
  /** `dev:ino` of the file being read, undefined until it exists. */
  identity: string | undefined;
  decoder: StringDecoder;
}

function fileIdentity(file: string): string | undefined {
  try {
    const stats = statSync(file, { bigint: true });
    return `${stats.dev}:${stats.ino}`;
  } catch {
    return undefined;
  }
}

/**
 * Print what a rotated file gained after `entry.offset`, from its `<file>.1`
 * copy, and flush the old decoder. Returns whether anything was printed. The
 * copy is read only when it is the file that was followed (same identity),
 * or, with no identity known, when it is at least as long as the offset; a
 * truncated rather than rotated file has nothing to recover.
 */
function drainRotated(entry: Followed, opts: LogsOptions, header: boolean): boolean {
  const rotated = `${entry.file}.1`;
  let size = -1;
  try {
    const stats = statSync(rotated, { bigint: true });
    const same =
      entry.identity === undefined
        ? stats.size >= BigInt(entry.offset)
        : `${stats.dev}:${stats.ino}` === entry.identity;
    if (same) size = Number(stats.size);
  } catch {
    // No rotated copy: nothing to recover.
  }
  let text = '';
  for (let offset = entry.offset; offset < size;) {
    const data = readRange(rotated, offset, Math.min(size, offset + FOLLOW_CHUNK_BYTES));
    if (data.length === 0) break;
    offset += data.length;
    text += entry.decoder.write(data);
  }
  text += entry.decoder.end();
  if (text === '') return false;
  if (header) opts.write(`\n==> ${entry.file} <==\n`);
  opts.write(text);
  return true;
}
