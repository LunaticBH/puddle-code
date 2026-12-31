import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

/**
 * Every command `startSelectedDaemon` sends a POSIX service manager, pinned
 * byte for byte (docs/engineering/host/windows-native.md, decision 1), with the real supervision
 * helpers: the manager probe, the definition digest, the stop proof, the
 * selected-executable check, the idle launchd unload and the systemd
 * start-limit reset. posix-invariance.test.ts beside it pins the dispatch
 * alone. Here only what is not a manager command is replaced (claims, the
 * install lock, the ledger, huddles, the supervisor marker and the plist
 * file read); the manager answers through the injected runner, as a stopped
 * systemd unit (once with its start limit hit) and an idle loaded launchd
 * job. Nothing is started. Linux is the reference.
 */

const HOME = '/home/alice/.puddle';
const RELEASE = `${HOME}/bin/versions/1.2.3~ABC123`;
const PLIST = '/Users/alice/Library/LaunchAgents/dev.puddle.puddled.plist';
const marker = vi.hoisted(() => ({ kind: 'systemd' }));

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  realpathSync: (path: string) => {
    if (/[\\/]bin[\\/]current$/.test(String(path)))
      return '/home/alice/.puddle/bin/versions/1.2.3~ABC123';
    throw new Error(`unexpected realpath ${path}`);
  },
}));
// The plist is read as a file, not through the manager: answer that read only.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (path: unknown, ...rest: unknown[]) => {
      if (path !== '/Users/alice/Library/LaunchAgents/dev.puddle.puddled.plist')
        return (actual.open as (...args: unknown[]) => unknown)(path, ...rest);
      const bytes = Buffer.from('<plist>dev.puddle.puddled</plist>\n');
      return {
        stat: async () => ({
          isFile: () => true,
          uid: process.getuid?.(),
          mode: 0o100644,
          size: bytes.length,
        }),
        read: async (buffer: Buffer, offset: number) => {
          bytes.copy(buffer, offset);
          return { bytesRead: bytes.length, buffer };
        },
        close: async () => {},
      };
    },
  };
});
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node/host-control')>()),
  updateWorkerExecutables: (_home: string, release: string) => ({ release_path: release }),
  requireNoHostRemoval: () => {},
  readHostUpdateLedger: () => ({ current: null }),
}));
vi.mock('../../../src/security/claims.js', () => ({
  acquireHostClaim: () => ({ release: () => {} }),
}));
vi.mock('../../../src/host/installation/lock.js', () => ({
  acquireInstallationLock: () => ({ descriptor: 3, release: () => {} }),
}));
vi.mock('../../../src/host/startup/huddles.js', () => ({
  inspectStartupHuddles: async () => {},
}));
vi.mock('../../../src/host/supervision/marker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/supervision/marker.js')>()),
  readSupervisorMarker: async () => marker.kind,
}));

import { startSelectedDaemon } from '../../../src/host/startup/daemon.js';
import type {
  CompilationCommand,
  CompilationCommandResult,
} from '../../../src/compilation/process.js';

type Reply = Pick<CompilationCommandResult, 'exitCode' | 'stdout'>;
const ok = (stdout = ''): Reply => ({ exitCode: 0, stdout });

/** A stopped systemd unit; `limited` starts it with its start limit hit, until reset-failed. */
function systemdManager(limited: boolean) {
  const unit = new Map([
    ['Id', 'puddled.service'],
    ['LoadState', 'loaded'],
    ['ActiveState', limited ? 'failed' : 'inactive'],
    ['SubState', limited ? 'failed' : 'dead'],
    ['MainPID', '0'],
    ['NeedDaemonReload', 'no'],
    ['Result', limited ? 'start-limit-hit' : 'success'],
  ]);
  const executable = join(HOME, 'bin/current/puddled');
  return (args: string[]): Reply => {
    const [, verb, ...rest] = args;
    if (verb === 'show' && rest[0] === '--property=Version') return ok('Version=255\n');
    if (verb === 'show' && rest[0] === '--property=ExecStart')
      return ok(`{ path=${executable} ; argv[]=${executable} }\n`);
    if (verb === 'show') {
      const keys = rest[0]!.slice('--property='.length).split(',');
      return ok(keys.map((key) => `${key}=${unit.get(key)}`).join('\n') + '\n');
    }
    if (verb === 'cat') return ok('[Service]\nExecStart=puddled\n');
    if (verb === 'reset-failed') {
      unit.set('ActiveState', 'inactive');
      unit.set('SubState', 'dead');
      unit.set('Result', 'success');
      return ok();
    }
    if (verb === 'start') return ok();
    throw new Error(`unexpected systemctl ${args.join(' ')}`);
  };
}

/** An idle launchd job: loaded with no process, until bootout unloads it. */
function launchdManager() {
  let loaded = true;
  const program = join(HOME, 'bin/current/puddled');
  return (file: string, args: string[]): Reply => {
    if (file === '/usr/bin/plutil')
      return ok(JSON.stringify({ Label: 'dev.puddle.puddled', ProgramArguments: [program] }));
    const [verb] = args;
    if (verb === 'print-disabled') return ok();
    if (verb === 'print') return loaded ? ok() : { exitCode: 113, stdout: '' };
    if (verb === 'managername') return ok('Aqua\n');
    if (verb === 'manageruid') return ok('501\n');
    if (verb === 'list') return ok('PID\tStatus\tLabel\n-\t0\tdev.puddle.puddled\n');
    if (verb === 'bootout') {
      loaded = false;
      return ok();
    }
    if (verb === 'bootstrap') return ok();
    throw new Error(`unexpected launchctl ${args.join(' ')}`);
  };
}

it('sends a POSIX manager the same commands from probe to start', async () => {
  const started: Record<string, unknown> = {};
  const scenarios = [
    ['systemd', 'linux', () => systemdManager(false)],
    ['systemd-start-limit-hit', 'linux', () => systemdManager(true)],
    ['launchd-idle', 'darwin', () => launchdManager()],
  ] as const;
  for (const [name, platform, makeManager] of scenarios) {
    marker.kind = platform === 'linux' ? 'systemd' : 'launchd';
    const manager = makeManager();
    const commands: CompilationCommand[] = [];
    await startSelectedDaemon(HOME, RELEASE, {
      platform,
      uid: 501,
      definitionPath: PLIST,
      run: async (command) => {
        commands.push(command);
        const reply =
          platform === 'linux'
            ? (manager as ReturnType<typeof systemdManager>)(command.args)
            : (manager as ReturnType<typeof launchdManager>)(command.file, command.args);
        return { ...reply, stderr: '' };
      },
    });
    started[name] = commands;
  }
  await expect(`${JSON.stringify(started, null, 2)}\n`).toMatchFileSnapshot(
    './__snapshots__/posix-start-supervision.json',
  );
});
