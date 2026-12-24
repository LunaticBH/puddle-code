/**
 * One history worker process (memory and history, roadmap D17): starting it,
 * validating what it posts and knowing how it ended. The host above decides
 * what it runs and when it ends.
 *
 * A worker is a child process, not a thread. `worker.terminate()` on a thread
 * inside native code (a long SQLite statement) or partway through garbage
 * collection can crash the whole daemon or never return. Killing a child
 * process is safe at any moment and cannot touch the daemon's heap.
 *
 * The child is hidden (`windowsHide`) and not detached: on Windows it sits in
 * libuv's kill-on-close job, so it cannot outlive puddled. It gets no input
 * and no output stream, only stderr (kept as a short tail for the end
 * classification, never logged) and the private IPC channel. The daemon's own
 * Node flags and `NODE_OPTIONS` do not reach it.
 */
import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { HISTORY_WORKER_CRASH_EXIT, HISTORY_WORKER_FLAG } from './port.js';
import {
  fromWorkerSchema,
  HISTORY_WORKER_PROTOCOL,
  toWorkerSchema,
  type FromWorker,
  type ToWorker,
} from './protocol.js';

/** A worker's memory limits, in the units `worker_threads` used for them. */
export interface HistoryWorkerLimits {
  maxOldGenerationSizeMb?: number;
  maxYoungGenerationSizeMb?: number;
  stackSizeMb?: number;
}

/**
 * Bounds on each worker's own heap, so a runaway parse ends that worker with
 * `out_of_memory` instead of growing without limit. The reader holds at most one
 * 8 MiB record and one 1 MiB string at a time, a reply is at most 4 MiB, and an
 * import keeps about 200 bytes for each of at most 100,000 conversations (about
 * 20 MiB) and the archive manifest's entries for as many chats (M4, measured
 * in its acceptance record). 256 MiB of old space leaves room for both, and is
 * a quarter of the smallest machine Puddle supports. A 32 MiB young generation keeps a parse
 * that allocates many short strings from collecting constantly. SQLite's page
 * cache is native memory and is not counted here.
 */
export const HISTORY_WORKER_RESOURCE_LIMITS: Readonly<HistoryWorkerLimits> = Object.freeze({
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
});

/** The Node flags that give a process the limits a thread had. */
export function limitArguments(limits: HistoryWorkerLimits): string[] {
  const out: string[] = [];
  if (limits.maxOldGenerationSizeMb !== undefined) {
    out.push(`--max-old-space-size=${limits.maxOldGenerationSizeMb}`);
  }
  if (limits.maxYoungGenerationSizeMb !== undefined) {
    // The young generation is three semi-spaces.
    out.push(
      `--max-semi-space-size=${Math.max(1, Math.ceil(limits.maxYoungGenerationSizeMb / 3))}`,
    );
  }
  if (limits.stackSizeMb !== undefined) {
    // V8 counts in KiB and needs headroom below the real stack. A main thread
    // has 8 MiB on Windows, Linux and macOS, so this is the depth a thread with
    // `stackSizeMb` reached (measured: the same recursion depth).
    out.push(`--stack-size=${Math.max(64, limits.stackSizeMb * 1024 - 192)}`);
  }
  return out;
}

export type WorkerEnd = 'closed' | 'crashed' | 'exited' | 'out_of_memory';

/** How Node reports a heap over its limit on stderr. */
const OUT_OF_MEMORY = 'JavaScript heap out of memory';

/** How a worker ended, from its exit, the end of its stderr and whether puddled asked it to. */
export function classifyEnd(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderrTail: string,
  expectingExit: boolean,
): WorkerEnd {
  if (stderrTail.includes(OUT_OF_MEMORY)) return 'out_of_memory';
  if (code === HISTORY_WORKER_CRASH_EXIT) return 'crashed';
  if (expectingExit) return 'closed';
  // A signal, an abort (134 where it is not a signal) or a Windows status code.
  if (signal !== null || code === 134 || (code !== null && (code < 0 || code > 255))) {
    return 'crashed';
  }
  return 'exited';
}

export interface WorkerEvents {
  message(message: FromWorker): void;
  /** The worker posted something that is not a valid message. */
  invalid(): void;
}

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/**
 * The environment a worker starts with: the daemon's, without `NODE_OPTIONS`,
 * and with Node's compile cache in `compileCache` when one is given
 * (`compile-cache.ts`).
 */
export function workerEnvironment(
  env: NodeJS.ProcessEnv,
  compileCache?: string,
): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy['NODE_OPTIONS'];
  if (compileCache !== undefined) copy['NODE_COMPILE_CACHE'] = compileCache;
  return copy;
}

const STDERR_TAIL_BYTES = 4 * 1024;
let lastWorkerId = 0;

export class WorkerProcess {
  private readonly child: ChildProcess;
  /** Given by this module, never an OS id: counts up and is never reused in a daemon's life. */
  readonly workerId: number;
  /** True once the host asked it to close or it said it would retire. */
  expectingExit = false;
  readonly ended: Promise<WorkerEnd>;
  private stderr = '';

  constructor(
    entry: string,
    limits: HistoryWorkerLimits,
    events: WorkerEvents,
    options: { spawn?: SpawnFn; compileCache?: string } = {},
  ) {
    this.workerId = ++lastWorkerId;
    let resolve!: (end: WorkerEnd) => void;
    let settled = false;
    this.ended = new Promise((r) => (resolve = r));
    const settle = (end: WorkerEnd) => {
      if (settled) return;
      settled = true;
      resolve(end);
    };
    this.child = (options.spawn ?? spawnChild)(
      process.execPath,
      [...limitArguments(limits), entry, HISTORY_WORKER_FLAG, String(this.workerId)],
      {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
        detached: false,
        env: workerEnvironment(process.env, options.compileCache),
      },
    );
    this.child.on('message', (raw: unknown) => {
      const parsed = fromWorkerSchema.safeParse(raw);
      if (parsed.success) events.message(parsed.data);
      else events.invalid();
    });
    // Only a failed start ends the worker here. A send to a worker whose channel
    // has just closed also reports here: its end still comes from `close`.
    this.child.on('error', () => {
      if (this.child.pid === undefined) settle('crashed');
    });
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL_BYTES);
    });
    // `close` comes after the exit, the end of stderr and the channel's end, so
    // every message the worker wrote has been delivered first. The OS has
    // closed its files by then too.
    this.child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      settle(classifyEnd(code, signal, this.stderr, this.expectingExit));
    });
  }

  /** The worker's OS process id, while it has one. */
  get pid(): number | undefined {
    return this.child.pid;
  }

  send(message: ToWorker): void {
    const checked = toWorkerSchema.parse(message);
    if (!this.child.connected) return;
    this.child.send(checked, (error) => {
      // A worker that has just ended: its `close` decides how it ended.
      void error;
    });
  }

  /** Asks the worker to finish and close its channel. */
  close(): void {
    this.expectingExit = true;
    this.send({ v: HISTORY_WORKER_PROTOCOL, type: 'close' });
  }

  /** The last resort, after a close that was not honoured within the drain deadline. */
  kill(): void {
    this.expectingExit = true;
    // `SIGKILL` on POSIX, TerminateProcess on Windows: works even inside native code.
    this.child.kill('SIGKILL');
  }
}
