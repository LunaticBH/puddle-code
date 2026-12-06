import { watch } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SessionStatus, TranscriptEntry, TranscriptTail } from '@puddle/shared';
import { CURSOR_LIMITS, cursorHash } from './cursor.js';
import {
  LINE_LIMITS,
  SPAN_MAX_BYTES,
  findLineStarts,
  readLines,
  readSpans,
  type LineFile,
  type LineFileIdentity,
  type LineFiles,
} from './lines.js';
import {
  PAGE_LIMITS,
  buildTranscriptPage,
  type TranscriptPage,
  type TranscriptProjector,
} from './pages.js';
import { computeTail } from './tail.js';

/**
 * The live transcript follower (roadmap chat-mode 3.5). Agent neutral. One
 * follower per followed session, shared through `TranscriptFollowers`.
 *
 * A `stat` poll is the truth and a directory watch only a hint: 500 ms while
 * the session is starting or running, 3 s otherwise, nothing without
 * subscribers. A hint brings the next pass forward, but no closer than
 * 100 ms after the last pass started, and the watch closes with the last
 * subscriber. A pass that succeeds ends any backoff. On win32 it polls only,
 * until fact R22 shows a watch fires through a junction and does not block
 * adoption's rename.
 *
 * Each pass checks the file it follows again. A failed `stat`, a changed
 * device or inode or a link where the file was finds the transcript again
 * through `resolve` (the transcript service's guard), as does `refresh()`
 * (a session or migration change) and every 30 s. Growth is read forwards
 * from the end of the complete lines it has seen, after checking the 256
 * bytes before that end. A write without a newline changes nothing. A
 * shrink emits `reset` with `truncated`, a failed check or another file
 * `replaced`, and a transcript that cannot be found any more `missing`.
 *
 * A ring of the newest complete lines (at most 200 lines and 256 KiB) answers
 * `after` page requests near the end without reading the file, and keeps the
 * tail current. It holds bytes the follower read, never more, so a request it
 * cannot answer exactly (a cursor before the ring) returns null and the
 * caller reads the file.
 *
 * Bounds: a pass reads at most 256 KiB of growth plus 256 bytes, else it
 * reads the newest 256 KiB and starts its ring there. Only a file ending in
 * an unfinished line with no newline in that window costs one bounded
 * backward scan (8 MiB), once per size. It holds no writers, so maintenance
 * needs no drain. Nothing here quotes file content: errors are logged by name.
 */
export const FOLLOWER_LIMITS = Object.freeze({
  /** Poll interval while the session is starting or running. */
  activeMs: 500,
  /** Poll interval otherwise. */
  idleMs: 3000,
  /** The path is found again at least this often. */
  resolveMs: 30_000,
  /** Longest delay between passes while the transcript is missing or failing. */
  backoffMs: 30_000,
  /** A watch hint starts a pass no sooner than this after the last pass started. */
  hintMs: 100,
  /**
   * A recheck of a missing transcript starts a lookup no sooner than this
   * after the last one: without a cached path the lookup lists the account's
   * projects folder, and a busy project changes its sessions often.
   */
  recheckMissingMs: 1000,
  ringLines: 200,
  ringBytes: 256 * 1024,
  /** Followers one registry holds. */
  followers: 64,
});

export interface FollowerTarget {
  /** The checked real path. */
  path: string;
  identity: LineFileIdentity;
  ref: string;
  projector: TranscriptProjector;
}

export type FollowerResetReason = 'truncated' | 'replaced' | 'missing';

export type FollowerEvent =
  /** Complete lines were appended. `end` is the end of the complete lines now. */
  | { type: 'changed'; end: number }
  /**
   * A switch, migration or resume of the session was recorded (chat-mode C12).
   * The file may not have grown, but a page pulled now carries the new marker.
   */
  | { type: 'marked' }
  /** What was read before no longer holds: reload the newest page. */
  | { type: 'reset'; reason: FollowerResetReason };

export interface FollowerWatch {
  close(): void;
}

export type FollowerWatchFactory = (dir: string, onChange: () => void) => FollowerWatch | null;

