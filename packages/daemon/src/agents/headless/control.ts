import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { AgentTurnContext } from '@puddle/shared';
import { listenPrivate } from '@puddle/shared/node';
import type { ProcessTreeRoot } from '@puddle/shared/node/platform';
import type { AgentControl, LifecycleLaunchResource } from '../adapter.js';
import { agentSpawnSpec, mergeAgentEnv } from '../agent-process.js';
import { stopOwnConsole, type OwnConsoleStop } from '../../pty/own-console.js';
import { record, type HeadlessContext, type HeadlessDriver, type JsonRecord } from './codec.js';
import { HeadlessWrites } from './writes.js';
import {
  HEADLESS_TERMINAL_SOURCE,
  WINDOWS_HEADLESS_TERMINAL_SOURCE,
  WINDOWS_HEADLESS_TOKEN,
} from './terminal-source.js';
import { HeadlessTurnObservation } from './native-turn.js';

const LIMIT = 256 * 1024;
const plain = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''); // eslint-disable-line no-control-regex -- Transcript output cannot carry terminal commands.

/**
 * Ends a Windows CLI's own console (pty/own-console.ts), `endRoot` asking the
 * driver to end the CLI by its handle. Never rejects.
 */
export type HeadlessConsoleStop = (
  root: ProcessTreeRoot,
  endRoot: () => void,
) => Promise<OwnConsoleStop>;

export interface HeadlessOptions {
  /** The driver's platform; this process's by default. */
  platform?: NodeJS.Platform;
  /** Windows: the console stop; the owner's ConPTY helper by default. */
  stopConsole?: HeadlessConsoleStop;
  /**
   * Windows, test seam: arms `close`'s bound on waiting for a cancelled
   * turn's `spawned` (SPAWNED_WAIT_MS), returning its cancel.
   */
  spawnedDeadline?: AdmissionDeadline;
}

/**
 * How long an owner stop waits for the driver's `spawned` of a turn it
 * cancels before that line has been read: about one pipe round trip, so
 * the bound is generous, and it keeps within RuntimeHost.close's 3 s bound.
 */
export const SPAWNED_WAIT_MS = 1000;

