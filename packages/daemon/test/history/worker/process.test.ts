/**
 * How a history worker process is started and how its end is read (memory
 * and history, roadmap D17), with an injected spawn: no real process starts.
 */
import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  HISTORY_WORKER_CRASH_EXIT,
  HISTORY_WORKER_FLAG,
} from '../../../src/history/worker/port.js';
import {
  classifyEnd,
  HISTORY_WORKER_RESOURCE_LIMITS,
  limitArguments,
  WorkerProcess,
  type SpawnFn,
} from '../../../src/history/worker/process.js';
import { HISTORY_WORKER_PROTOCOL } from '../../../src/history/worker/protocol.js';

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  connected: boolean;
  stderr: PassThrough;
  sent: unknown[];
  killed: string[];
  send(message: unknown, callback?: (error: Error | null) => void): boolean;
  kill(signal: string): boolean;
}

function fakeSpawn(started = true): {
  spawn: SpawnFn;
  calls: Array<{ command: string; args: string[]; options: SpawnOptions }>;
  child: () => FakeChild;
} {
  const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
  let last: FakeChild | undefined;
  const spawn: SpawnFn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter() as FakeChild;
    child.pid = started ? 4321 : undefined;
    child.connected = started;
    child.stderr = new PassThrough();
    child.sent = [];
    child.killed = [];
    child.send = (message, callback) => {
      child.sent.push(message);
      callback?.(null);
      return true;
    };
    child.kill = (signal) => {
      child.killed.push(signal);
      return true;
    };
    last = child;
    return child as unknown as ChildProcess;
  };
  return { spawn, calls, child: () => last! };
}

const events = { message: () => {}, invalid: () => {} };