export interface FollowerTimers {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface FollowerDeps {
  /** The checked transcript, or null when it cannot be found. Never throws. */
  resolve(): Promise<FollowerTarget | null>;
  /** The session's status, for the poll interval. */
  status(): SessionStatus | null;
  watch?: FollowerWatchFactory;
  timers?: FollowerTimers;
  platform?: NodeJS.Platform;
  /** For tests: how the file is opened. */
  files?: LineFiles;
}

interface RingLine {
  offset: number;
  end: number;
  entries: TranscriptEntry[];
}

const HASH_BYTES = CURSOR_LIMITS.hashBytes;
const EMPTY = Buffer.alloc(0);
/** Entries in the ring are for the tail only, so they carry no real cursor. */
const RING_CURSOR = 'ring';

const nodeTimers: FollowerTimers = {
  now: () => Date.now(),
  set: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

const nodeWatch: FollowerWatchFactory = (dir, onChange) => {
  try {
    const watcher = watch(dir, { persistent: false }, () => onChange());
    // A failed watch costs nothing: the poll is the truth.
    watcher.on('error', () => watcher.close());
    return { close: () => watcher.close() };
  } catch {
    return null;
  }
};

/**
 * A read-only file over bytes held in memory, starting at byte `start` of a
 * file of `start + bytes.length` bytes. A read before `start` fails, so a
 * page that needs bytes the ring does not hold fails instead of guessing.
 */
function memoryFiles(
  path: string,
  start: number,
  bytes: Buffer,
  identity: LineFileIdentity,
): LineFiles {
  const file: LineFile = {
    read: async (buffer, offset, length, position) => {
      if (position < start) throw Object.assign(new Error('outside the ring'), { code: 'ERING' });
      const from = position - start;
      const count = Math.max(0, Math.min(length, bytes.length - from));
      bytes.copy(buffer, offset, from, from + count);
      return { bytesRead: count };
    },
    stat: async () => ({
      size: start + bytes.length,
      isFile: () => true,
      dev: identity.dev,
      ino: identity.ino,
    }),
    close: async () => undefined,
  };
  return {
    open: async (opened) => {
      if (opened !== path) throw Object.assign(new Error('not the ring'), { code: 'ENOENT' });
      return file;
    },
  };
}

/** Bytes `from` to `to` through one bounded open, and the size at open. */
async function readRaw(
  path: string,
  from: number,
  to: number,
  options: { identity: LineFileIdentity; files?: LineFiles },
): Promise<{ size: number; bytes: Buffer }> {
  const spans: { position: number; length: number }[] = [];
  for (let position = from; position < to; position += SPAN_MAX_BYTES)
    spans.push({ position, length: Math.min(SPAN_MAX_BYTES, to - position) });
  const { size, buffers } = await readSpans(path, spans, options);
  return { size, bytes: Buffer.concat(buffers) };
}

const sameFile = (a: LineFileIdentity, b: LineFileIdentity) => a.dev === b.dev && a.ino === b.ino;

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

export class TranscriptFollower {
  private readonly listeners = new Set<(event: FollowerEvent) => void>();
  private readonly timers: FollowerTimers;
  private readonly platform: NodeJS.Platform;
  private target: FollowerTarget | null = null;
  /** End of the complete lines followed, or null until known. */
  private followed: number | null = null;
  /** Hash of the up to 256 bytes before `followed`. */
  private followedHash = '';
  private ringStart = 0;
  private ringBytes: Buffer = EMPTY;
  private ringLines: RingLine[] = [];
  private tailCache: { end: number; tail: TranscriptTail | null } | null = null;
  /** The `stat` of the last pass that read, so an unchanged file is not read again. */
  private seen: { size: number; mtimeMs: number } | null = null;
  /** A size at which an unfinished last line could not be placed. */
  private stuck: number | null = null;
  private resolvedAt = Number.NEGATIVE_INFINITY;
  private resolveDue = true;
  /** A transcript was followed once, so its loss and return are news. */
  private known = false;
  private failures = 0;
  private timer: unknown = null;
  /** When the waiting timer fires, on `timers.now()`'s clock. */
  private timerAt = Number.POSITIVE_INFINITY;
  private running: Promise<void> | null = null;
  private again = false;
  /** A watch hint arrived during a pass. */
  private hinted = false;
  /** A recheck of a missing transcript arrived during a pass. */
  private recheckHeld = false;
  private passStartedAt = Number.NEGATIVE_INFINITY;
  private watcher: { dir: string; handle: FollowerWatch | null } | null = null;
  private disposed = false;

  constructor(private readonly deps: FollowerDeps) {
    this.timers = deps.timers ?? nodeTimers;
    this.platform = deps.platform ?? process.platform;
  }

  /** End of the complete lines followed, or null until known. */
  get end(): number | null {
    return this.followed;
  }

  /** Where the ring starts and how many lines it holds. It always ends at `end`. */
  get ring(): { start: number; lines: number } {
    return { start: this.ringStart, lines: this.ringLines.length };
  }

  /** Listen for changes. The first listener starts following, the last stops polling. */
  subscribe(listener: (event: FollowerEvent) => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.kick();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      // Nothing without subscribers: no timer and no watch. The next
      // subscriber finds the transcript again, which watches it again.
      this.stop();
      this.closeWatch();
      this.resolveDue = true;
    };
  }

  /** Find the transcript again at once, for a session or migration change. */
  refresh(): void {
    this.resolveDue = true;
    this.failures = 0;
    if (this.listeners.size) this.kick();
  }

  /**
   * Bring the next pass forward, as a watch event does, for a status change of
   * the session: one that starts running is polled at once, not after its idle
   * interval. Nothing happens without subscribers.
   */
  wake(): void {
    this.hint();
  }

  /**
   * Find the transcript again on the next pass, brought forward as a hint is
   * (no sooner than 100 ms after the last pass started), for a change that may
   * have moved it: a session list change of its project, or a recorded switch
   * or migration. Unlike `refresh()` it keeps any backoff for later passes, so
   * a burst of such changes costs at most one pass per 100 ms. While the
   * transcript is missing a lookup lists the account's projects folder, so a
   * recheck then waits until `recheckMissingMs` after the last lookup.
   */
  recheck(): void {
    if (this.disposed || this.listeners.size === 0) return;
    if (this.target) {
      this.resolveDue = true;
      this.hint();
      return;
    }
    if (this.running) {
      this.recheckHeld = true;
      return;
    }
    // A pass without a target always looks the transcript up again.
    const now = this.timers.now();
    const wait = Math.max(
      0,
      this.passStartedAt + FOLLOWER_LIMITS.hintMs - now,
      this.resolvedAt + FOLLOWER_LIMITS.recheckMissingMs - now,
    );
    if (wait === 0) this.kick();
    else if (this.timerAt > now + wait) this.arm(wait);
  }

  /**
   * A switch, migration or resume of the session was recorded: find the
   * transcript again soon (100 ms after the last pass, missing or not, since
   * such a record is rare and may have just moved the file), and tell
   * subscribers to pull, since the page's markers changed although the file
   * may not have.
   */
  mark(): void {
    if (this.disposed || this.listeners.size === 0) return;
    this.resolveDue = true;
    this.hint();
    this.emit({ type: 'marked' });
  }

  /** Resolves when no pass is running. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /**
   * The tail at the end of the followed lines, when the ring holds the lines
   * a page's own tail read would look at. Otherwise null.
   */
  tail(): TranscriptTail | null {
    const end = this.followed;
    if (end === null) return null;
    if (this.tailCache?.end === end) return this.tailCache.tail;
    const lines = this.ringLines;
    const known = this.ringStart === 0 || lines.length >= PAGE_LIMITS.tailLines;
    const tail = known
      ? computeTail(lines.slice(-PAGE_LIMITS.tailLines).map((line) => line.entries))
      : null;
    this.tailCache = { end, tail };
    return tail;
  }

  /**
   * An `after` page built from the ring alone, or null when the ring cannot
   * answer it exactly (no ring, a cursor before the ring, another
   * conversation's cursor, a stale cursor). The caller then reads the file.
   */
  async page(query: { after: string; limit?: number }): Promise<TranscriptPage | null> {
    const target = this.target;
    const end = this.followed;
    if (!target || end === null) return null;
    const files = memoryFiles(target.path, this.ringStart, this.ringBytes, target.identity);
    const tail = this.tail();
    try {
      return await buildTranscriptPage(target.projector, {
        path: target.path,
        ref: target.ref,
        after: query.after,
        limit: query.limit,
        identity: target.identity,
        files,
        knownTail: (at) => (at === end ? tail : null),
      });
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.stop();
    this.closeWatch();
  }

  private stop(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.timerAt = Number.POSITIVE_INFINITY;
  }

  private arm(delay: number): void {
    this.stop();
    this.timerAt = this.timers.now() + delay;
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.timerAt = Number.POSITIVE_INFINITY;
      this.kick();
    }, delay);
  }

