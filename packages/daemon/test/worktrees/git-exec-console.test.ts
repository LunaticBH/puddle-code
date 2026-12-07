import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

// Records the options of every git and agent child, and answers at once.
const calls = vi.hoisted(
  () => [] as { kind: string; file: string; args?: string[]; options: unknown }[],
);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const child = () => {
    const emitter = new EventEmitter();
    setImmediate(() => emitter.emit('close', 0, null));
    return emitter;
  };
  return {
    ...actual,
    execFile: (file: string, args: string[], options: unknown, callback?: unknown) => {
      calls.push({ kind: 'execFile', file, args, options });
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

// The console probe opens the console device; `consolePresent` decides its answer.
const probe = vi.hoisted(() => ({ consolePresent: false, opened: [] as string[] }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const CONSOLE = String.raw`\\.\CONOUT$`;
  return {
    ...actual,
    openSync: ((path: string, ...rest: unknown[]) => {
      if (path !== CONSOLE)
        return (actual.openSync as (...args: unknown[]) => number)(path, ...rest);
      probe.opened.push(path);
      if (!probe.consolePresent) throw Object.assign(new Error('EBADF'), { code: 'EBADF' });
      return -1;
    }) as typeof actual.openSync,
    closeSync: ((fd: number) => {
      if (fd !== -1) actual.closeSync(fd);
    }) as typeof actual.closeSync,
  };
});

const { git, gitBuffer, gitWindowsHide } = await import('../../src/git/exec.js');
const { spawnAgent } = await import('../../src/agents/agent-process.js');

describe('console windows for git and agent children', () => {
  it('hides every git child, text and bytes', async () => {
    calls.length = 0;
    probe.consolePresent = false;
    await git(['status'], { cwd: '/repo' });
    await gitBuffer(['show', 'HEAD:file'], { cwd: '/repo' });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      // POSIX runs the bare name with the caller's argv; Windows the git.exe on PATH, long paths on.
      if (process.platform === 'win32') {
        expect(call.file).toMatch(/[\\/]git\.(exe|com)$/i);
        expect(call.args?.slice(0, 2)).toEqual(['-c', 'core.longpaths=true']);
      } else {
        expect(call.file).toBe('git');
      }
      expect(call.options).toMatchObject({ cwd: '/repo', windowsHide: true });
    }
    const argv = calls.map((call) =>
      process.platform === 'win32' ? call.args?.slice(2) : call.args,
    );
    expect(argv).toEqual([['status'], ['show', 'HEAD:file']]);
  });

  it('lets git share a console this process has on Windows, and keeps hiding on POSIX', async () => {
    calls.length = 0;
    probe.opened.length = 0;
    probe.consolePresent = true;
    await git(['status'], { cwd: '/repo' });
    await gitBuffer(['show', 'HEAD:file'], { cwd: '/repo' });
    probe.consolePresent = false;
    const shared = process.platform !== 'win32';
    expect(calls.map((call) => (call.options as { windowsHide?: boolean }).windowsHide)).toEqual([
      shared,
      shared,
    ]);
    // Checked on every call, never cached.
    expect(probe.opened).toHaveLength(process.platform === 'win32' ? 2 : 0);
  });

  it('hides git on Windows exactly when this process has no console', () => {
    expect(gitWindowsHide('win32', () => false)).toBe(true);
    expect(gitWindowsHide('win32', () => true)).toBe(false);
    for (const attached of [true, false]) {
      expect(gitWindowsHide('linux', () => attached)).toBe(true);
      expect(gitWindowsHide('darwin', () => attached)).toBe(true);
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
