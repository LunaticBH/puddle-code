import { createHash } from 'node:crypto';
import { Duplex, PassThrough } from 'node:stream';
import type { ExecOptions, ExecResult, Transport } from '../../src/lib/transport/transport.js';

/** One thing a call site asked of its host, in order. */
export type RecordedOperation =
  | { op: 'exec'; command: string; stdin?: string }
  | { op: 'readFile'; path: string }
  | { op: 'copyTo'; from: string; to: string }
  | { op: 'openChannel'; command: string }
  | { op: 'runAttached'; command: string };

/** How the scripted host answers one command. */
export interface ScriptedReply {
  code: number;
  stdout?: string;
  stderr?: string;
}

/**
 * A Transport that runs nothing: it records every command, stdin, file read,
 * copy and channel a call site asks for, and answers each command from a
 * script. The POSIX invariance test drives the real call sites through it to
 * pin every byte a POSIX host receives. Stdin is recorded as a name from
 * `names` when it matches one, else as the first 16 hex digits of its
 * SHA-256.
 */
export class RecordingTransport implements Transport {
  readonly label: string;
  readonly recorded: RecordedOperation[] = [];
  /** Exact stdin payloads worth naming in a recording (an installer, a helper). */
  readonly names = new Map<string, Buffer>();

  constructor(
    readonly kind: 'local' | 'ssh',
    /** The host's platform as later packages will expose it; recorded, never acted on here. */
    readonly hostPlatform: NodeJS.Platform,
    private readonly reply: (command: string) => ScriptedReply,
    label = 'alice@devbox',
  ) {
    this.label = label;
  }

  private stdinName(stdin: string | Buffer): string {
    const bytes = Buffer.isBuffer(stdin) ? stdin : Buffer.from(stdin);
    for (const [name, payload] of this.names) {
      if (payload.equals(bytes)) return name;
    }
    return createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  }

  /** Names `payload` (UTF-8 when a string) in recorded stdin. */
  name(label: string, payload: string | Buffer): void {
    this.names.set(label, Buffer.isBuffer(payload) ? payload : Buffer.from(payload));
  }

  exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    this.recorded.push({
      op: 'exec',
      command,
      ...(opts.stdin === undefined ? {} : { stdin: this.stdinName(opts.stdin) }),
    });
    const answer = this.reply(command);
    if (answer.stdout) opts.onStdout?.(answer.stdout);
    const result = {
      code: answer.code,
      stdout: opts.capture === 'stream' ? '' : (answer.stdout ?? ''),
      stderr: answer.stderr ?? '',
    };
    return new Promise((resolve) => setImmediate(() => resolve(result)));
  }

  async readFile(path: string): Promise<string | null> {
    this.recorded.push({ op: 'readFile', path });
    const answer = this.reply(`readFile ${path}`);
    return answer.code === 0 ? (answer.stdout ?? '') : null;
  }

  async copyTo(from: string, to: string): Promise<void> {
    this.recorded.push({ op: 'copyTo', from, to });
  }

  /** A channel that ends at once: the call site sees its host go away. */
  openChannel(command: string): Duplex {
    this.recorded.push({ op: 'openChannel', command });
    const readable = new PassThrough();
    const writable = new PassThrough();
    writable.resume();
    const stream = Duplex.from({ readable, writable });
    setImmediate(() => readable.end());
    return stream;
  }

  /** SshTransport's attached command, for the daemon lease. */
  runAttached(command: string): { result: Promise<ExecResult>; terminate(): void } {
    this.recorded.push({ op: 'runAttached', command });
    const answer = this.reply(command);
    return {
      // Late on purpose: the lease's readiness wait starts first.
      result: new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              code: answer.code,
              stdout: answer.stdout ?? '',
              stderr: answer.stderr ?? '',
            }),
          50,
        ),
      ),
      terminate() {},
    };
  }

  dispose(): void {}
}