  private kick(): void {
    if (this.disposed || this.listeners.size === 0) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.stop();
    this.running = this.loop();
  }

  /**
   * A watch event: bring the next pass forward, but no closer than `hintMs`
   * after the last pass started, so a burst of writes costs one pass.
   */
  private hint(): void {
    if (this.disposed || this.listeners.size === 0) return;
    if (this.running) {
      this.hinted = true;
      return;
    }
    const now = this.timers.now();
    const wait = Math.max(0, this.passStartedAt + FOLLOWER_LIMITS.hintMs - now);
    if (wait === 0) this.kick();
    else if (this.timerAt > now + wait) this.arm(wait);
  }

  private async loop(): Promise<void> {
    try {
      do {
        this.again = false;
        this.passStartedAt = this.timers.now();
        try {
          // A pass that follows its transcript ends any backoff.
          if (await this.pass()) this.failures = 0;
        } catch (error) {
          // A failed read is asked again later. Only the error's name is
          // logged: a system message can quote a path.
          this.failures += 1;
          console.warn(`transcript follower pass failed (${errorName(error)})`);
        }
      } while (this.again && this.listeners.size > 0 && !this.disposed);
    } finally {
      this.running = null;
      this.schedule();
      if (this.hinted) {
        this.hinted = false;
        this.hint();
      }
      if (this.recheckHeld) {
        this.recheckHeld = false;
        this.recheck();
      }
    }
  }

