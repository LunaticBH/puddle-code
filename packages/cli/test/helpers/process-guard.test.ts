import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopNaming, stopStrays } from '../../../shared/test/helpers/process-guard/guard.js';
import type { TestProject } from 'vitest/node';
import {
  takeChildrenStarted,
  trackChildren,
} from '../../../shared/test/helpers/process-guard/children.js';
import profileRunSetup from '../../../shared/test/helpers/process-guard/profile-run.global.js';
import { applyProfile, PROFILE_KEY } from '../../../shared/test/helpers/process-guard/profile.js';
import {
  prepareProfile,
  startRunGuard,
} from '../../../shared/test/helpers/process-guard/run-guard.js';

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

describe("the run guard and the workers' profile", () => {
  it('gives a Windows run its own temporary directory, then removes it, leaving the profile alone', async () => {
    const env: NodeJS.ProcessEnv = {
      USERPROFILE: 'the real profile',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'x',
    };
    const stop = vi.fn(async () => []);
    const teardown = startRunGuard({ platform: 'win32', env, tmp: scratch(), stopNaming: stop });
    expect(teardown).toBeTypeOf('function');
    const directory = env.PUDDLE_TEST_RUN_DIR!;
    // A workspace run shares this environment with the daemon project's workers.
    expect(env).toEqual({
      USERPROFILE: 'the real profile',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'x',
      PUDDLE_TEST_RUN_DIR: directory,
      TEMP: directory,
      TMP: directory,
    });
    await teardown!();
    expect(stop).toHaveBeenCalledExactlyOnceWith(directory);
    expect(existsSync(directory)).toBe(false);
  });

  it('prepares a profile inside the run directory without setting it anywhere', () => {
    const directory = scratch();
    const before = { ...process.env };
    const variables = prepareProfile(directory);
    const profile = join(directory, 'profile');
    expect(variables).toEqual({
      PUDDLE_TEST_PROFILE_DIR: profile,
      USERPROFILE: profile,
      HOME: profile,
      APPDATA: join(profile, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(profile, 'AppData', 'Local'),
      PUDDLE_HOME: join(profile, '.puddle'),
    });
    expect(existsSync(join(profile, 'AppData', 'Roaming'))).toBe(true);
    expect(existsSync(join(profile, 'AppData', 'Local'))).toBe(true);
    expect(process.env).toEqual(before);
  });

  it('applies the profile to a worker and removes the coding-agent variables', () => {
    const env: NodeJS.ProcessEnv = {
      USERPROFILE: 'the real profile',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'x',
      CLAUDE_UNRELATED: 'kept',
    };
    applyProfile({ USERPROFILE: 'P', HOME: 'P', PUDDLE_HOME: 'P/.puddle' }, env);
    expect(env).toEqual({
      USERPROFILE: 'P',
      HOME: 'P',
      PUDDLE_HOME: 'P/.puddle',
      CLAUDE_UNRELATED: 'kept',
    });
  });

  it('hands the profile to its own project, never to this process', () => {
    const before = { ...process.env };
    const provide = vi.fn();
    const teardown = profileRunSetup({ provide } as unknown as TestProject);
    // Within a run the directory is already made, so this setup owns nothing.
    expect(teardown).toBeUndefined();
    const directory = process.env.PUDDLE_TEST_RUN_DIR;
    expect(provide).toHaveBeenCalledExactlyOnceWith(
      PROFILE_KEY,
      process.platform === 'win32' && directory ? prepareProfile(directory) : undefined,
    );
    expect(process.env).toEqual(before);
  });

  it.runIf(process.platform === 'win32')(
    'runs this worker with the profile its project was handed (Windows only: off Windows none is made)',
    () => {
      const profile = process.env.PUDDLE_TEST_PROFILE_DIR;
      expect(profile).toBe(join(process.env.PUDDLE_TEST_RUN_DIR!, 'profile'));
      expect(homedir()).toBe(profile);
      expect(process.env.PUDDLE_HOME).toBe(join(profile!, '.puddle'));
      expect(process.env.CLAUDECODE).toBeUndefined();
    },
  );

  it('leaves a run whose directory another project made to that run', () => {
    const directory = scratch();
    const env: NodeJS.ProcessEnv = { PUDDLE_TEST_RUN_DIR: directory };
    expect(startRunGuard({ platform: 'win32', env })).toBeUndefined();
    expect(env).toEqual({ PUDDLE_TEST_RUN_DIR: directory });
  });

  it('does nothing off Windows', () => {
    const env: NodeJS.ProcessEnv = { CLAUDECODE: '1' };
    for (const platform of ['linux', 'darwin'] as const) {
      expect(startRunGuard({ platform, env })).toBeUndefined();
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

  it('is noted as a child the file started, which the per-file sweep then looks for', async () => {
    expect(trackChildren()).toBe(true);
    takeChildrenStarted();
    expect(takeChildrenStarted()).toBe(false);
    const child = leak(join(scratch(), 'noted'));
    await new Promise<void>((resolve) => child.once('spawn', () => resolve()));
    expect(takeChildrenStarted()).toBe(true);
    expect(takeChildrenStarted()).toBe(false);
    child.kill();
    await exited(child);
  });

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
