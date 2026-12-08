import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as security from '@puddle/shared/node';
import * as platform from '@puddle/shared/node/platform';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { startRunGuard } from './process-guard.global.js';
import {
  describeProcess,
  isConptyHelper,
  isWorkerHelper,
  names,
  onTeardown,
  runTeardowns,
  stopNaming,
  stopStrays,
  teardownsRegistered,
} from './process-guard.js';

/**
 * The daemon suite's process guard (process-guard.ts): its teardown registry,
 * what it counts as a run's process or a worker's helper, and the Windows run
 * directory. The table cases use a recorded table and a recording terminate,
 * so they run on every platform. One case stops a real process on Windows.
 */

const proc = (
  pid: number,
  ppid: number,
  commandLine: string | null,
  createdAtMs: number | null = 1000,
  name = 'node.exe',
  executablePath?: string | null,
): WindowsProcess => ({
  pid,
  ppid,
  name,
  command: name.replace(/\.exe$/i, '').toLowerCase(),
  commandLine,
  createdAtMs,
  ...(executablePath !== undefined ? { executablePath } : {}),
});

const RUN = 'C:\\Users\\dev\\AppData\\Local\\Temp\\puddle-run-AbC123';
const DIST = 'C:\\src\\puddle\\packages\\daemon\\dist\\bin';

describe('the shared platform alias', () => {
  it('resolves @puddle/shared/node/platform to its own module, not the security module', () => {
    expect(typeof platform.listWindowsProcesses).toBe('function');
    expect(typeof platform.stopWindowsProcessTree).toBe('function');
    expect(typeof security.ipcPath).toBe('function');
    expect('listWindowsProcesses' in security).toBe(false);
  });
});

describe('teardowns', () => {
  afterEach(async () => {
    await runTeardowns();
  });

  it('run the latest first, report a failure and go on, and can be cancelled', async () => {
    const order: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(teardownsRegistered()).toBe(false);
      onTeardown(() => void order.push('first'));
      onTeardown(() => {
        throw new Error('broken');
      });
      const cancel = onTeardown(() => void order.push('cancelled'));
      onTeardown(async () => {
        await Promise.resolve();
        order.push('last');
      });
      cancel();
      expect(teardownsRegistered()).toBe(true);
      await runTeardowns();
      expect(order).toEqual(['last', 'first']);
      expect(stderr).toHaveBeenCalledWith('[process guard] test teardown failed: broken\n');
      expect(teardownsRegistered()).toBe(false);
    } finally {
      stderr.mockRestore();
    }
  });
});

describe('the ConPTY helper stand-in', () => {
  it('spares puddle-conpty.exe run from the run directory or dist\\bin', () => {
    const helper = (path: string | null) => proc(5, 1, null, 1, 'puddle-conpty.exe', path);
    const dirs = { runDir: RUN, distBin: DIST };
    expect(isConptyHelper(helper(`${DIST}\\puddle-conpty.exe`), dirs)).toBe(true);
    expect(isConptyHelper(helper(`${RUN}\\x\\puddle-conpty.exe`), dirs)).toBe(true);
    expect(isConptyHelper(helper(`${RUN.toUpperCase()}/x/PUDDLE-CONPTY.EXE`), dirs)).toBe(true);
    expect(isConptyHelper(proc(5, 1, null, 1, 'PUDDLE-CONPTY.EXE', `${DIST}\\a.exe`), dirs)).toBe(
      true,
    );
  });

  it('does not spare the same name elsewhere, a lookalike directory, or an unread image', () => {
    const helper = (path: string | null) => proc(5, 1, null, 1, 'puddle-conpty.exe', path);
    const dirs = { runDir: RUN, distBin: DIST };
    expect(isConptyHelper(helper('C:\\Tools\\puddle-conpty.exe'), dirs)).toBe(false);
    expect(isConptyHelper(helper(`${RUN}0\\puddle-conpty.exe`), dirs)).toBe(false);
    expect(isConptyHelper(helper(`${DIST}-old\\puddle-conpty.exe`), dirs)).toBe(false);
    expect(isConptyHelper(helper(null), dirs)).toBe(false);
    expect(isConptyHelper(proc(5, 1, null, 1, 'node.exe', `${DIST}\\node.exe`), dirs)).toBe(false);
    expect(isConptyHelper(helper(`${RUN}\\puddle-conpty.exe`), { distBin: DIST, runDir: '' })).toBe(
      false,
    );
  });
});

