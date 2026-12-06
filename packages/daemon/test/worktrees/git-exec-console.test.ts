import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// Records the options of every git and agent child, and answers at once.
const calls = vi.hoisted(() => [] as { kind: string; file: string; options: unknown }[]);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const child = () => {
    const emitter = new EventEmitter();
    setImmediate(() => emitter.emit('close', 0, null));
    return emitter;
  };
  return {
    ...actual,
    execFile: (file: string, _args: string[], options: unknown, callback?: unknown) => {
      calls.push({ kind: 'execFile', file, options });
      const done = typeof options === 'function' ? options : callback;
      setImmediate(() => (done as (...args: unknown[]) => void)(null, 'out\n', ''));
      return child();
    },
    spawn: (file: string, _args: string[], options: unknown) => {
      calls.push({ kind: 'spawn', file, options });
      return child();
    },
  };
});

const { git, gitBuffer } = await import('../../src/git/exec.js');
const { spawnAgent } = await import('../../src/agents/agent-process.js');

describe('console windows for git and agent children', () => {
  it('hides every git child, text and bytes', async () => {
    calls.length = 0;
    await git(['status'], { cwd: '/repo' });
    await gitBuffer(['show', 'HEAD:file'], { cwd: '/repo' });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.file).toBe('git');
      expect(call.options).toMatchObject({ cwd: '/repo', windowsHide: true });
    }
  });

  it('adds only windowsHide to the POSIX options of an agent spawn', () => {
    calls.length = 0;
    const options = { cwd: '/work', env: { PATH: '/usr/bin' }, detached: true };
    spawnAgent('codex', ['app-server'], options, 'linux');
    expect(calls).toEqual([
      { kind: 'spawn', file: 'codex', options: { ...options, windowsHide: true } },
    ]);
  });
});
