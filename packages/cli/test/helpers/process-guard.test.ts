import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopNaming, stopStrays } from '../../../shared/test/helpers/process-guard/guard.js';
import { startRunGuard } from '../../../shared/test/helpers/process-guard/run-guard.js';

/**
 * The shared process guard as the CLI and connector projects use it
 * (shared/test/helpers/process-guard). The run guard's set-up is checked on
 * every platform with an injected platform and environment; the leaked child
 * cases stop a real process and run on Windows only, where the guard reads
 * the process table.
 */

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-guard-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

describe('the run guard with a profile', () => {
  it('gives a Windows run its own temporary directory and profile, then removes them', async () => {
    const env: NodeJS.ProcessEnv = {
      USERPROFILE: 'C:\\Users\\someone',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'x',
      CLAUDE_UNRELATED: 'kept',
    };
    const stop = vi.fn(async () => []);
    const teardown = startRunGuard({
      platform: 'win32',
      env,
      tmp: scratch(),
      stopNaming: stop,
      profile: true,
    });
    expect(teardown).toBeTypeOf('function');
    const directory = env.PUDDLE_TEST_RUN_DIR!;
    const profile = join(directory, 'profile');
    expect(env).toMatchObject({
      TEMP: directory,
      TMP: directory,
      PUDDLE_TEST_PROFILE_DIR: profile,
      USERPROFILE: profile,
      HOME: profile,
      APPDATA: join(profile, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(profile, 'AppData', 'Local'),
      PUDDLE_HOME: join(profile, '.puddle'),
      CLAUDE_UNRELATED: 'kept',
    });
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
    expect(existsSync(join(profile, 'AppData', 'Local'))).toBe(true);
    await teardown!();
    expect(stop).toHaveBeenCalledExactlyOnceWith(directory);
    expect(existsSync(directory)).toBe(false);
  });

  it('adds a profile to a run whose directory another project made, and leaves it that run', () => {
    const directory = scratch();
    const env: NodeJS.ProcessEnv = { PUDDLE_TEST_RUN_DIR: directory };
    expect(startRunGuard({ platform: 'win32', env, profile: true })).toBeUndefined();
    expect(env.USERPROFILE).toBe(join(directory, 'profile'));
    expect(env.TEMP).toBeUndefined();
  });

  it('does nothing off Windows', () => {
    const env: NodeJS.ProcessEnv = { CLAUDECODE: '1' };
    for (const platform of ['linux', 'darwin'] as const) {
      expect(startRunGuard({ platform, env, profile: true })).toBeUndefined();
    }
    expect(env).toEqual({ CLAUDECODE: '1' });
  });

  it('fails the run when a process outlived it', async () => {
    const fail = vi.fn();
    const leaked = { pid: 7, ppid: 1, name: 'node.exe', commandLine: 'node x', createdAtMs: 1 };
    const env: NodeJS.ProcessEnv = {};
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const teardown = startRunGuard({
        platform: 'win32',
        env,
        tmp: scratch(),
        stopNaming: async () => [leaked as never],
        fail,
      });
      await expect(teardown!()).rejects.toThrow('1 process(es) started by this test run');
      expect(fail).toHaveBeenCalledOnce();
    } finally {
      stderr.mockRestore();
    }
  });
});

describe.runIf(process.platform === 'win32')('a deliberately leaked child on Windows', () => {
  /** A hidden Node child that runs until stopped, its command line naming `marker`. */
  function leak(marker: string): ChildProcess {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', marker], {
      stdio: 'ignore',
      windowsHide: true,
    });
    cleanup.push(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    });
    return child;
  }

  const exited = (child: ChildProcess) =>
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>((resolve) => child.once('exit', () => resolve()));

  it('is found and stopped by the command line that names the run directory', async () => {
    const marker = join(scratch(), 'leaked');
    mkdirSync(marker);
    const child = leak(marker);
    await new Promise<void>((resolve) => child.once('spawn', () => resolve()));
    const stopped = await stopNaming(marker);
    expect(stopped.map((entry) => entry.pid)).toContain(child.pid);
    await exited(child);
    expect(await stopNaming(marker)).toEqual([]);
  });

  it('is found and stopped below this worker after the file that started it', async () => {
    const since = Date.now() - 1000;
    const child = leak(join(scratch(), 'stray'));
    await new Promise<void>((resolve) => child.once('spawn', () => resolve()));
    const stopped = await stopStrays(since);
    expect(stopped.map((entry) => entry.pid)).toContain(child.pid);
    await exited(child);
  });
});
