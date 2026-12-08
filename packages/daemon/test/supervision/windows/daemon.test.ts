import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { atomicPrivateJson, readPrivateJson } from '@puddle/shared/node';
import type { HostShutdownResult } from '@puddle/shared/node/host-control';
import {
  WindowsSelectorError,
  getEnv,
  type WindowsProcess,
  type WindowsSelectorFailure,
} from '@puddle/shared/node/platform';
import { ensureHome, resolvePaths } from '../../../src/paths.js';
import {
  DAEMON_PROCESS_FILE,
  daemonCommand,
  daemonProcessSchema,
  selectedDaemonRelease,
  windowsDaemonAdopter,
  windowsDaemonSpawner,
  type DaemonProcess,
} from '../../../src/supervision/windows/daemon.js';
import { connectorManagerPresent } from '../../../src/supervision/windows/connector.js';
import { ServiceRefusal } from '../../../src/supervision/windows/service.js';

/**
 * How the resident Windows supervisor finds and stops `puddled` (stage 4
 * plan, S4-7): PUDDLE_HOME must be an absolute drive path on Windows (every
 * OS, by injected platform), the release comes from `bin\current` and must
 * lie inside `bin\versions`, the child gets an absolute PUDDLE_HOME and no
 * agent session variables, and a stop asks over host control until the
 * daemon can take it. The release and spawn cases build junctions, so they
 * run on Windows only; nothing is started (the spawn is a stand-in).
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe('the daemon home on Windows', () => {
  it('refuses a home that is not an absolute drive path before creating it, and leaves POSIX as it was', () => {
    for (const home of ['puddle', '\\puddle', 'C:puddle', '\\\\.\\C:\\p', '\\\\srv\\share\\p']) {
      expect(() => ensureHome(resolvePaths(home), 'win32'), home).toThrow(/absolute drive path/);
      expect(existsSync(home), home).toBe(false);
    }
    // POSIX keeps its behaviour: the path layout itself takes any home.
    expect(resolvePaths('relative/home').home).toBe('relative/home');
    const posix = mkdtempSync(join(tmpdir(), 'puddle-posix-home-'));
    homes.push(posix);
    if (process.platform !== 'win32')
      expect(() => ensureHome(resolvePaths(posix), 'linux')).not.toThrow();
  });

  it('takes a missing remote pipe for no other connector', async () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-connector-absent-'));
    homes.push(home);
    expect(await connectorManagerPresent(home)).toBe(false);
  });

  it('takes a remote pipe whose name cannot be made for another connector, without throwing', async () => {
    // A home that is a file: the pipe's name cannot be made from it.
    const dir = mkdtempSync(join(tmpdir(), 'puddle-connector-unnamed-'));
    homes.push(dir);
    const home = join(dir, 'not-a-home');
    writeFileSync(home, '');
    await expect(connectorManagerPresent(home)).resolves.toBe(true);
  });

  it('retries a selector met half-way through a change only on an automatic restart', () => {
    const refusal = (code: WindowsSelectorFailure) => {
      try {
        selectedDaemonRelease('C:\\puddle', () => {
          throw new WindowsSelectorError(code, `bin\\current: ${code}`);
        });
      } catch (error) {
        expect(error).toBeInstanceOf(ServiceRefusal);
        const { transient, restartable } = error as ServiceRefusal;
        return { transient, restartable };
      }
      throw new Error('not refused');
    };
    expect(refusal('unavailable')).toEqual({ transient: true, restartable: true });
    expect(refusal('absent')).toEqual({ transient: false, restartable: true });
    expect(refusal('invalid')).toEqual({ transient: false, restartable: true });
    expect(refusal('legacy')).toEqual({ transient: false, restartable: false });
  });

  it('recognises only the command line the supervisor starts a daemon with', () => {
    const versions = 'C:\\h\\bin\\versions';
    const line = (commandLine: string | null) => daemonCommand({ commandLine }, versions);
    expect(
      line(
        '"C:\\h\\bin\\versions\\1.0~a\\bin\\node.exe" C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs',
      ),
    ).toEqual({
      node: 'C:\\h\\bin\\versions\\1.0~a\\bin\\node.exe',
      entry: 'C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs',
      generation: '1.0~a',
    });
    expect(
      line(
        '"C:\\h\\bin\\versions\\1.0~a\\bin\\node.exe" "C:\\H\\Bin\\versions\\1.0~a\\Daemon\\Puddled.mjs"',
      ),
    ).toMatchObject({ generation: '1.0~a' });
    for (const other of [
      null,
      // Arguments after the entry: not the supervisor's form (an update worker, say).
      'C:\\n\\node.exe C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs --start-daemon',
      // Another home's release.
      'C:\\n\\node.exe C:\\other\\bin\\versions\\1.0~a\\daemon\\puddled.mjs',
      // Not directly in a generation.
      'C:\\n\\node.exe C:\\h\\bin\\versions\\daemon\\puddled.mjs',
      'C:\\n\\node.exe C:\\h\\bin\\versions\\1.0~a\\x\\daemon\\puddled.mjs',
      // Another entry, or another programme.
      'C:\\n\\node.exe C:\\h\\bin\\versions\\1.0~a\\daemon\\connector.mjs',
      'C:\\n\\pwsh.exe C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs',
      // A relative entry, an unclosed quote, an escaped quote.
      'C:\\n\\node.exe daemon\\puddled.mjs',
      '"C:\\n\\node.exe C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs',
      'C:\\n\\node.exe "C:\\h\\bin\\versions\\1.0~a\\daemon\\puddled.mjs\\"',
    ])
      expect(line(other), String(other)).toBeNull();
    expect(daemonCommand({ commandLine: 'C:\\n\\node.exe C:\\h\\x.mjs' }, null)).toBeNull();
  });
});

describe.runIf(process.platform === 'win32')('the supervised daemon release on Windows', () => {
  /** A home with one generation and `bin\current` selecting it. */
  function installed(files = ['bin\\node.exe', 'daemon\\puddled.mjs']) {
    const home = mkdtempSync(join(tmpdir(), 'puddle-supervised-release-'));
    homes.push(home);
    const generation = join(home, 'bin', 'versions', '0.0.1~abc123');
    for (const file of files) {
      mkdirSync(join(generation, file, '..'), { recursive: true });
      writeFileSync(join(generation, file), '');
    }
    symlinkSync(generation, join(home, 'bin', 'current'), 'junction');
    return { home, generation };
  }

  it('resolves node.exe and puddled.mjs from bin\\current', () => {
    const { home } = installed();
    const release = selectedDaemonRelease(home);
    expect(release.generation).toBe('0.0.1~abc123');
    expect(release.node).toMatch(/\\bin\\versions\\0\.0\.1~abc123\\bin\\node\.exe$/);
    expect(release.entry).toMatch(/\\bin\\versions\\0\.0\.1~abc123\\daemon\\puddled\.mjs$/);
  });

  it('refuses no selection, a missing executable and one that leads outside bin\\versions', () => {
    const empty = mkdtempSync(join(tmpdir(), 'puddle-supervised-release-'));
    homes.push(empty);
    expect(() => selectedDaemonRelease(empty)).toThrow(ServiceRefusal);
    const missing = installed(['bin\\node.exe']);
    expect(() => selectedDaemonRelease(missing.home)).toThrow(/puddled\.mjs is missing/);
    const outside = installed(['bin\\node.exe']);
    const elsewhere = mkdtempSync(join(tmpdir(), 'puddle-elsewhere-'));
    homes.push(elsewhere);
    mkdirSync(join(outside.generation, 'daemon'));
    symlinkSync(elsewhere, join(outside.generation, 'daemon', 'puddled.mjs'), 'junction');
    expect(() => selectedDaemonRelease(outside.home)).toThrow(/does not lie inside/);
  });

  /** A stand-in child the spawner can wait for. */
  function fakeChild(pid: number) {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    Object.assign(child, { pid, exitCode: null, signalCode: null, kill: () => true });
    setImmediate(() => child.emit('spawn'));
    return child;
  }

  it('starts puddled with an absolute PUDDLE_HOME and records it while it runs', async () => {
    const { home } = installed();
    mkdirSync(join(home, 'logs'));
    const calls: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    let child!: ChildProcess & EventEmitter;
    const spawn = windowsDaemonSpawner({
      home,
      log: () => {},
      env: { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', Path: 'C:\\Windows' },
      processes: async () => [],
      output: () => openSync(join(home, 'logs', 'out.log'), 'a'),
      spawn: (file, args, options) => {
        calls.push({ file, args, env: options.env! });
        child = fakeChild(4321);
        return child;
      },
    });
    const started = await spawn();
    expect(started.pid).toBe(4321);
    expect(calls[0]!.file).toMatch(/0\.0\.1~abc123\\bin\\node\.exe$/);
    expect(calls[0]!.args[0]).toMatch(/0\.0\.1~abc123\\daemon\\puddled\.mjs$/);
    expect(getEnv(calls[0]!.env, 'PUDDLE_HOME', 'win32')).toBe(home);
    expect(getEnv(calls[0]!.env, 'CLAUDECODE', 'win32')).toBeUndefined();
    expect(getEnv(calls[0]!.env, 'CLAUDE_CODE_ENTRYPOINT', 'win32')).toBeUndefined();
    expect(daemonProcessSchema.parse(readPrivateJson(join(home, DAEMON_PROCESS_FILE)))).toEqual({
      format: 1,
      pid: 4321,
      created_at_ms: null,
      generation: '0.0.1~abc123',
      node_path: expect.stringMatching(/node\.exe$/),
      entry_path: expect.stringMatching(/puddled\.mjs$/),
    });
    child.emit('exit', 0);
    expect(await started.exited).toBe(0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(existsSync(join(home, DAEMON_PROCESS_FILE))).toBe(false);
  });

  it('takes no error after spawn for an exit, and keeps listening for errors', async () => {
    const { home } = installed();
    mkdirSync(join(home, 'logs'));
    const log: string[] = [];
    let child!: ChildProcess & EventEmitter;
    const spawn = windowsDaemonSpawner({
      home,
      log: (line) => log.push(line),
      env: {},
      processes: async () => [],
      output: () => openSync(join(home, 'logs', 'out.log'), 'a'),
      spawn: () => (child = fakeChild(4322)),
    });
    const started = await spawn();
    let settled: number | null | undefined;
    void started.exited.then((code) => (settled = code));
    // A failed kill after 'spawn': the process still runs.
    child.emit('error', new Error('kill EPERM'));
    child.emit('error', new Error('kill EPERM again'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBeUndefined();
    expect(existsSync(join(home, DAEMON_PROCESS_FILE))).toBe(true);
    expect(log).toEqual(['puddled (pid 4322): kill EPERM', 'puddled (pid 4322): kill EPERM again']);
    child.emit('exit', 3);
    expect(await started.exited).toBe(3);
  });

  it('removes the record only while it names the daemon that exited, and logs a failed removal', async () => {
    const { home } = installed();
    mkdirSync(join(home, 'logs'));
    const log: string[] = [];
    const children: Array<ChildProcess & EventEmitter> = [];
    let removal: Error | null = null;
    const spawn = windowsDaemonSpawner({
      home,
      log: (line) => log.push(line),
      env: {},
      processes: async () => [],
      output: () => openSync(join(home, 'logs', 'out.log'), 'a'),
      spawn: () => {
        const child = fakeChild(5000 + children.length);
        children.push(child);
        return child;
      },
      removeRecord: (file) => {
        if (removal) throw removal;
        rmSync(file, { force: true });
      },
    });
    const record = join(home, DAEMON_PROCESS_FILE);
    // Another daemon's record replaced this one's: this one's exit leaves it.
    const first = await spawn();
    const other: DaemonProcess = {
      format: 1,
      pid: 6000,
      created_at_ms: 1234,
      generation: '0.0.1~abc123',
      node_path: 'C:\\n\\node.exe',
      entry_path: 'C:\\n\\puddled.mjs',
    };
    atomicPrivateJson(record, other);
    children[0]!.emit('exit', 75);
    expect(await first.exited).toBe(75);
    expect(daemonProcessSchema.parse(readPrivateJson(record))).toEqual(other);
    // A removal Windows refuses (a scanner holding the file) is logged, never thrown.
    const second = await spawn();
    removal = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    children[1]!.emit('exit', 1);
    expect(await second.exited).toBe(1);
    expect(log.at(-1)).toMatch(/could not remove daemon-process\.json: EBUSY/);
  });

  it('adopts the recorded daemon while the table shows its creation, and follows it to its exit', async () => {
    const { home } = installed();
    const record: DaemonProcess = {
      format: 1,
      pid: 4400,
      created_at_ms: 1_700_000_000_000,
      generation: '0.0.1~abc123',
      node_path: 'C:\\n\\node.exe',
      entry_path: 'C:\\n\\puddled.mjs',
    };
    atomicPrivateJson(join(home, DAEMON_PROCESS_FILE), record);
    const entry = (pid: number, createdAtMs: number, commandLine: string | null = null) =>
      ({
        pid,
        ppid: 1,
        name: 'node.exe',
        command: 'node',
        commandLine,
        createdAtMs,
      }) as WindowsProcess;
    let table: WindowsProcess[] = [entry(4400, 1_700_000_000_000)];
    const terminated: number[] = [];
    const asked: string[] = [];
    const adopt = windowsDaemonAdopter({
      home,
      log: () => {},
      processes: async () => table,
      pollMs: 1,
      terminate: (pid) => terminated.push(pid),
      shutdown: async (target) => {
        asked.push(target);
        return 'stopping';
      },
    });
    const adopted = await adopt();
    expect(adopted).toMatchObject({ pid: 4400, createdAtMs: 1_700_000_000_000 });
    await adopted!.requestStop(Date.now() + 1000);
    expect(asked).toEqual([home]);
    // Ended by its pid only while the table shows that creation.
    await adopted!.kill();
    expect(terminated).toEqual([4400]);
    table = [entry(4400, 1_800_000_000_000)];
    expect(await adopted!.exited).toBeNull();
    await adopted!.kill();
    expect(terminated).toEqual([4400]);
    // Its exit removed the record, which named it.
    expect(existsSync(join(home, DAEMON_PROCESS_FILE))).toBe(false);
  });

  it('adopts the one daemon running from this home, refuses several, and finds none in a clean table', async () => {
    const { home, generation } = installed();
    const node = join(generation, 'bin', 'node.exe');
    const entryPath = join(generation, 'daemon', 'puddled.mjs');
    const daemon = (pid: number) =>
      ({
        pid,
        ppid: 1,
        name: 'node.exe',
        command: 'node',
        commandLine: `"${node}" ${entryPath}`,
        createdAtMs: pid * 1000,
      }) as WindowsProcess;
    // A stale record: its pid now names another process.
    atomicPrivateJson(join(home, DAEMON_PROCESS_FILE), {
      format: 1,
      pid: 7001,
      created_at_ms: 1,
      generation: '0.0.1~abc123',
      node_path: node,
      entry_path: entryPath,
    } satisfies DaemonProcess);
    let table: WindowsProcess[] = [daemon(7001), daemon(7002)];
    const adopt = windowsDaemonAdopter({
      home,
      log: () => {},
      processes: async () => table,
      pollMs: 60_000,
    });
    await expect(adopt()).rejects.toThrow(/2 puddled processes run from this home's releases/);
    table = [{ ...daemon(7001), commandLine: 'C:\\other.exe' }, daemon(7002)];
    const adopted = await adopt();
    expect(adopted).toMatchObject({ pid: 7002, createdAtMs: 7_002_000 });
    // The adopted daemon is recorded.
    expect(
      daemonProcessSchema.parse(readPrivateJson(join(home, DAEMON_PROCESS_FILE))),
    ).toMatchObject({ pid: 7002, created_at_ms: 7_002_000, generation: '0.0.1~abc123' });
    table = [{ ...daemon(7001), commandLine: 'C:\\other.exe' }];
    rmSync(join(home, DAEMON_PROCESS_FILE));
    expect(await adopt()).toBeNull();
  });

  it('refuses a start transiently while the process table cannot be read', async () => {
    const { home } = installed();
    const adopt = windowsDaemonAdopter({
      home,
      log: () => {},
      processes: async () => {
        throw new Error('worker timed out');
      },
    });
    const refusal = await adopt().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ServiceRefusal);
    expect(refusal).toMatchObject({ transient: true, message: /worker timed out/ });
  });

  it('asks again while the daemon cannot take a shutdown, and stops asking at the deadline', async () => {
    const { home } = installed();
    mkdirSync(join(home, 'logs'));
    const answers: HostShutdownResult[] = ['absent', 'unavailable', 'stopping'];
    const asked: HostShutdownResult[] = [];
    let at = 0;
    const spawn = windowsDaemonSpawner({
      home,
      log: () => {},
      env: {},
      processes: async () => [],
      output: () => openSync(join(home, 'logs', 'out.log'), 'a'),
      spawn: () => fakeChild(99),
      askAgainMs: 1,
      now: () => at,
      shutdown: async () => {
        const answer = answers.shift() ?? 'unavailable';
        asked.push(answer);
        return answer;
      },
    });
    const started = await spawn();
    await started.requestStop(1000);
    expect(asked).toEqual(['absent', 'unavailable', 'stopping']);
    // A daemon that never becomes ready: asked until the deadline, then left to the handle.
    asked.length = 0;
    at = 999;
    await started.requestStop(1000);
    expect(asked).toEqual(['unavailable']);
  });
});
