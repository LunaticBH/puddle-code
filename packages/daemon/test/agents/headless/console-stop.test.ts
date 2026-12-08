import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessTreeRoot } from '@puddle/shared/node/platform';
import {
  admitWithToken,
  headlessRun,
  HeadlessControl,
  prepareHeadless,
  SPAWNED_WAIT_MS,
  type AdmissionDeadline,
  type AdmittedSocket,
} from '../../../src/agents/headless/control.js';
import type { HeadlessContext, HeadlessDriver } from '../../../src/agents/headless/codec.js';
import {
  HEADLESS_TERMINAL_SOURCE,
  WINDOWS_HEADLESS_TERMINAL_SOURCE,
  WINDOWS_HEADLESS_TOKEN,
} from '../../../src/agents/headless/terminal-source.js';
import type { OwnConsoleStop } from '../../../src/pty/own-console.js';

/**
 * The Windows headless channel (agents/headless/control.ts) with stand-in
 * sockets and console stops, so it runs on every OS; the real pipe, driver
 * and ConPTY helper are in windows-headless.test.ts.
 */

class FakeSocket extends EventEmitter {
  destroyed = false;
  readonly sent: Record<string, unknown>[] = [];
  setEncoding = vi.fn();
  write = vi.fn((text: string, done?: () => void) => {
    for (const line of text.split('\n').filter(Boolean))
      this.sent.push(JSON.parse(line) as Record<string, unknown>);
    done?.();
    return true;
  });
  destroy = vi.fn(() => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  });
  types(): unknown[] {
    return this.sent.map((message) => message['type']);
  }
}

const context = (env?: Record<string, string>) =>
  ({ opts: {}, ...(env ? { env } : {}) }) as unknown as HeadlessContext;
const driver = (binary = process.execPath): HeadlessDriver => ({
  binary,
  env: { DRIVER: 'set' },
  command: () => ({ args: ['agent.js'], stdin: 'prompt' }),
  decoder: () => (event) =>
    event['type'] === 'done' ? { ref: 'ref-1', reply: 'answer', complete: true } : {},
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function windowsControl(
  stop?: (root: ProcessTreeRoot, endRoot: () => void) => Promise<OwnConsoleStop>,
  extra: { context?: HeadlessContext; spawnedDeadline?: AdmissionDeadline } = {},
) {
  const peer = new FakeSocket();
  const calls: Array<{ root: ProcessTreeRoot; endRoot: () => void }> = [];
  const result = deferred<OwnConsoleStop>();
  const control = new HeadlessControl(extra.context ?? context(), driver(), {
    platform: 'win32',
    ...(extra.spawnedDeadline ? { spawnedDeadline: extra.spawnedDeadline } : {}),
    stopConsole: (root, endRoot) => {
      calls.push({ root, endRoot });
      return stop ? stop(root, endRoot) : result.promise;
    },
  });
  control.connect(peer as unknown as Socket, `${JSON.stringify({ type: 'ready', token: 't' })}\n`);
  return { peer, control, calls, result };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const runId = (peer: FakeSocket) => peer.sent.find((m) => m['type'] === 'run')!['id'] as string;
const spawned = (peer: FakeSocket, id: string) =>
  peer.emit(
    'data',
    `${JSON.stringify({ type: 'spawned', id, pid: 4242, startedAtMs: 1000, createdBeforeMs: 1010 })}\n`,
  );
const exit = (peer: FakeSocket, id: string) =>
  peer.emit('data', `${JSON.stringify({ type: 'exit', id, code: 1, signal: null })}\n`);

describe('POSIX headless driver', () => {
  it('keeps its driver source byte for byte', () => {
    expect(createHash('sha256').update(HEADLESS_TERMINAL_SOURCE).digest('hex')).toBe(
      '58c6db079b6459dc9be20deeb8c0cf0470c6ef6cdf796b2cf0d2abdd278b393b',
    );
    expect(HEADLESS_TERMINAL_SOURCE).toHaveLength(3257);
  });

  it('sends the driver binary and variables as before', () => {
    expect(
      headlessRun(
        { binary: 'codex', env: { CODEX_HOME: '/account' } },
        { args: ['exec'], env: { EXTRA: '1' } },
        { PATH: '/captured' },
        'linux',
      ),
    ).toEqual({ binary: 'codex', args: ['exec'], env: { CODEX_HOME: '/account', EXTRA: '1' } });
  });

  it.skipIf(process.platform === 'win32')(
    'listens on a socket in a private directory and passes no variables',
    async () => {
      const resource = await prepareHeadless(context(), driver());
      try {
        expect(resource.binary).toBe(process.execPath);
        expect(resource.args).toEqual([
          '-e',
          HEADLESS_TERMINAL_SOURCE,
          expect.stringMatching(/pudl-[^/]+\/s$/),
        ]);
        expect(resource.env).toBeUndefined();
      } finally {
        await resource.dispose();
      }
    },
  );

  it('never asks for a console stop, nor waits for a driver identity', async () => {
    const peer = new FakeSocket();
    const stop = vi.fn();
    const control = new HeadlessControl(context(), driver(), {
      platform: 'linux',
      stopConsole: stop,
    });
    control.connect(peer as unknown as Socket);
    peer.emit('data', '{"type":"ready"}\n');
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    spawned(peer, id);
    abort.abort();
    expect(peer.types().filter((type) => type === 'cancel')).toHaveLength(1);
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
    expect(stop).not.toHaveBeenCalled();
    expect(peer.types()).not.toContain('stopped');
    control.dispose();
  });
});

describe('Windows headless driver source', () => {
  it('takes its token from its environment, never its argv, and keeps it from the CLI', () => {
    expect(WINDOWS_HEADLESS_TOKEN).toBe('PUDDLE_HEADLESS_TOKEN');
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).toContain(
      `const TOKEN = '${WINDOWS_HEADLESS_TOKEN}';`,
    );
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).toContain('unset(process.env, TOKEN);');
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).not.toContain('process.argv[2]');
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).toContain('windowsHide: true');
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).not.toContain('detached');
    expect(WINDOWS_HEADLESS_TERMINAL_SOURCE).not.toContain('process.kill(');
    // Parses as a script.
    expect(
      () => new Function('require', 'process', WINDOWS_HEADLESS_TERMINAL_SOURCE),
    ).not.toThrow();
  });
});