describe('a history worker process', () => {
  it('starts hidden, attached, with the limit flags, the worker flag and no NODE_OPTIONS', () => {
    const previous = process.env['NODE_OPTIONS'];
    process.env['NODE_OPTIONS'] = '--require=not-for-the-worker';
    try {
      const fake = fakeSpawn();
      const worker = new WorkerProcess(
        '/bundle/history-worker.mjs',
        HISTORY_WORKER_RESOURCE_LIMITS,
        events,
        {
          spawn: fake.spawn,
        },
      );
      const [call] = fake.calls;
      expect(call!.command).toBe(process.execPath);
      expect(call!.args).toEqual([
        '--max-old-space-size=256',
        '--max-semi-space-size=11',
        '--stack-size=3904',
        '/bundle/history-worker.mjs',
        HISTORY_WORKER_FLAG,
        String(worker.workerId),
      ]);
      expect(call!.options).toMatchObject({
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
        detached: false,
      });
      expect(call!.options.env?.['NODE_OPTIONS']).toBeUndefined();
      expect(call!.options.env?.['PATH'] ?? call!.options.env?.['Path']).toBeDefined();
      expect(Number.isSafeInteger(worker.workerId) && worker.workerId > 0).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['NODE_OPTIONS'];
      else process.env['NODE_OPTIONS'] = previous;
    }
  });

  it('points Node compile cache at the folder it is given, and nowhere without one', () => {
    const previous = process.env['NODE_COMPILE_CACHE'];
    delete process.env['NODE_COMPILE_CACHE'];
    try {
      const fake = fakeSpawn();
      new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
      new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn, compileCache: '/home/cc/a1' });
      expect(fake.calls[0]!.options.env?.['NODE_COMPILE_CACHE']).toBeUndefined();
      expect(fake.calls[1]!.options.env?.['NODE_COMPILE_CACHE']).toBe('/home/cc/a1');
      // Only the environment differs: the flags and the entry stay as they were.
      expect(fake.calls[1]!.args.slice(0, -1)).toEqual(fake.calls[0]!.args.slice(0, -1));
    } finally {
      if (previous !== undefined) process.env['NODE_COMPILE_CACHE'] = previous;
    }
  });

  it('gives each worker a new id', () => {
    const fake = fakeSpawn();
    const a = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    const b = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    expect(b.workerId).toBeGreaterThan(a.workerId);
  });

  it('maps each limit to its flag, and leaves out what is not set', () => {
    expect(limitArguments({ maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4 })).toEqual([
      '--max-old-space-size=24',
      '--max-semi-space-size=2',
    ]);
    expect(limitArguments({})).toEqual([]);
  });

  it('reads how a worker ended, on both kinds of platform', () => {
    const oom =
      'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n';
    // Over its heap: code 134 on Windows, SIGABRT on POSIX, the same stderr line on both.
    expect(classifyEnd(134, null, oom, false)).toBe('out_of_memory');
    expect(classifyEnd(null, 'SIGABRT', oom, false)).toBe('out_of_memory');
    expect(classifyEnd(null, 'SIGABRT', oom, true)).toBe('out_of_memory');
    // An exception nothing caught.
    expect(classifyEnd(HISTORY_WORKER_CRASH_EXIT, null, '', false)).toBe('crashed');
    expect(classifyEnd(HISTORY_WORKER_CRASH_EXIT, null, '', true)).toBe('crashed');
    // Asked to close, or killed after the deadline.
    expect(classifyEnd(0, null, '', true)).toBe('closed');
    expect(classifyEnd(null, 'SIGKILL', '', true)).toBe('closed');
    expect(classifyEnd(1, null, '', true)).toBe('closed');
    // Ended on its own by a signal, an abort or a Windows status.
    expect(classifyEnd(null, 'SIGSEGV', '', false)).toBe('crashed');
    expect(classifyEnd(134, null, '', false)).toBe('crashed');
    expect(classifyEnd(3221225477, null, '', false)).toBe('crashed');
    // A plain exit, such as a task's process.exit(3).
    expect(classifyEnd(3, null, '', false)).toBe('exited');
    expect(classifyEnd(0, null, '', false)).toBe('exited');
  });

  it('ends a worker that could not start as crashed, without throwing', async () => {
    const fake = fakeSpawn(false);
    const worker = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    const error = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    expect(() => fake.child().emit('error', error)).not.toThrow();
    expect(await worker.ended).toBe('crashed');
  });

  it('keeps a closed end when a send on its closing channel fails', async () => {
    const fake = fakeSpawn();
    const worker = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    worker.close();
    const error = Object.assign(new Error('Channel closed'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
    expect(() => fake.child().emit('error', error)).not.toThrow();
    fake.child().emit('close', 0, null);
    expect(await worker.ended).toBe('closed');
  });

  it('sends nothing once the channel has closed, and kills with SIGKILL', () => {
    const fake = fakeSpawn();
    const worker = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    worker.send({ v: HISTORY_WORKER_PROTOCOL, type: 'cancel', id: 1 });
    expect(fake.child().sent).toHaveLength(1);
    fake.child().connected = false;
    worker.send({ v: HISTORY_WORKER_PROTOCOL, type: 'cancel', id: 2 });
    worker.close();
    expect(fake.child().sent).toHaveLength(1);
    worker.kill();
    expect(fake.child().killed).toEqual(['SIGKILL']);
    expect(worker.expectingExit).toBe(true);
  });

  it('keeps only the end of stderr, and reads a heap failure from it', async () => {
    const fake = fakeSpawn();
    const worker = new WorkerProcess('/e.mjs', {}, events, { spawn: fake.spawn });
    fake.child().stderr.write('x'.repeat(10_000));
    fake.child().stderr.write('\nFATAL ERROR: JavaScript heap out of memory\n');
    await new Promise((resolve) => setImmediate(resolve));
    fake.child().emit('close', 134, null);
    expect(await worker.ended).toBe('out_of_memory');
  });

  it('passes valid messages on and reports invalid ones', () => {
    const seen: string[] = [];
    const fake = fakeSpawn();
    new WorkerProcess(
      '/e.mjs',
      {},
      { message: (m) => seen.push(m.type), invalid: () => seen.push('invalid') },
      { spawn: fake.spawn },
    );
    fake.child().emit('message', {
      v: HISTORY_WORKER_PROTOCOL,
      type: 'done',
      id: 1,
      payload: new Uint8Array([1]),
      retiring: false,
    });
    fake.child().emit('message', { v: 99, type: 'done' });
    expect(seen).toEqual(['done', 'invalid']);
  });
});