describe('worker helpers', () => {
  it('are the process table worker, esbuild service and ConPTY helper only', () => {
    const dirs = { runDir: RUN, distBin: DIST };
    const table = proc(
      2,
      1,
      'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command -',
      1,
      'powershell.exe',
    );
    expect(isWorkerHelper(table, dirs)).toBe(true);
    expect(
      isWorkerHelper(proc(3, 1, 'esbuild.exe --service=0.25.12 --ping', 1, 'esbuild.exe'), dirs),
    ).toBe(true);
    expect(
      isWorkerHelper(proc(4, 1, null, 1, 'puddle-conpty.exe', `${DIST}\\puddle-conpty.exe`), dirs),
    ).toBe(true);
    expect(
      isWorkerHelper(proc(5, 1, 'powershell.exe -Command Start-Sleep 60', 1, 'powershell.exe')),
    ).toBe(false);
    expect(isWorkerHelper(proc(6, 1, 'node agent.js', 1))).toBe(false);
    expect(isWorkerHelper(proc(7, 1, null, 1, 'pwsh.exe'))).toBe(false);
  });
});

describe('naming the run directory', () => {
  it('counts the whole path only, without case, ended by a separator, quote, space or the end', () => {
    expect(names(`node agent.js --home ${RUN}\\home`, RUN)).toBe(true);
    expect(names(`node agent.js "${RUN.toLowerCase()}"`, RUN)).toBe(true);
    expect(names(`node agent.js ${RUN}`, RUN)).toBe(true);
    expect(names(`node agent.js ${RUN}/home`, RUN)).toBe(true);
    expect(names(`node agent.js ${RUN}9\\home`, RUN)).toBe(false);
    expect(names(`node agent.js ${RUN}9\\home ${RUN} `, RUN)).toBe(true);
    expect(names('node agent.js C:\\Users\\dev\\project', RUN)).toBe(false);
  });

  it('reads forward-slash, doubled-backslash and file URL spellings of the path alike', () => {
    const forward = RUN.replace(/\\/g, '/');
    const doubled = RUN.replace(/\\/g, '\\\\');
    expect(names(`node agent.js --home ${forward}/home`, RUN)).toBe(true);
    expect(names(`node agent.js ${forward}`, RUN)).toBe(true);
    // A path passed through JSON.stringify, as `node -e "..." ${JSON.stringify(dir)}` shows it.
    expect(names(`node -e "x" ${JSON.stringify(RUN)}`, RUN)).toBe(true);
    expect(names(`node agent.js ${doubled}\\\\home`, RUN)).toBe(true);
    expect(names(`node --import file:///${forward}/loader.mjs agent.js`, RUN)).toBe(true);
    expect(names(`node "FILE:///${forward.toUpperCase()}"`, RUN)).toBe(true);
    expect(names(`node ${forward}/`, `${RUN}\\`)).toBe(true);
    const spaced = 'C:\\Users\\Dev Name\\AppData\\Local\\Temp\\puddle-run-x';
    expect(
      names(
        `node --import file:///C:/Users/Dev%20Name/AppData/Local/Temp/puddle-run-x/a.mjs`,
        spaced,
      ),
    ).toBe(true);
    // Lookalikes still do not count, however they are spelled.
    expect(names(`node agent.js ${forward}9/home`, RUN)).toBe(false);
    expect(names(`node agent.js ${doubled}9\\\\home`, RUN)).toBe(false);
    expect(names(`node --import file:///${forward}x/loader.mjs`, RUN)).toBe(false);
    expect(names('node agent.js C:/Users/dev/AppData/Local/Temp', RUN)).toBe(false);
    expect(names('node agent.js anything', '')).toBe(false);
  });
});