const timerDeadline: AdmissionDeadline = (ms, fire) => {
  const timer = setTimeout(fire, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/** The CLI a Windows driver started for one turn, as it reported it. */
interface WindowsCli {
  id: string;
  root: { pid: number; startedAtMs: number; createdBeforeMs: number } | null;
}

/** One outstanding native command; completion requires both a result and exit 0. */
export class HeadlessControl implements AgentControl {
  private socket: Socket | null = null;
  private writes: HeadlessWrites | null = null;
  private outputGap = false;
  private ref: string | undefined;
  private closed = false;
  private connected = false;
  private bindingUnavailable = false;
  private initialPrompt: string | undefined;
  private pending: {
    id: string;
    observe(event: JsonRecord): void;
    finish(error?: Error, interrupted?: boolean): void;
    fail(error: Error, interrupted: boolean): void;
  } | null = null;
  private readonly platform: NodeJS.Platform;
  private readonly stopConsole: HeadlessConsoleStop;
  /** Windows: the running turn's CLI, from the driver's `spawned`, until the turn's exit. */
  private cli: WindowsCli | null = null;
  /** Windows: the turn whose stop has been asked for, once per turn. */
  private stopWanted: string | null = null;
  /**
   * Windows: the one console stop of a turn; never repeated, whatever became
   * of its reply. No turn is admitted until it has `settled`.
   */
  private consoleStop: { id: string; done: Promise<void>; settled: boolean } | null = null;
  /** Windows: a cancelled turn's processes could not be confirmed ended; no turn follows. */
  private stopUnconfirmed = false;
  /** Windows: `close` waiting for the pending turn's `spawned`, its end or the connection's. */
  private spawnedWaiters: Array<() => void> = [];
  private readonly spawnedDeadline: AdmissionDeadline;

  constructor(
    private readonly context: HeadlessContext,
    private readonly driver: HeadlessDriver,
    options: HeadlessOptions = {},
  ) {
    this.ref = context.resumeRef;
    this.initialPrompt = context.opts.prompt;
    this.platform = options.platform ?? process.platform;
    this.stopConsole = options.stopConsole ?? ((root, endRoot) => stopOwnConsole(root, endRoot));
    this.spawnedDeadline = options.spawnedDeadline ?? timerDeadline;
  }

  get ready(): boolean {
    return (
      this.connected &&
      !this.pending &&
      !this.closed &&
      !this.bindingUnavailable &&
      !this.stopUnconfirmed &&
      // A turn that completed while its cancel's console stop ran.
      !(this.consoleStop && !this.consoleStop.settled)
    );
  }

  get nativeTurnEvents(): boolean {
    return !!this.context.reportNativeTurn;
  }

  /**
   * `initial` is what was read before the connection was handed over (the
   * Windows driver's token-bearing `ready`, and anything after it).
   */
  connect(socket: Socket, initial = ''): void {
    if (this.socket || this.closed) {
      socket.destroy();
      return;
    }
    this.socket = socket;
    this.writes = new HeadlessWrites(socket, this.context.bufferAllowance);
    let buffer = '';
    const receive = (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf('\n');
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (Buffer.byteLength(line) > 2 * LIMIT) {
          this.dispose();
          return;
        }
        try {
          const event = record(JSON.parse(line));
          if (event['type'] === 'ready' && !this.connected) {
            this.connected = true;
            this.context.reportStatus?.('waiting_input');
          } else if (event['type'] === 'interrupt')
            this.cancel('Turn interrupted from the terminal');
          else if (event['type'] === 'spawned' && this.platform === 'win32') this.spawned(event);
          else if (event['id'] === this.pending?.id) this.pending?.observe(event);
        } catch {
          this.cancel('Invalid structured agent output', false);
        }
      }
      if (Buffer.byteLength(buffer) > 2 * LIMIT) this.dispose();
    };
    socket.setEncoding('utf8');
    socket.on('data', receive);
    socket.once('close', () => this.dispose());
    socket.on('error', () => this.dispose());
    if (initial) receive(initial);
  }

  async ask(
    prompt: string,
    signal: AbortSignal,
    schema?: JsonRecord,
    context?: AgentTurnContext,
  ): Promise<string> {
    if (!this.ready) throw new Error('Agent is busy or not ready');
    signal.throwIfAborted();
    const id = randomUUID();
    const initial = this.initialPrompt;
    const command = this.driver.command(
      this.ref,
      initial ? `${initial}\n\n${prompt}` : prompt,
      schema,
    );
    // Windows: a CLI that is not on PATH fails here, before anything is sent.
    const run = headlessRun(this.driver, command, this.context.env, this.platform);
    const decode = this.driver.decoder();
    const utf8 = new StringDecoder('utf8');
    let lines = '',
      reply = '',
      complete = false,
      seenRef = false,
      failure: Error | undefined;
    let binding = Promise.resolve();
    let stderr = '';
    const observation = new HeadlessTurnObservation(
      id,
      context,
      this.context.reportNativeTurn,
      this.context.reportNativeTurnGap,
      this.context.bufferAllowance,
    );
    return new Promise<string>((resolve, reject) => {
      const abort = () => this.cancel('Headless turn cancelled');
      const stop = () => {
        this.send({ type: 'cancel', id });
        this.requestStop(id);
      };
      const finish = (error?: Error, interrupted = false) => {
        if (this.pending?.id !== id) return;
        observation.finish(reply, error, interrupted);
        observation.close();
        this.pending = null;
        if (this.cli?.id === id) this.cli = null;
        this.wakeSpawnedWaiters();
        signal.removeEventListener('abort', abort);
        // Waiting for input only once a console stop still running has settled (beginStop).
        if (!this.consoleStop || this.consoleStop.settled)
          this.context.reportStatus?.('waiting_input');
        if (error) {
          this.display(`\nError: ${error.message}\n`);
          reject(error);
        } else resolve(reply);
      };
      const line = (raw: string) => {
        if (!raw.trim()) return;
        const value = decode(record(JSON.parse(raw)));
        if (value.error) throw new Error(value.error);
        if (value.ref) {
          if (value.ref.length > 200)
            throw new Error('Native conversation identity exceeds 200 characters');
          if (this.ref && this.ref !== value.ref)
            throw new Error('Agent changed its native conversation unexpectedly');
          const first = !seenRef;
          seenRef = true;
          observation.identify(value.ref);
          if (!this.ref) {
            this.ref = value.ref;
            const ref = value.ref;
            binding = Promise.resolve().then(() => this.context.bindConversation?.(ref));
          }
          if (first) {
            binding = binding.then(() => observation.start());
            void binding.catch((error: unknown) => {
              this.bindingUnavailable = true;
              this.context.reportLifecycleUnavailable?.();
              failure = new Error(String(error));
              this.cancel(failure.message, false);
            });
          }
        }
        if (value.reply !== undefined) reply = value.reply;
        if (Buffer.byteLength(reply) > LIMIT) throw new Error('Agent reply exceeds 256 KiB');
        if (value.text) this.display(value.text);
        if (value.complete !== undefined) complete = value.complete;
      };
      this.pending = {
        id,
        finish,
        fail: (error, interrupted) => {
          failure ??= error;
          if (interrupted) observation.finish('', error, true);
          stop();
        },
        observe: (event) => {
          try {
            if (event['type'] === 'stdout' && typeof event['data'] === 'string') {
              lines += utf8.write(Buffer.from(event['data'], 'base64'));
              if (Buffer.byteLength(lines) > 4 * LIMIT)
                throw new Error('Agent event exceeds 1 MiB');
              for (;;) {
                const end = lines.indexOf('\n');
                if (end < 0) break;
                const raw = lines.slice(0, end);
                lines = lines.slice(end + 1);
                line(raw);
              }
            } else if (event['type'] === 'stderr' && typeof event['data'] === 'string') {
              stderr = (stderr + Buffer.from(event['data'], 'base64').toString('utf8')).slice(
                -4096,
              );
            } else if (event['type'] === 'error') throw new Error(String(event['error']));
            else if (event['type'] === 'exit') {
              lines += utf8.end();
              if (!failure && lines.trim()) line(lines);
              if (!failure && (event['code'] !== 0 || !complete || !seenRef))
                failure = new Error(
                  `Agent exited without a successful result${stderr ? `: ${plain(stderr)}` : ''}`,
                );
              void binding.then(
                () => finish(failure),
                (error: unknown) => finish(new Error(String(error))),
              );
            }
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
            if (event['type'] === 'exit') finish(failure);
            else stop();
          }
        },
      };
      signal.addEventListener('abort', abort, { once: true });
      this.context.reportStatus?.('working');
      this.display(`\n> ${prompt}\n\n`);
      const sent = this.send({ type: 'run', id, ...run, stdin: command.stdin });
      if (sent) this.initialPrompt = undefined;
      else finish(new Error('Agent command send capacity exhausted; no turn was dispatched'));
    });
  }

  private cancel(message: string, interrupted = true): void {
    // Admission stays closed until the native child exits. An attached runtime
    // survives cancellation; a subsequent ask is always a new explicit turn.
    this.pending?.fail(new Error(message), interrupted);
  }

  /** Windows: the driver started the running turn's CLI. */
  private spawned(event: JsonRecord): void {
    const id = event['id'];
    if (typeof id !== 'string' || id !== this.pending?.id || this.cli?.id === id) return;
    const pid = event['pid'];
    const startedAtMs = event['startedAtMs'];
    const createdBeforeMs = event['createdBeforeMs'];
    this.cli = {
      id,
      root:
        Number.isSafeInteger(pid) &&
        (pid as number) > 0 &&
        typeof startedAtMs === 'number' &&
        typeof createdBeforeMs === 'number'
          ? { pid: pid as number, startedAtMs, createdBeforeMs }
          : null,
    };
    if (this.stopWanted === id) this.beginStop(this.cli);
    this.wakeSpawnedWaiters();
  }

  private wakeSpawnedWaiters(): void {
    const waiters = this.spawnedWaiters;
    this.spawnedWaiters = [];
    for (const wake of waiters) wake();
  }

  /**
   * Windows: until the pending turn's `spawned` has been read, the turn has
   * ended or the connection has closed, for at most SPAWNED_WAIT_MS.
   */
  private untilSpawned(): Promise<void> {
    return new Promise((resolve) => {
      let cancel = () => {};
      const wake = () => {
        cancel();
        this.spawnedWaiters = this.spawnedWaiters.filter((waiter) => waiter !== wake);
        resolve();
      };
      this.spawnedWaiters.push(wake);
      cancel = this.spawnedDeadline(SPAWNED_WAIT_MS, wake);
    });
  }

  /**
   * Windows has no process group to signal: the CLI's own console stands for
   * it (pty/own-console.ts). The driver holds the turn's exit back after a
   * cancel until `stopped`, so no turn is admitted while what the CLI left on
   * its console still runs. Asked once per turn; the stop waits for the
   * driver's `spawned` when that is still on its way.
   */
  private requestStop(id: string): void {
    if (this.platform !== 'win32' || this.stopWanted === id) return;
    this.stopWanted = id;
    if (this.cli?.id === id) this.beginStop(this.cli);
  }

  /**
   * The one console stop of `cli`'s turn, then `stopped`. A stop that could
   * not be carried out (`unavailable`: no ConPTY helper or process table)
   * never falls back on the process tree, which would end what left the
   * console: no further turn is admitted instead. A `stopped` that cannot be
   * sent is never sent again: the driver is closed, which ends its CLI.
   */
  private beginStop(cli: WindowsCli): void {
    if (this.consoleStop?.id === cli.id) return;
    const { id, root } = cli;
    const entry: { id: string; done: Promise<void>; settled: boolean } = {
      id,
      done: Promise.resolve(),
      settled: false,
    };
    this.consoleStop = entry;
    entry.done = (async () => {
      let stop: OwnConsoleStop = 'closed';
      if (root) {
        try {
          stop = await this.stopConsole({ ...root, exitedBeforeMs: Date.now() }, () => {
            this.send({ type: 'end-root', id });
          });
        } catch {
          stop = 'unavailable';
        }
      }
      if (stop === 'unavailable') {
        this.stopUnconfirmed = true;
        this.display(
          '\nThe cancelled turn could not be confirmed stopped; this session admits no further turn.\n',
        );
      }
      if (!this.closed && !this.send({ type: 'stopped', id })) this.dispose();
      entry.settled = true;
      // The turn ended while its stop ran (finish held the status back).
      if (!this.closed && !this.pending) this.context.reportStatus?.('waiting_input');
    })();
  }

  /**
   * Windows: cancels the running turn and ends its console first, while the
   * driver can still be asked to end its CLI; then as `dispose`. A turn whose
   * `spawned` is still on its way keeps the connection open for it (at most
   * SPAWNED_WAIT_MS), as its console stop needs the CLI it names.
   */
  async close(): Promise<void> {
    if (this.platform === 'win32' && !this.closed) {
      if (this.pending) this.cancel('Agent terminal closed');
      else if (this.cli) this.requestStop(this.cli.id);
      if (this.pending && this.stopWanted === this.pending.id && !this.cli && !this.closed)
        await this.untilSpawned();
    }
    await this.consoleStop?.done;
    this.dispose();
    await this.consoleStop?.done;
  }

  dispose(): void {
    if (this.platform === 'win32' && !this.closed && this.cli) {
      // The driver has gone (its CLI with it): what was on the CLI's console remains.
      this.requestStop(this.cli.id);
    }
    this.closed = true;
    this.pending?.finish(new Error('Agent terminal closed'), true);
    this.socket?.destroy();
    this.socket = null;
    this.wakeSpawnedWaiters();
  }
  private display(text: string): void {
    if (!this.send({ type: 'display', text: plain(text) }) && !this.outputGap) {
      this.outputGap = true;
      this.context.reportLifecycleUnavailable?.();
    }
  }
  private send(message: JsonRecord): boolean {
    return this.writes?.send(message) ?? false;
  }
}

/**
 * The `run` message's command. POSIX sends the driver's binary name, as
 * before. Windows resolves it on the driver's PATH (the owner's environment
 * under the captured one, the driver's own variables over both) as every
 * other agent CLI start does (agents/agent-process.ts): never in the working
 * directory, npm `.cmd` shims unwrapped to `node.exe <script>`. A CLI that
 * cannot be found throws, so nothing is sent.
 */
export function headlessRun(
  driver: Pick<HeadlessDriver, 'binary' | 'env'>,
  command: { args: string[]; env?: Record<string, string> },
  captured: Record<string, string> | undefined,
  platform: NodeJS.Platform = process.platform,
  base: NodeJS.ProcessEnv = process.env,
): { binary: string; args: string[]; env: Record<string, string>; verbatim?: true } {
  if (platform !== 'win32') {
    return { binary: driver.binary, args: command.args, env: { ...driver.env, ...command.env } };
  }
  const own = mergeAgentEnv([driver.env, command.env ?? {}], platform);
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) if (value !== undefined) inherited[key] = value;
  const env = mergeAgentEnv([inherited, captured ?? {}, own], platform);
  const spec = agentSpawnSpec(driver.binary, command.args, { env }, platform);
  // A shim's own variables (agentSpawnSpec copies the whole environment for them).
  const shim: Record<string, string> = {};
  for (const [key, value] of Object.entries(spec.options.env ?? {}))
    if (value !== undefined && env[key] !== value) shim[key] = value;
  return {
    binary: spec.file,
    args: spec.args,
    env: mergeAgentEnv([own, shim], platform),
    ...(spec.options.windowsVerbatimArguments ? { verbatim: true as const } : {}),
  };
}