  private schedule(): void {
    this.stop();
    if (this.disposed || this.listeners.size === 0) return;
    const status = this.deps.status();
    const base =
      status === 'running' || status === 'starting'
        ? FOLLOWER_LIMITS.activeMs
        : FOLLOWER_LIMITS.idleMs;
    // A missing or failing transcript is asked again with a growing delay.
    const delay =
      this.failures > 0
        ? Math.min(FOLLOWER_LIMITS.backoffMs, base * 2 ** Math.min(this.failures, 16))
        : base;
    this.arm(delay);
  }

  private emit(event: FollowerEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.warn(`transcript follower listener failed (${errorName(error)})`);
      }
    }
  }

  private files(target: FollowerTarget) {
    return { identity: target.identity, files: this.deps.files };
  }

  /** One pass. True when it followed its transcript, false when it found none. */
  private async pass(): Promise<boolean> {
    const due = this.timers.now() - this.resolvedAt >= FOLLOWER_LIMITS.resolveMs;
    if (!this.target || this.resolveDue || due) {
      if (!(await this.resolve())) return false;
    }
    let info = await this.stat();
    if (!info) {
      // Gone, swapped or turned into a link: find it again, once per pass.
      if (!(await this.resolve())) return false;
      info = await this.stat();
      if (!info) {
        this.failures += 1;
        return false;
      }
    }
    if (this.followed === null) {
      // An unfinished line that could not be placed is looked for once per size.
      if (this.stuck !== info.size) await this.restart();
      return true;
    }
    if (info.size < this.followed) {
      this.emit({ type: 'reset', reason: 'truncated' });
      await this.restart();
      return true;
    }
    if (this.seen && this.seen.size === info.size && this.seen.mtimeMs === info.mtimeMs)
      return true;
    if (this.stuck !== info.size) await this.advance(info);
    return true;
  }

  /** The followed file's `stat`, or null when it is not the checked file any more. */
  private async stat(): Promise<{ size: number; mtimeMs: number } | null> {
    const target = this.target;
    if (!target) return null;
    try {
      const info = await lstat(target.path);
      if (!info.isFile() || !sameFile(info, target.identity)) return null;
      return { size: info.size, mtimeMs: info.mtimeMs };
    } catch {
      return null;
    }
  }

  /** Find the transcript through the guard. False when it cannot be found. */
  private async resolve(): Promise<boolean> {
    this.resolveDue = false;
    this.resolvedAt = this.timers.now();
    const next = await this.deps.resolve().catch(() => null);
    if (this.disposed) return false;
    const previous = this.target;
    if (!next) {
      if (previous) {
        this.target = null;
        this.clear();
        this.closeWatch();
        this.emit({ type: 'reset', reason: 'missing' });
      } else if (!this.known) this.waited = true;
      this.failures += 1;
      return false;
    }
    this.failures = 0;
    this.watchDir(dirname(next.path));
    if (previous && previous.ref === next.ref) {
      // The same file, perhaps through another account's link, or a longer
      // copy that extends it byte for byte (the shared store's merge), checked
      // the way a page cursor is: the 256 bytes before the followed end.
      if (sameFile(previous.identity, next.identity) || (await this.extends(next))) {
        this.target = next;
        return true;
      }
    }
    const wasKnown = this.known;
    this.target = next;
    this.clear();
    await this.restart();
    if (this.followed === null) return true;
    if (previous || wasKnown) this.emit({ type: 'reset', reason: 'replaced' });
    else if (this.waited) this.emit({ type: 'changed', end: this.followed });
    this.waited = false;
    return true;
  }

  /** The follower started before its transcript existed, so it announces its arrival. */
  private waited = false;

  /** Whether `next` holds the followed bytes' end unchanged, so following can go on. */
  private async extends(next: FollowerTarget): Promise<boolean> {
    const end = this.followed;
    if (end === null) return false;
    try {
      const from = Math.max(0, end - HASH_BYTES);
      const { size, bytes } = await readRaw(next.path, from, end, this.files(next));
      if (size < end || bytes.length !== end - from || cursorHash(bytes) !== this.followedHash)
        return false;
      this.seen = null;
      return true;
    } catch {
      return false;
    }
  }

  private clear(): void {
    this.followed = null;
    this.followedHash = '';
    this.ringStart = 0;
    this.ringBytes = EMPTY;
    this.ringLines = [];
    this.tailCache = null;
    this.seen = null;
    this.stuck = null;
  }

  private watchDir(dir: string): void {
    if (this.platform === 'win32' || this.watcher?.dir === dir) return;
    this.closeWatch();
    const factory = this.deps.watch ?? nodeWatch;
    this.watcher = { dir, handle: factory(dir, () => this.hint()) };
  }

  private closeWatch(): void {
    this.watcher?.handle?.close();
    this.watcher = null;
  }

  /** Start following from the end of the file, with a ring of its newest lines. */
  private async restart(): Promise<void> {
    const target = this.target;
    if (!target) return;
    this.clear();
    const info = await this.stat();
    await this.fillFromEnd(target, null);
    if (this.followed !== null && info) this.seen = info;
    if (this.followed !== null) this.known = true;
  }

  /**
   * Take the newest complete lines into the ring and follow from their end.
   * `keep` is the state to keep when an unfinished last line cannot be
   * placed: null on a restart, which then waits until the size changes.
   */
  private async fillFromEnd(target: FollowerTarget, keep: number | null): Promise<void> {
    const options = this.files(target);
    const { size } = await readSpans(target.path, [], options);
    if (size === 0) {
      this.adopt(0, cursorHash(EMPTY), 0, EMPTY, []);
      return;
    }
    const ringFrom = Math.max(0, size - FOLLOWER_LIMITS.ringBytes);
    const from = Math.max(0, ringFrom - HASH_BYTES);
    const { bytes } = await readRaw(target.path, from, size, options);
    const last = bytes.lastIndexOf(0x0a);
    if (last < 0) {
      // No newline in the window: one bounded scan for the unfinished line's start.
      const found = await findLineStarts(target.path, {
        before: size,
        count: 1,
        maxRawBytes: LINE_LIMITS.maxLineBytes,
        ...options,
      });
      const start = found.starts[0];
      if (start === undefined || (keep !== null && start < keep)) {
        this.stuck = size;
        return;
      }
      const hash = await readSpans(
        target.path,
        [{ position: Math.max(0, start - HASH_BYTES), length: Math.min(HASH_BYTES, start) }],
        options,
      );
      this.adopt(start, cursorHash(hash.buffers[0]!), start, EMPTY, []);
      return;
    }
    const end = from + last + 1;
    // The ring starts at the first line start inside its window. With none
    // there (one line longer than the window ends the file), it is empty.
    const newline = ringFrom === 0 ? -1 : bytes.indexOf(0x0a, ringFrom - 1 - from);
    const start = ringFrom === 0 ? 0 : newline < 0 ? end : from + newline + 1;
    const ring = Buffer.from(bytes.subarray(start - from, end - from));
    const lines = await this.parse(target, start, ring);
    const hashFrom = Math.max(0, end - HASH_BYTES);
    const before =
      hashFrom >= from
        ? bytes.subarray(hashFrom - from, end - from)
        : (await readSpans(target.path, [{ position: hashFrom, length: end - hashFrom }], options))
            .buffers[0]!;
    this.adopt(end, cursorHash(before), start, ring, lines);
  }

  private adopt(
    end: number,
    hash: string,
    ringStart: number,
    ring: Buffer,
    lines: RingLine[],
  ): void {
    this.followed = end;
    this.followedHash = hash;
    this.ringStart = ringStart;
    this.ringBytes = ring;
    this.ringLines = lines;
    this.tailCache = null;
    this.stuck = null;
    this.trim();
  }

  /** Read what was appended since the last pass. */
  private async advance(info: { size: number; mtimeMs: number }): Promise<void> {
    const target = this.target!;
    const options = this.files(target);
    const end = this.followed!;
    const from = Math.max(0, end - HASH_BYTES);
    const large = info.size - end > FOLLOWER_LIMITS.ringBytes;
    const { size, bytes } = await readRaw(target.path, from, large ? end : info.size, options);
    if (size < end) {
      this.emit({ type: 'reset', reason: 'truncated' });
      await this.restart();
      return;
    }
    const before = bytes.subarray(0, end - from);
    if (before.length !== end - from || cursorHash(before) !== this.followedHash) {
      this.emit({ type: 'reset', reason: 'replaced' });
      await this.restart();
      return;
    }
    if (large) {
      // Too much to hold: the ring starts again at the newest lines.
      await this.fillFromEnd(target, end);
      this.seen = info;
      if (this.followed !== null && this.followed > end)
        this.emit({ type: 'changed', end: this.followed });
      return;
    }
    this.seen = info;
    const fresh = bytes.subarray(end - from);
    const last = fresh.lastIndexOf(0x0a);
    if (last < 0) return;
    const complete = Buffer.from(fresh.subarray(0, last + 1));
    const lines = await this.parse(target, end, complete);
    const next = end + complete.length;
    this.followed = next;
    this.followedHash = cursorHash(
      bytes.subarray(Math.max(0, next - HASH_BYTES) - from, next - from),
    );
    this.ringBytes = this.ringLines.length ? Buffer.concat([this.ringBytes, complete]) : complete;
    if (!this.ringLines.length) this.ringStart = end;
    this.ringLines.push(...lines);
    this.tailCache = null;
    this.trim();
    this.emit({ type: 'changed', end: next });
  }

  /** Lines of `bytes`, which start at byte `start`, read as a page reads them. */
  private async parse(target: FollowerTarget, start: number, bytes: Buffer): Promise<RingLine[]> {
    const lines: RingLine[] = [];
    if (!bytes.length) return lines;
    const files = memoryFiles(target.path, start, bytes, target.identity);
    const { projector } = target;
    let from = start;
    for (;;) {
      const result = await readLines(target.path, {
        from,
        maxRawBytes: bytes.length + 1,
        skipType: (type) => projector.skipType(type),
        identity: target.identity,
        files,
      });
      for (const line of result.lines)
        lines.push({
          offset: line.offset,
          end: line.end,
          entries: projector.project(line, RING_CURSOR).entries,
        });
      if (result.done || result.next <= from) break;
      from = result.next;
    }
    return lines;
  }

  /** Drop the oldest lines until the ring holds at most 200 lines and 256 KiB. */
  private trim(): void {
    let drop = 0;
    let start = this.ringStart;
    const end = this.ringStart + this.ringBytes.length;
    while (
      drop < this.ringLines.length &&
      (this.ringLines.length - drop > FOLLOWER_LIMITS.ringLines ||
        end - start > FOLLOWER_LIMITS.ringBytes)
    ) {
      start = this.ringLines[drop]!.end;
      drop += 1;
    }
    if (!drop) return;
    this.ringLines = this.ringLines.slice(drop);
    if (!this.ringLines.length) start = end;
    this.ringBytes = Buffer.from(this.ringBytes.subarray(start - this.ringStart));
    this.ringStart = start;
    this.tailCache = null;
  }
}

