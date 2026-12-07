import type { ChildProcess } from 'node:child_process';

/** The most of a piped ssh child's stderr kept for a failure report. */
export const SSH_STDERR_RING_BYTES = 64 * 1024;

/**
 * Where an ssh or scp child's stderr goes when the caller would otherwise
 * inherit it: the tunnel's forwards, the OAuth callback forward and `copyTo`.
 *
 * A Windows client in askpass mode (the desktop, which has no console) pipes
 * it. libuv adds CREATE_NO_WINDOW to a hidden child only when none of its
 * stdio is inherited, so an inherited stderr would give each forward a
 * console of its own. Its prompts go to the askpass helper either way.
 * Every other client, POSIX included, keeps inheriting it as before.
 *
 * The cost is that ssh's interactive warnings, such as an unknown host key,
 * become error text instead of a prompt. `StrictHostKeyChecking` is not
 * changed.
 */
export function sshStderrMode(
  clientPlatform: NodeJS.Platform,
  askpass: boolean,
): 'pipe' | 'inherit' {
  return clientPlatform === 'win32' && askpass ? 'pipe' : 'inherit';
}

/** The last `capacity` bytes of a stream, decoded only when asked for. */
export class StderrRing {
  private chunks: Buffer[] = [];
  private size = 0;

  constructor(private readonly capacity = SSH_STDERR_RING_BYTES) {}

  push(chunk: Buffer | string): void {
    let buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (buf.length >= this.capacity) {
      buf = buf.subarray(buf.length - this.capacity);
      this.chunks = [];
      this.size = 0;
    }
    this.chunks.push(buf);
    this.size += buf.length;
    while (this.size > this.capacity) {
      const first = this.chunks[0]!;
      const excess = this.size - this.capacity;
      if (first.length <= excess) {
        this.chunks.shift();
        this.size -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }

  /** Everything kept, as text. */
  text(): string {
    return Buffer.concat(this.chunks, this.size).toString('utf8');
  }
}

/**
 * Drains a piped stderr into a bounded ring, so a chatty ssh never blocks on
 * a full pipe, and returns a reader of what it last said (empty when the
 * stderr was inherited). Nothing is logged here: callers report it on
 * failure only.
 */
export function collectSshStderr(child: ChildProcess): () => string {
  if (child.stderr === null) return () => '';
  const ring = new StderrRing();
  child.stderr.on('data', (chunk: Buffer | string) => ring.push(chunk));
  child.stderr.on('error', () => {});
  return () => ring.text();
}

/** The longest a failure report waits for a piped stderr to drain. */
export const SSH_STDERR_SETTLE_MS = 250;

/**
 * Resolves once a piped stderr has ended, so a failure report read after it
 * includes ssh's last line even when the child wrote it just before it
 * exited: its 'exit' (and a direct child's `clientStopped`) can come before
 * the pipe's last 'data'. Bounded by `timeoutMs`, because a stderr shared
 * with a surviving grandchild may never end. At once for an inherited stderr.
 */
export function sshStderrSettled(
  child: ChildProcess,
  timeoutMs = SSH_STDERR_SETTLE_MS,
): Promise<void> {
  const stderr = child.stderr;
  if (stderr === null || stderr.readableEnded || stderr.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stderr.off('end', done);
      stderr.off('close', done);
      stderr.off('error', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    stderr.once('end', done);
    stderr.once('close', done);
    stderr.once('error', done);
  });
}

/** The last non-empty lines of `text` (at most three), joined on one line. */
export function sshSaidLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' / ');
}

/** ` (ssh said: ...)` for a non-empty report, else nothing. */
export function sshSaidSuffix(text: string): string {
  const said = sshSaidLines(text);
  return said === '' ? '' : ` (ssh said: ${said})`;
}
