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
import { readPrivateJson } from '@puddle/shared/node';
import type { HostShutdownResult } from '@puddle/shared/node/host-control';
import { getEnv } from '@puddle/shared/node/platform';
import { ensureHome, resolvePaths } from '../../../src/paths.js';
import {
  DAEMON_PROCESS_FILE,
  daemonProcessSchema,
  selectedDaemonRelease,
  windowsDaemonSpawner,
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
