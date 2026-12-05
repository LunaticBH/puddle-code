import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listWindowsProcesses, peImage, readPeSubsystem } from '@puddle/shared/node/platform';
import {
  buildConptyHelper,
  cachedConptyHelper,
  compileConptyHelper,
  findCsc,
  helperSourceHash,
  HELPER_SOURCE,
} from '../../scripts/build-conpty-helper.mjs';
import { guardConsoleListKill } from '../../src/pty/conpty-console-list.js';
import { conptyHelperPath } from '../../src/pty/conpty-helper-path.js';
import { CONPTY_HELPER_GREETING, inheritedJob } from '../../src/pty/conpty-jobs.js';
import { CONPTY_HELPER_CACHE, prepareConptyHelper } from '../helpers/conpty-helper.global.js';
import { waitUntil } from '../helpers/process-trees.js';

/**
 * The prebuilt ConPTY helper (stage 2 plan, S2-3): its build script and the
 * test run's set-up on every OS, then on Windows the executable itself,
 * compiled by the .NET Framework's csc: an AnyCPU console image that greets
 * with its protocol version and reads the job it was started in.
 */

const scratch: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-conpty-exe-'));
  scratch.push(dir);
  return dir;
}

describe('the ConPTY helper build script', () => {
  it('finds the 64-bit, then the Arm64, then the 32-bit .NET Framework compiler', () => {
    const env = { SystemRoot: 'C:\\Windows' };
    const at = (framework: string) =>
      `C:\\Windows\\Microsoft.NET\\${framework}\\v4.0.30319\\csc.exe`;
    const only =
      (...present: string[]) =>
      (path: string) =>
        present.includes(path);
    expect(findCsc(env, only(at('Framework64'), at('Framework')))).toBe(at('Framework64'));
    expect(findCsc(env, only(at('FrameworkArm64'), at('Framework')))).toBe(at('FrameworkArm64'));
    expect(findCsc(env, only(at('Framework')))).toBe(at('Framework'));
    expect(
      findCsc(
        { WINDIR: 'D:\\Win' },
        only('D:\\Win\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'),
      ),
    ).toBe('D:\\Win\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe');
    expect(() => findCsc(env, only())).toThrow(/no \.NET Framework C# compiler found/);
  });

  it('keys a compiled helper by the SHA-256 of its source', () => {
    expect(helperSourceHash()).toBe(
      createHash('sha256').update(readFileSync(HELPER_SOURCE)).digest('hex'),
    );
    const dir = tempDir();
    const other = join(dir, 'other.cs');
    writeFileSync(other, 'public static class Other { public static void Main() {} }\n');
    expect(helperSourceHash(other)).not.toBe(helperSourceHash());
  });

  it('builds nothing off Windows, so a POSIX build is unchanged', () => {
    const compile = vi.fn();
    expect(buildConptyHelper({ platform: 'linux', compile })).toBeNull();
    expect(buildConptyHelper({ platform: 'darwin', compile })).toBeNull();
    expect(compile).not.toHaveBeenCalled();
    expect(buildConptyHelper({ platform: 'win32', compile, out: 'C:\\out\\h.exe' })).toBe(
      'C:\\out\\h.exe',
    );
    expect(compile).toHaveBeenCalledWith('C:\\out\\h.exe');
  });

  it('is part of the daemon build, and node-pty, whose internals it leans on, is pinned', () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
    ) as { scripts: Record<string, string>; dependencies: Record<string, string> };
    expect(manifest.scripts.build).toBe('tsc -b && node scripts/build-conpty-helper.mjs');
    expect(manifest.dependencies['node-pty']).toBe('1.1.0');
    const installed = createRequire(import.meta.url)('node-pty/package.json') as {
      version: string;
    };
    expect(installed.version).toBe('1.1.0');
  });
});