export interface FollowersDeps {
  /** The checked transcript of a session, or null. Never throws. */
  resolve(sessionId: string): Promise<FollowerTarget | null>;
  status(sessionId: string): SessionStatus | null;
  watch?: FollowerWatchFactory;
  timers?: FollowerTimers;
  platform?: NodeJS.Platform;
  files?: LineFiles;
}

/** One reference-counted follower per session, at most 64. */
export class TranscriptFollowers {
  private readonly entries = new Map<string, { follower: TranscriptFollower; count: number }>();

  constructor(private readonly deps: FollowersDeps) {}

  get size(): number {
    return this.entries.size;
  }

  /**
   * Follow a session. Returns the release, or null when 64 sessions are
   * already followed. The last release disposes the follower.
   */
  acquire(sessionId: string, listener: (event: FollowerEvent) => void): (() => void) | null {
    let entry = this.entries.get(sessionId);
    if (!entry) {
      if (this.entries.size >= FOLLOWER_LIMITS.followers) return null;
      const { deps } = this;
      entry = {
        follower: new TranscriptFollower({
          resolve: () => deps.resolve(sessionId).catch(() => null),
          status: () => deps.status(sessionId),
          watch: deps.watch,
          timers: deps.timers,
          platform: deps.platform,
          files: deps.files,
        }),
        count: 0,
      };
      this.entries.set(sessionId, entry);
    }
    const held = entry;
    held.count += 1;
    const unsubscribe = held.follower.subscribe(listener);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      unsubscribe();
      held.count -= 1;
      if (held.count === 0 && this.entries.get(sessionId) === held) {
        this.entries.delete(sessionId);
        held.follower.dispose();
      }
    };
  }

  get(sessionId: string): TranscriptFollower | undefined {
    return this.entries.get(sessionId)?.follower;
  }

  /** Find a session's transcript again, after a session or migration change. */
  refresh(sessionId: string): void {
    this.entries.get(sessionId)?.follower.refresh();
  }

  /** Bring a followed session's next pass forward, after a status change. */
  wake(sessionId: string): void {
    this.entries.get(sessionId)?.follower.wake();
  }

  /** Find a followed session's transcript again soon (`TranscriptFollower.recheck`). */
  recheck(sessionId: string): void {
    this.entries.get(sessionId)?.follower.recheck();
  }

  /** A followed session's markers changed (`TranscriptFollower.mark`). */
  mark(sessionId: string): void {
    this.entries.get(sessionId)?.follower.mark();
  }

  /** The followed session ids, at most 64. */
  followed(): string[] {
    return [...this.entries.keys()];
  }

  dispose(): void {
    for (const { follower } of this.entries.values()) follower.dispose();
    this.entries.clear();
  }
}
