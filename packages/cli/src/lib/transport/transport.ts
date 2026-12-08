import type { Duplex } from 'node:stream';
/**
 * A place commands run and files are read: this machine (local mode) or an
 * SSH host (remote mode). Bootstrap, discovery, and `logs` are written
 * against this interface so they behave identically in both modes.
 */
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  /** Piped to the command's stdin (how the embedded install.sh travels). */
  stdin?: string | Buffer;
  /** Kill the command after this long; the result carries code -1. */
  timeoutMs?: number;
  /** Stream stdout as it arrives (for `logs -f` and installer progress). */
  onStdout?: (chunk: string) => void;
  /** Default: retain all output. Stream: discard stdout, retain at most 64K stderr characters. */
  capture?: 'all' | 'stream';
  /**
   * What the command is for, as a phrase after "cannot yet" ("read the
   * installed daemon version"). Only used to name the operation when a
   * transport refuses the command; never sent to the host.
   */
  purpose?: string;
}

export interface Transport {
  readonly kind: 'local' | 'ssh';
  /** Human-readable target for messages: 'this machine' or user@host. */
  readonly label: string;
  /**
   * The host's operating system, when known (stage 4 plan, S4-9): a local
   * transport knows its own, and an SSH transport learns it from its probe
   * (S4-14). Absent means a POSIX host, as before. Windows host operations
   * (host/windows/ops.ts) are chosen from this, never from a command's failure.
   */
  readonly hostPlatform?: NodeJS.Platform;
  /** Run `sh -c <command>`; resolves with the exit code, never rejects on non-zero. */
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  /** File content, or null when it does not exist / cannot be read. */
  readFile(path: string): Promise<string | null>;
  /** Deliver a local file to the target (scp over the master when remote). */
  copyTo(localPath: string, destPath: string): Promise<void>;
  /** Dedicated credential channel; stdout is never collected as diagnostics. */
  openChannel?(command: string): Duplex;
  dispose(): void;
}