describe('the test run’s ConPTY helper', () => {
  it('is compiled into the cache on Windows only, once per run', async () => {
    const compile = vi.fn(() => 'C:\\cache\\abc\\puddle-conpty.exe');
    const linux: NodeJS.ProcessEnv = {};
    expect(await prepareConptyHelper({ platform: 'linux', env: linux, compile })).toBeUndefined();
    expect(linux).toEqual({});
    expect(compile).not.toHaveBeenCalled();
    const windows: NodeJS.ProcessEnv = {};
    expect(await prepareConptyHelper({ platform: 'win32', env: windows, compile })).toBe(
      'C:\\cache\\abc\\puddle-conpty.exe',
    );
    expect(compile).toHaveBeenCalledWith(CONPTY_HELPER_CACHE);
    expect(windows.PUDDLE_TEST_CONPTY_HELPER).toBe('C:\\cache\\abc\\puddle-conpty.exe');
    // A configuration loaded within a run that has one leaves it be.
    expect(await prepareConptyHelper({ platform: 'win32', env: windows, compile })).toBeUndefined();
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('leaves only the real helper’s tests to fail when it cannot be compiled', async () => {
    const warn = vi.fn();
    const env: NodeJS.ProcessEnv = {};
    const compile = () => {
      throw new Error('no csc');
    };
    expect(await prepareConptyHelper({ platform: 'win32', env, compile, warn })).toBeUndefined();
    expect(env.PUDDLE_TEST_CONPTY_HELPER).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      '[conpty helper] could not compile the ConPTY helper: no csc',
    );
  });
});

describe.skipIf(process.platform !== 'win32')('the ConPTY helper executable on Windows', () => {
  /** A started helper, or job host, spoken to line by line. */
  function speak(file: string, args: string[], options: { detached?: boolean } = {}) {
    const child = spawn(file, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: options.detached ?? false,
    });
    children.push(child);
    const lines: string[] = [];
    const waiters: Array<() => void> = [];
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    createInterface({ input: child.stdout! }).on('line', (line) => {
      lines.push(line);
      for (const wake of waiters.splice(0)) wake();
    });
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    const line = async (index: number): Promise<string> => {
      const deadline = Date.now() + 10_000;
      while (lines.length <= index) {
        if (child.exitCode !== null) throw new Error(`exited ${child.exitCode}: ${stderr}`);
        if (Date.now() > deadline) throw new Error(`no line ${index}: ${lines.join(' | ')}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 100);
        });
      }
      return lines[index]!;
    };
    return { child, line, exited, stderr: () => stderr };
  }

  function jobHost(): string {
    const dir = tempDir();
    const exe = join(dir, 'job-host.exe');
    compileConptyHelper(exe, {
      source: fileURLToPath(new URL('../helpers/job-host.cs', import.meta.url)),
    });
    return exe;
  }

  it('is built as an AnyCPU console image', async () => {
    const dir = tempDir();
    const exe = compileConptyHelper(join(dir, 'bin', 'puddle-conpty.exe'));
    expect(peImage(exe)).toEqual({ machine: 'anycpu', signed: false });
    // IMAGE_SUBSYSTEM_WINDOWS_CUI
    expect(await readPeSubsystem(exe)).toBe(3);
    // The cache compiles once per source.
    const cached = cachedConptyHelper(join(dir, 'cache'));
    expect(cached).toBe(join(dir, 'cache', helperSourceHash(), 'puddle-conpty.exe'));
    const first = readFileSync(cached);
    expect(cachedConptyHelper(join(dir, 'cache'))).toBe(cached);
    expect(readFileSync(cached).equals(first)).toBe(true);
  });

  it('is the one this test run compiled', () => {
    expect(conptyHelperPath()).toBe(process.env.PUDDLE_TEST_CONPTY_HELPER);
    expect(conptyHelperPath().startsWith(CONPTY_HELPER_CACHE)).toBe(true);
  });

  it('greets with its protocol version, answers, and exits when its input closes', async () => {
    const helper = speak(conptyHelperPath(), []);
    expect(await helper.line(0)).toBe(CONPTY_HELPER_GREETING);
    helper.child.stdin!.write('1 alive nope\n2 job\n3 nonsense\n');
    const replies = [await helper.line(1), await helper.line(2), await helper.line(3)].sort();
    // A libuv child is in libuv's job: kill on close, children break away silently.
    expect(replies).toEqual(['1 ok 0 0', '2 ok 1 1 1', '3 error usage']);
    helper.child.stdin!.end();
    expect(await helper.exited).toBe(0);
  });

  it('reads a job that kills on close, which ends it with its host', async () => {
    const host = speak(jobHost(), ['kill-on-close', conptyHelperPath()]);
    expect(await host.line(0)).toBe(CONPTY_HELPER_GREETING);
    host.child.stdin!.write('1 job\n');
    expect(await host.line(1)).toBe('1 ok 1 1 0');
    const [helper] = (await listWindowsProcesses({ fresh: true })).filter(
      (entry) => entry.ppid === host.child.pid && entry.name.toLowerCase() === 'puddle-conpty.exe',
    );
    expect(helper).toBeDefined();
    host.child.kill();
    await host.exited;
    await waitUntil(
      async () => !(await listWindowsProcesses({ fresh: true })).some((p) => p.pid === helper!.pid),
      10_000,
      'the helper’s end with its job',
    );
  });

  it('reads a job that allows breakaway and does not kill on close', async () => {
    const host = speak(jobHost(), ['breakaway-ok', conptyHelperPath()]);
    expect(await host.line(0)).toBe(CONPTY_HELPER_GREETING);
    host.child.stdin!.write('1 job\n');
    expect(await host.line(1)).toBe('1 ok 1 0 1');
    host.child.stdin!.end();
    expect(await host.exited).toBe(0);
  });

  it('started detached, reads the job its caller inherited, as one broken away from jobs does', async () => {
    const detached = await inheritedJob();
    expect(detached).not.toBeNull();
    // Started with CREATE_BREAKAWAY_FROM_JOB, it leaves every job up the
    // chain that allows it, as a detached one leaves libuv's: both land in
    // the first job that forbids breaking away, or in none.
    const host = speak(jobHost(), ['outside', conptyHelperPath()]);
    const first = await Promise.race([host.line(0), host.exited.then((code) => `exit ${code}`)]);
    if (first === 'exit 3') {
      // Refused outright: a job this process is in forbids breaking away.
      expect(detached!.inJob).toBe(true);
      expect(detached!.breakawayAllowed).toBe(false);
      return;
    }
    expect(first).toBe(CONPTY_HELPER_GREETING);
    host.child.stdin!.write('1 job\n');
    const answer = await host.line(1);
    const bit = (value: boolean) => (value ? 1 : 0);
    expect(answer).toBe(
      `1 ok ${bit(detached!.inJob)} ${bit(detached!.killOnClose)} ${bit(detached!.breakawayAllowed)}`,
    );
    // Outside any job at all, it says so.
    if (!detached!.inJob) expect(answer).toBe('1 ok 0 0 0');
    host.child.stdin!.end();
    expect(await host.exited).toBe(0);
  });

  it('runs on node-pty 1.1.0, whose private internals the console teardown leans on', async () => {
    const proc = pty.spawn('cmd.exe', ['/d', '/k'], { cols: 80, rows: 24, cwd: tmpdir() });
    const exited = new Promise<void>((resolve) => proc.onExit(() => resolve()));
    try {
      const agent = (proc as unknown as { _agent?: Record<string, unknown> })._agent;
      expect(agent).toBeDefined();
      expect(typeof agent!._getConsoleProcessList).toBe('function');
      expect(typeof agent!._$onProcessExit).toBe('function');
      expect(agent!._inSocket).toBeDefined();
      expect(typeof (agent!._inSocket as { destroy?: unknown }).destroy).toBe('function');
      // The guard replaces the agent's listing, so the kill below only closes the console.
      guardConsoleListKill(proc);
      expect(await (agent!._getConsoleProcessList as () => Promise<number[]>)()).toEqual([]);
    } finally {
      proc.kill();
      await exited;
    }
  });
});
