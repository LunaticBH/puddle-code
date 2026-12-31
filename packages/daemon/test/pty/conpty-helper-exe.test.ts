import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  isMainModule,
} from '../../scripts/build-conpty-helper.mjs';
import { guardConsoleListKill } from '../../src/pty/conpty-console-list.js';
import { conptyHelperPath } from '../../src/pty/conpty-helper-path.js';
import { CONPTY_HELPER_GREETING, ConptyHelper, inheritedJob } from '../../src/pty/conpty-jobs.js';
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
    const exists = () => true;
    expect(buildConptyHelper({ platform: 'win32', compile, out: 'C:\\out\\h.exe', exists })).toBe(
      'C:\\out\\h.exe',
    );
    expect(compile).toHaveBeenCalledWith('C:\\out\\h.exe');
  });

  it('fails a Windows build that leaves no helper', () => {
    const out = join(tempDir(), 'bin', 'puddle-conpty.exe');
    expect(() => buildConptyHelper({ platform: 'win32', compile: () => {}, out })).toThrow(
      /the build left no /,
    );
  });

  it('runs its build when started through a junction, a symbolic link or another spelling', () => {
    const real = (map: Record<string, string>) => (path: string) => map[path] ?? path;
    const script = join(tempDir(), 'build.mjs');
    const url = pathToFileURL(script).href;
    expect(isMainModule(url, script)).toBe(true);
    expect(isMainModule(url, undefined)).toBe(false);
    expect(isMainModule(url, join(tempDir(), 'other.mjs'))).toBe(false);
    // argv[1] as node was given it, the module's URL as node realpathed it.
    const linked = join(tempDir(), 'link', 'build.mjs');
    expect(isMainModule(url, linked, process.platform, real({ [linked]: script }))).toBe(true);
    expect(
      isMainModule(
        'file:///C:/Work/Puddle/build.mjs',
        'c:\\work\\puddle\\BUILD.mjs',
        'win32',
        (path) => path,
      ),
    ).toBe(process.platform === 'win32');
    expect(isMainModule(url, script.toUpperCase(), 'linux', (path) => path)).toBe(
      script === script.toUpperCase(),
    );
  });

  it('runs its build when started through a real link to its directory', () => {
    const dir = tempDir();
    const target = join(dir, 'real');
    mkdirSync(target);
    const script = join(target, 'build.mjs');
    writeFileSync(script, '');
    const link = join(dir, 'link');
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    // As node would set it: the realpath of the entry module.
    const url = pathToFileURL(realpathSync(script)).href;
    expect(isMainModule(url, join(link, 'build.mjs'))).toBe(true);
  });

  it('uses a helper another test run cached meanwhile when its own compile fails', () => {
    const cache = tempDir();
    const outFile = join(cache, helperSourceHash(), 'puddle-conpty.exe');
    const raced = vi.fn((out: string) => {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, 'built by the other run');
      throw new Error('EPERM: rename');
    });
    expect(cachedConptyHelper(cache, { compile: raced })).toBe(outFile);
    expect(raced).toHaveBeenCalledTimes(1);
    expect(readFileSync(outFile, 'utf8')).toBe('built by the other run');
    const failing = () => {
      throw new Error('no csc');
    };
    expect(() => cachedConptyHelper(tempDir(), { compile: failing })).toThrow('no csc');
  });

  it('is part of the daemon build, and node-pty, whose internals it leans on, is pinned', () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
    ) as { scripts: Record<string, string>; dependencies: Record<string, string> };
    // S4-6 appended the windowless launcher's step (puddle-hidden.test.ts).
    // Upstream (a2413fbd) appended the build label step.
    expect(manifest.scripts.build).toBe(
      'tsc -b && node scripts/build-conpty-helper.mjs && node scripts/build-puddle-hidden.mjs' +
        ' && node ../../scripts/write-build-version.mjs',
    );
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

  it('compiles over a helper that is running, which keeps running', async () => {
    const dir = tempDir();
    const exe = compileConptyHelper(join(dir, 'bin', 'puddle-conpty.exe'));
    const running = speak(exe, []);
    expect(await running.line(0)).toBe(CONPTY_HELPER_GREETING);
    // Windows will not replace a running image, but lets it be renamed aside.
    expect(compileConptyHelper(exe)).toBe(exe);
    const fresh = speak(exe, []);
    expect(await fresh.line(0)).toBe(CONPTY_HELPER_GREETING);
    running.child.stdin!.write('1 alive nope\n');
    expect(await running.line(1)).toBe('1 ok 0 0');
    const aside = () => readdirSync(join(dir, 'bin')).filter((name) => name.endsWith('.old'));
    expect(aside()).toHaveLength(1);
    running.child.stdin!.end();
    expect(await running.exited).toBe(0);
    fresh.child.stdin!.end();
    expect(await fresh.exited).toBe(0);
    // The next install removes what earlier ones set aside.
    expect(compileConptyHelper(exe)).toBe(exe);
    expect(aside()).toEqual([]);
    expect(existsSync(exe)).toBe(true);
  });

  it('is the one this test run compiled', () => {
    expect(conptyHelperPath()).toBe(process.env.PUDDLE_TEST_CONPTY_HELPER);
    expect(conptyHelperPath().startsWith(CONPTY_HELPER_CACHE)).toBe(true);
  });

  it('greets with its protocol version, answers, and exits when its input closes', async () => {
    const helper = speak(conptyHelperPath(), []);
    expect(await helper.line(0)).toBe(CONPTY_HELPER_GREETING);
    helper.child.stdin!.write(
      `1 alive nope\n2 job ${process.pid}\n3 nonsense\n4 job ${process.ppid}\n5 job\n`,
    );
    const replies = await Promise.all([1, 2, 3, 4, 5].map((index) => helper.line(index)));
    // A libuv child is in libuv's job: kill on close, children break away
    // silently. A pid other than its parent's is not answered for, and the
    // verb needs one.
    expect(replies.sort()).toEqual([
      '1 ok 0 0',
      '2 ok 1 1 1',
      '3 error usage',
      '4 unknown',
      '5 error usage',
    ]);
    helper.child.stdin!.end();
    expect(await helper.exited).toBe(0);
  });

  it('names its parent’s creation as Windows records it, and no other process’s', async () => {
    const helper = speak(conptyHelperPath(), []);
    expect(await helper.line(0)).toBe(CONPTY_HELPER_GREETING);
    helper.child.stdin!.write(`1 created ${process.pid}\n2 created ${process.ppid}\n3 created\n`);
    const replies = await Promise.all([1, 2, 3].map((index) => helper.line(index)));
    const own = replies.find((reply) => reply.startsWith('1 '))!;
    const table = await listWindowsProcesses({ fresh: true });
    const created = table.find((entry) => entry.pid === process.pid)!.createdAtMs!;
    expect(own).toMatch(/^1 ok \d+$/);
    expect(Math.abs(Number(own.split(' ')[2]) - created)).toBeLessThanOrEqual(1);
    expect(replies.filter((reply) => !reply.startsWith('1 ')).sort()).toEqual([
      '2 unknown',
      '3 error usage',
    ]);
    // And through ConptyHelper, as a runtime owner asks for its roots record.
    const asked = new ConptyHelper();
    try {
      expect(await asked.created()).toBe(Number(own.split(' ')[2]));
    } finally {
      if (asked.pid !== undefined) process.kill(asked.pid);
    }
    helper.child.stdin!.end();
    expect(await helper.exited).toBe(0);
  });

  it('reads a job that kills on close, which ends it with its host', async () => {
    const host = speak(jobHost(), ['kill-on-close', conptyHelperPath()]);
    expect(await host.line(0)).toBe(CONPTY_HELPER_GREETING);
    host.child.stdin!.write(`1 job ${host.child.pid}\n`);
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
    host.child.stdin!.write(`1 job ${host.child.pid}\n`);
    // A job that allows breakaway openly keeps a child started without it.
    expect(await host.line(1)).toBe('1 ok 1 0 1');
    host.child.stdin!.end();
    expect(await host.exited).toBe(0);
  });

  it('fails closed for a caller in a job its children leave silently (libuv)', async () => {
    // This worker is a non-detached child of vitest's main process, so it
    // sits in libuv's kill-on-close job, which every child of it leaves
    // silently: a detached helper lands in a job further up, which says
    // nothing of this worker's lifetime.
    const answer = await inheritedJob();
    expect(answer === null || answer.killOnClose).toBe(true);
    // The same from a non-detached child of this worker, in this worker's
    // own libuv job, asking as inheritedJob does.
    const dir = tempDir();
    const probe = join(dir, 'probe.mjs');
    writeFileSync(
      probe,
      [
        "import { spawn } from 'node:child_process';",
        "import { createInterface } from 'node:readline';",
        "const helper = spawn(process.argv[2], [], { detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });",
        'let greeted = false;',
        "createInterface({ input: helper.stdout }).on('line', (line) => {",
        '  if (!greeted) { greeted = true; helper.stdin.write(`1 job ${process.pid}\\n`); return; }',
        '  process.stdout.write(`${line}\\n`);',
        '  helper.stdin.end();',
        '});',
      ].join('\n'),
    );
    const child = speak(process.execPath, [probe, conptyHelperPath()]);
    const reply = await child.line(0);
    expect(reply === '1 unknown' || reply.startsWith('1 ok 1 1 ')).toBe(true);
    expect(await child.exited).toBe(0);
  });

  it('reads no job for a caller in none, and fails closed for one in a job it cannot show', async () => {
    // Started with CREATE_BREAKAWAY_FROM_JOB, the host leaves every job up
    // the chain that allows it, landing in the first one that forbids
    // breaking away or in none, and its helper shares its job.
    const host = speak(jobHost(), ['outside', conptyHelperPath()]);
    const first = await Promise.race([host.line(0), host.exited.then((code) => `exit ${code}`)]);
    // Refused outright: a job this process is in forbids breaking away.
    if (first === 'exit 3') return;
    expect(first).toBe(CONPTY_HELPER_GREETING);
    host.child.stdin!.write(`1 job ${host.child.pid}\n`);
    const answer = await host.line(1);
    // Outside any job it says so; in one that kills on close, that ends its
    // caller too; in one that forbids breakaway and does not kill on close,
    // which may be one a job of its caller's fell through to, it cannot tell.
    expect(
      answer === '1 ok 0 0 0' || answer === '1 unknown' || answer.startsWith('1 ok 1 1 '),
    ).toBe(true);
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