describe('Windows CLI resolution', () => {
  it('fails a CLI that is not on PATH before anything is sent', async () => {
    const peer = new FakeSocket();
    const control = new HeadlessControl(context({ PATH: '' }), driver('puddle-no-such-cli'), {
      platform: 'win32',
      stopConsole: vi.fn(),
    });
    control.connect(peer as unknown as Socket, '{"type":"ready","token":"t"}\n');
    await expect(control.ask('question', new AbortController().signal)).rejects.toThrow('ENOENT');
    expect(peer.write).not.toHaveBeenCalled();
    expect(control.ready).toBe(true);
    control.dispose();
  });

  it('sends an absolute CLI with only the driver variables', () => {
    const run = headlessRun(
      { binary: process.execPath, env: { CODEX_HOME: 'C:\\account' } },
      { args: ['exec'], env: { codex_home: 'C:\\other' } },
      undefined,
      'win32',
      {},
    );
    expect(run.binary).toBe(process.execPath);
    expect(run.args).toEqual(['exec']);
    // Windows keys are case-insensitive: one spelling survives, the later value.
    expect(run.env).toEqual({ CODEX_HOME: 'C:\\other' });
    expect(run.verbatim).toBeUndefined();
  });
});

describe('Windows token admission', () => {
  const token = 'a'.repeat(64);
  const ready = (value: string) => `${JSON.stringify({ type: 'ready', token: value })}\n`;

  function admitted(chunks: string[], deadline?: (fire: () => void) => void) {
    const socket = new FakeSocket();
    const admit = vi.fn();
    let fire = () => {};
    admitWithToken(socket as unknown as AdmittedSocket, token, admit, (_ms, armed) => {
      fire = armed;
      return () => (fire = () => {});
    });
    for (const chunk of chunks) socket.emit('data', chunk);
    deadline?.(fire);
    return { socket, admit };
  }

  it('admits a connection whose first line carries the token, with what followed it', () => {
    const { socket, admit } = admitted([ready(token) + '{"type":"interrupt"}\n']);
    expect(admit).toHaveBeenCalledWith(ready(token) + '{"type":"interrupt"}\n');
    expect(socket.destroy).not.toHaveBeenCalled();
    expect(socket.write).not.toHaveBeenCalled();
    expect(socket.listenerCount('data')).toBe(0);
  });

  it('admits a token arriving late, in pieces, and no deadline fires after it', () => {
    const line = ready(token);
    const { socket, admit } = admitted(
      [line.slice(0, 5), line.slice(5, 40), line.slice(40)],
      (fire) => fire(),
    );
    expect(admit).toHaveBeenCalledOnce();
    expect(socket.destroy).not.toHaveBeenCalled();
  });

  it.each([
    ['a wrong token', ready('b'.repeat(64))],
    ['a short token', ready('a')],
    ['no token', '{"type":"ready"}\n'],
    ['another message first', `${JSON.stringify({ type: 'stdout', token })}\n`],
    ['a line that is not JSON', 'ready\n'],
  ])('refuses %s and writes nothing', (_name, line) => {
    const { socket, admit } = admitted([line]);
    expect(admit).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect(socket.write).not.toHaveBeenCalled();
  });

  it('refuses a connection that sends 4 KiB without a line', () => {
    const { socket, admit } = admitted(['x'.repeat(4097)]);
    expect(admit).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it('refuses a connection whose token has not arrived by the deadline', () => {
    const { socket, admit } = admitted([ready(token).slice(0, 10)], (fire) => fire());
    socket.emit('data', ready(token).slice(10));
    expect(admit).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledOnce();
  });
});

describe("Windows cancellation through the owner's console stop", () => {
  let disposals: Array<() => void> = [];
  afterEach(() => {
    for (const dispose of disposals) dispose();
    disposals = [];
  });

  it('stops the console once the CLI is known, and holds the next turn until then', async () => {
    const { peer, control, calls, result } = windowsControl();
    disposals.push(() => control.dispose());
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    abort.abort();
    expect(peer.types()).toContain('cancel');
    // The CLI's identity is still on its way.
    expect(calls).toHaveLength(0);
    spawned(peer, id);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.root).toMatchObject({ pid: 4242, startedAtMs: 1000, createdBeforeMs: 1010 });
    expect(calls[0]!.root.exitedBeforeMs).toEqual(expect.any(Number));
    calls[0]!.endRoot();
    expect(peer.sent.at(-1)).toEqual({ type: 'end-root', id });
    expect(peer.types()).not.toContain('stopped');
    expect(control.ready).toBe(false);
    result.resolve('ended');
    await flush();
    expect(peer.sent.filter((m) => m['type'] === 'stopped')).toEqual([{ type: 'stopped', id }]);
    // Further cancellation asks for nothing more.
    peer.emit('data', '{"type":"interrupt"}\n');
    spawned(peer, id);
    expect(calls).toHaveLength(1);
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
    expect(control.ready).toBe(true);
  });

  it('stops at once when the CLI was already known', async () => {
    const { peer, control, calls } = windowsControl(async () => 'closed');
    disposals.push(() => control.dispose());
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    spawned(peer, id);
    expect(calls).toHaveLength(0);
    abort.abort();
    expect(calls).toHaveLength(1);
    await flush();
    expect(peer.types()).toContain('stopped');
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
    expect(control.ready).toBe(true);
  });

  it('admits no further turn when the stop could not be carried out, and never retries it', async () => {
    const { peer, control, calls, result } = windowsControl();
    disposals.push(() => control.dispose());
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    spawned(peer, id);
    abort.abort();
    result.resolve('unavailable');
    await flush();
    expect(peer.types().filter((type) => type === 'stopped')).toHaveLength(1);
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
    expect(control.ready).toBe(false);
    await expect(control.ask('next', new AbortController().signal)).rejects.toThrow('not ready');
    expect(calls).toHaveLength(1);
    expect(peer.types().filter((type) => type === 'run')).toHaveLength(1);
  });

  it('stops a structured-output failure the same way', async () => {
    const { peer, control, calls } = windowsControl(async () => 'ended');
    disposals.push(() => control.dispose());
    const reply = control.ask('question', new AbortController().signal);
    const id = runId(peer);
    spawned(peer, id);
    peer.emit(
      'data',
      `${JSON.stringify({ type: 'stdout', id, data: Buffer.from('not json\n').toString('base64') })}\n`,
    );
    expect(calls).toHaveLength(1);
    await flush();
    expect(peer.types()).toContain('stopped');
    exit(peer, id);
    await expect(reply).rejects.toThrow();
  });

  it('a turn without a CLI pid is stopped without a console stop', async () => {
    const { peer, control, calls } = windowsControl();
    disposals.push(() => control.dispose());
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    peer.emit('data', `${JSON.stringify({ type: 'spawned', id, pid: null })}\n`);
    abort.abort();
    await flush();
    expect(calls).toHaveLength(0);
    expect(peer.types()).toContain('stopped');
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
  });

  it('an owner stop ends a running turn console first, while the driver can still be asked', async () => {
    const { peer, control, calls, result } = windowsControl();
    const reply = control.ask('question', new AbortController().signal);
    const failed = expect(reply).rejects.toThrow('Agent terminal closed');
    const id = runId(peer);
    spawned(peer, id);
    const closing = control.close();
    expect(calls).toHaveLength(1);
    calls[0]!.endRoot();
    expect(peer.sent.at(-1)).toEqual({ type: 'end-root', id });
    expect(peer.destroyed).toBe(false);
    result.resolve('ended');
    await closing;
    expect(peer.destroyed).toBe(true);
    await failed;
    expect(calls).toHaveLength(1);
  });

  it('a driver that has gone leaves the console stop to the owner, once, and no reply is sent', async () => {
    const { peer, control, calls, result } = windowsControl();
    const reply = control.ask('question', new AbortController().signal);
    const failed = expect(reply).rejects.toThrow('Agent terminal closed');
    const id = runId(peer);
    spawned(peer, id);
    peer.destroy();
    expect(calls).toHaveLength(1);
    const closing = control.close();
    result.resolve('ended');
    await closing;
    await failed;
    expect(calls).toHaveLength(1);
    expect(peer.types()).not.toContain('stopped');
  });

  it('a finished turn leaves nothing for an owner stop', async () => {
    const { peer, control, calls } = windowsControl();
    const reply = control.ask('question', new AbortController().signal);
    const id = runId(peer);
    spawned(peer, id);
    peer.emit(
      'data',
      `${JSON.stringify({ type: 'stdout', id, data: Buffer.from('{"type":"done"}\n').toString('base64') })}\n`,
    );
    peer.emit('data', `${JSON.stringify({ type: 'exit', id, code: 0, signal: null })}\n`);
    expect(await reply).toBe('answer');
    await control.close();
    expect(calls).toHaveLength(0);
  });

  function armedDeadline() {
    const armed: Array<{ ms: number; fire: () => void; cancelled: boolean }> = [];
    const deadline: AdmissionDeadline = (ms, fire) => {
      const entry = { ms, fire, cancelled: false };
      armed.push(entry);
      return () => (entry.cancelled = true);
    };
    return { armed, deadline };
  }

  it("an owner stop before the driver's spawned keeps the connection for it, then stops the console", async () => {
    const { armed, deadline } = armedDeadline();
    const { peer, control, calls, result } = windowsControl(undefined, {
      spawnedDeadline: deadline,
    });
    const reply = control.ask('question', new AbortController().signal);
    const failed = expect(reply).rejects.toThrow('Agent terminal closed');
    const id = runId(peer);
    const closing = control.close();
    await flush();
    expect(peer.types()).toContain('cancel');
    expect(peer.destroyed).toBe(false);
    expect(armed).toHaveLength(1);
    expect(armed[0]!.ms).toBe(SPAWNED_WAIT_MS);
    spawned(peer, id);
    expect(armed[0]!.cancelled).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.root).toMatchObject({ pid: 4242 });
    calls[0]!.endRoot();
    expect(peer.sent.at(-1)).toEqual({ type: 'end-root', id });
    expect(peer.destroyed).toBe(false);
    result.resolve('ended');
    await closing;
    expect(peer.destroyed).toBe(true);
    await failed;
    expect(calls).toHaveLength(1);
  });

  it('an owner stop whose spawned never comes closes the connection at the bound, with no console stop', async () => {
    const { armed, deadline } = armedDeadline();
    const { peer, control, calls } = windowsControl(undefined, { spawnedDeadline: deadline });
    const reply = control.ask('question', new AbortController().signal);
    const failed = expect(reply).rejects.toThrow('Agent terminal closed');
    const closing = control.close();
    await flush();
    expect(peer.destroyed).toBe(false);
    armed[0]!.fire();
    await closing;
    expect(peer.destroyed).toBe(true);
    await failed;
    expect(calls).toHaveLength(0);
  });

  it('an owner stop waiting for spawned ends when the driver goes, with no wait for the bound', async () => {
    const { armed, deadline } = armedDeadline();
    const { peer, control, calls } = windowsControl(undefined, { spawnedDeadline: deadline });
    const reply = control.ask('question', new AbortController().signal);
    const failed = expect(reply).rejects.toThrow('Agent terminal closed');
    const closing = control.close();
    await flush();
    peer.destroy();
    await closing;
    expect(armed[0]!.cancelled).toBe(true);
    await failed;
    expect(calls).toHaveLength(0);
  });

  it('a turn that completed while its cancel stopped the console admits nothing until that stop settles', async () => {
    const statuses: string[] = [];
    const { peer, control, calls, result } = windowsControl(undefined, {
      context: {
        opts: {},
        reportStatus: (status: string) => statuses.push(status),
      } as unknown as HeadlessContext,
    });
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal);
    const id = runId(peer);
    spawned(peer, id);
    // The driver has already sent the exit; the cancel reaches the owner first.
    abort.abort();
    expect(calls).toHaveLength(1);
    exit(peer, id);
    await expect(reply).rejects.toThrow('cancelled');
    expect(statuses.splice(0)).toEqual(['waiting_input', 'working']);
    expect(control.ready).toBe(false);
    await expect(control.ask('next', new AbortController().signal)).rejects.toThrow('not ready');
    expect(peer.types().filter((type) => type === 'run')).toHaveLength(1);
    result.resolve('ended');
    await flush();
    expect(control.ready).toBe(true);
    expect(statuses).toEqual(['waiting_input']);
    control.dispose();
  });
});