export async function prepareHeadless(
  context: HeadlessContext,
  driver: HeadlessDriver,
  options: HeadlessOptions = {},
): Promise<LifecycleLaunchResource> {
  if ((options.platform ?? process.platform) === 'win32')
    return prepareWindowsHeadless(context, driver, options);
  const directory = await mkdtemp(join(tmpdir(), 'pudl-'));
  const path = join(directory, 's');
  const control = new HeadlessControl(context, driver, options);
  const server = createServer((socket) => control.connect(socket));
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    binary: process.execPath,
    args: ['-e', HEADLESS_TERMINAL_SOURCE, path],
    control,
    dispose: async () => {
      control.dispose();
      server.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/**
 * Windows: a named pipe in place of the socket in a private directory
 * (docs/windows.md, decision 3). Node gives a pipe a DACL that lets everyone
 * open it for reading (only its owner, SYSTEM and Administrators may write),
 * and its name is listed to every local user. A connection is therefore
 * attached only once its first line, the driver's `ready`, carries the
 * per-launch token, which reaches the driver in its environment, never its
 * argv; until then nothing is written to it.
 */
async function prepareWindowsHeadless(
  context: HeadlessContext,
  driver: HeadlessDriver,
  options: HeadlessOptions,
): Promise<LifecycleLaunchResource> {
  const path = `\\\\.\\pipe\\puddle-headless-${randomUUID()}`;
  const token = randomBytes(32).toString('hex');
  const control = new HeadlessControl(context, driver, { ...options, platform: 'win32' });
  const server = await listenPrivate(path, (socket) =>
    admitWithToken(socket, token, (initial) => control.connect(socket, initial)),
  );
  return {
    binary: process.execPath,
    args: ['-e', WINDOWS_HEADLESS_TERMINAL_SOURCE, path],
    env: { [WINDOWS_HEADLESS_TOKEN]: token },
    control,
    dispose: async () => {
      await control.close();
      server.close();
    },
  };
}

/** The socket surface admitWithToken uses. */
export type AdmittedSocket = Pick<Socket, 'destroy' | 'setEncoding' | 'on' | 'off' | 'once'>;

/** Test seam for admitWithToken: arms its deadline, returning its cancel. */
export type AdmissionDeadline = (ms: number, fire: () => void) => () => void;

const ADMISSION_MS = 10_000;

/**
 * Hands `socket` to `admit`, with everything read so far, once its first
 * line is a `ready` holding `token`; destroys it otherwise, or when no such
 * line arrives within 10 s or 4 KiB. Writes nothing to it meanwhile.
 */
export function admitWithToken(
  socket: AdmittedSocket,
  token: string,
  admit: (initial: string) => void,
  deadline: AdmissionDeadline = (ms, fire) => {
    const timer = setTimeout(fire, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
): void {
  let received = '';
  let settled = false;
  const refuse = () => {
    if (settled) return;
    settled = true;
    cancel();
    socket.off('data', onData);
    socket.destroy();
  };
  const cancel = deadline(ADMISSION_MS, refuse);
  socket.once('close', () => {
    settled = true;
    cancel();
  });
  socket.on('error', refuse);
  socket.setEncoding('utf8');
  function onData(chunk: Buffer | string): void {
    if (settled) return;
    received += String(chunk);
    const end = received.indexOf('\n');
    if (end < 0) {
      if (received.length > 4096) refuse();
      return;
    }
    let first: JsonRecord = {};
    try {
      first = record(JSON.parse(received.slice(0, end)));
    } catch {
      // Not JSON: refused below.
    }
    const offered = typeof first['token'] === 'string' ? Buffer.from(first['token']) : null;
    const expected = Buffer.from(token);
    if (
      first['type'] !== 'ready' ||
      offered === null ||
      offered.length !== expected.length ||
      !timingSafeEqual(offered, expected)
    ) {
      refuse();
      return;
    }
    settled = true;
    cancel();
    socket.off('data', onData);
    socket.off('error', refuse);
    admit(received);
  }
  socket.on('data', onData);
}