describe('stopNaming', () => {
  it('stops what names the directory and its descendants, never this process or a lookalike', async () => {
    const table = [
      proc(100, 1, `node.exe worker ${RUN}`),
      proc(10, 1, `node.exe agent.js --home ${RUN}\\home`, 2000),
      proc(11, 10, 'cmd.exe /c child', 2100, 'cmd.exe'),
      proc(12, 1, `node.exe other.js ${RUN}x`, 2000),
      proc(13, 1, 'node.exe unrelated.js', 2000),
      proc(14, 1, null, 2000),
    ];
    const ended: number[] = [];
    const stopped = await stopNaming(RUN, {
      processes: async () => table.filter((entry) => !ended.includes(entry.pid)),
      terminate: (pid) => void ended.push(pid),
      self: 100,
    });
    expect(stopped.map((entry) => entry.pid).sort()).toEqual([10, 11]);
    expect(ended.sort()).toEqual([10, 11]);
  });

  it('stops nothing when nothing names the directory', async () => {
    const terminate = vi.fn();
    const stopped = await stopNaming(RUN, {
      processes: async () => [proc(10, 1, 'node.exe agent.js')],
      terminate,
      self: 100,
    });
    expect(stopped).toEqual([]);
    expect(terminate).not.toHaveBeenCalled();
  });
});

describe('stopStrays', () => {
  it("stops this worker's children started since the file began, sparing its helpers", async () => {
    const table = [
      proc(100, 1, 'node.exe worker', 500),
      proc(20, 100, 'node.exe daemon.js', 1500),
      proc(21, 20, 'pwsh.exe -NoLogo', 1600, 'pwsh.exe'),
      proc(22, 100, 'node.exe earlier.js', 900),
      proc(
        23,
        100,
        'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command -',
        1500,
        'powershell.exe',
      ),
      proc(24, 100, 'esbuild.exe --service=0.25.12 --ping', 1500, 'esbuild.exe'),
      proc(25, 7, 'node.exe someone-else.js', 1500),
    ];
    const ended: number[] = [];
    const stopped = await stopStrays(1000, {
      processes: async () => table.filter((entry) => !ended.includes(entry.pid)),
      terminate: (pid) => void ended.push(pid),
      self: 100,
    });
    expect(stopped.map((entry) => entry.pid).sort()).toEqual([20, 21]);
    expect(ended.sort()).toEqual([20, 21]);
  });

  it('stops nothing when the table does not show this worker', async () => {
    const terminate = vi.fn();
    const stopped = await stopStrays(0, {
      processes: async () => [proc(20, 100, 'node.exe daemon.js', 1500)],
      terminate,
      self: 100,
    });
    expect(stopped).toEqual([]);
    expect(terminate).not.toHaveBeenCalled();
  });
});

describe('the run directory', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const scratch = () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-guard-test-'));
    roots.push(root);
    return root;
  };

  it('is not made off Windows, nor within a run that already has one', () => {
    const tmp = scratch();
    for (const os of ['linux', 'darwin'] as const) {
      const env: NodeJS.ProcessEnv = {};
      expect(startRunGuard({ platform: os, env, tmp })).toBeUndefined();
      expect(env).toEqual({});
    }
    const env: NodeJS.ProcessEnv = { PUDDLE_TEST_RUN_DIR: 'C:\\outer' };
    expect(startRunGuard({ platform: 'win32', env, tmp })).toBeUndefined();
    expect(env).toEqual({ PUDDLE_TEST_RUN_DIR: 'C:\\outer' });
  });

  it('on Windows points TEMP and TMP at a fresh directory and removes it at the end', async () => {
    const tmp = scratch();
    const env: NodeJS.ProcessEnv = {};
    const asked: string[] = [];
    const fail = vi.fn();
    const teardown = startRunGuard({
      platform: 'win32',
      env,
      tmp,
      fail,
      stopNaming: async (directory) => {
        asked.push(directory);
        return [];
      },
    });
    const directory = env.PUDDLE_TEST_RUN_DIR!;
    expect(directory).toMatch(/puddle-run-/);
    expect(env.TEMP).toBe(directory);
    expect(env.TMP).toBe(directory);
    mkdirSync(join(directory, 'home'));
    writeFileSync(join(directory, 'home', 'left.txt'), 'x');
    await teardown!();
    expect(asked).toEqual([directory]);
    expect(existsSync(directory)).toBe(false);
    expect(fail).not.toHaveBeenCalled();
  });

  it('fails the run, naming each process, when one outlived it', async () => {
    const env: NodeJS.ProcessEnv = {};
    const fail = vi.fn();
    const teardown = startRunGuard({
      platform: 'win32',
      env,
      tmp: scratch(),
      fail,
      stopNaming: async (directory) => [proc(42, 1, `node.exe leak.js ${directory}`)],
    });
    await expect(teardown!()).rejects.toThrow(
      /1 process\(es\) started by this test run outlived it \(stopped now\):\n {2}42 parent 1 node\.exe leak\.js /,
    );
    expect(fail).toHaveBeenCalledTimes(1);
    expect(existsSync(env.PUDDLE_TEST_RUN_DIR!)).toBe(false);
  });

  it('keeps enough of a long command line to name the temporary directory inside it', () => {
    const directory = 'C:\\Temp\\puddle-run-abc\\puddle-session-test-xyz';
    const line = `powershell.exe -NoLogo -NoExit -Command "${'x'.repeat(300)} '${directory}\\hook.ps1'"`;
    expect(describeProcess(proc(7, 3, line))).toBe(`7 parent 3 ${line}`);
    const cut = describeProcess(proc(7, 3, `${line} ${'y'.repeat(600)}`));
    expect(cut).toContain(directory);
    expect(cut.endsWith('...')).toBe(true);
    expect(cut).toHaveLength('7 parent 3 '.length + 600);
  });

  it('fails the run and still removes the directory when the process table cannot be read', async () => {
    const env: NodeJS.ProcessEnv = {};
    const fail = vi.fn();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const teardown = startRunGuard({
        platform: 'win32',
        env,
        tmp: scratch(),
        fail,
        stopNaming: async () => {
          throw new Error('PowerShell is blocked');
        },
      });
      writeFileSync(join(env.PUDDLE_TEST_RUN_DIR!, 'left.txt'), 'x');
      await expect(teardown!()).rejects.toThrow('PowerShell is blocked');
      expect(fail).toHaveBeenCalledTimes(1);
      expect(existsSync(env.PUDDLE_TEST_RUN_DIR!)).toBe(false);
      expect(stderr).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\[process guard\] could not look for processes .*PowerShell is blocked/,
        ),
      );
    } finally {
      stderr.mockRestore();
    }
  });
});

describe.skipIf(process.platform !== 'win32')('the Windows sweep', () => {
  // Windows only: it reads the real process table, which exists only there.
  it('stops a real process whose command line names the directory, and nothing else', async () => {
    const marker = mkdtempSync(join(tmpdir(), 'puddle-guard-sweep-'));
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', marker], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      const stopped = await stopNaming(marker);
      // The child first, then what it started: Windows gives a console child
      // started without a console a conhost.exe of its own.
      expect(stopped[0]?.pid).toBe(child.pid);
      expect(stopped.slice(1).map((entry) => `${entry.ppid}:${entry.name.toLowerCase()}`)).toEqual(
        stopped.slice(1).map(() => `${child.pid}:conhost.exe`),
      );
      await exited;
      expect(await stopNaming(marker)).toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      rmSync(marker, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
