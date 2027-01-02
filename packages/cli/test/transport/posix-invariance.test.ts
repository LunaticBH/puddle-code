import type { SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

/**
 * Every byte a POSIX host or a POSIX client's ssh receives from the CLI,
 * pinned (docs/engineering/host/windows-native.md, decision 1): Windows support may add commands for
 * Windows hosts, never change one a POSIX host already gets. The call sites
 * are driven for real against a recording transport (helpers/recording-
 * transport.ts) answering as a healthy POSIX host would, once as a Linux and
 * once as a macOS host, and the two must agree. SshTransport, openTunnel and
 * scp are driven through a recorded `spawn`. Linux is the reference: the
 * snapshot is written there and must read the same on every client.
 *
 * Normalisation is a reviewed allowlist: temporary paths, random UUIDs, the
 * port a tunnel picks, the bundled host-control helper's hash and size
 * (pinned by its own tests), the uid in a launchd domain, and, for
 * `puddle remote`, which builds its own transport, the ControlMaster options
 * a Windows client never sends.
 */

interface Spawned {
  file: string;
  args: string[];
  stdin: string;
}
const spawned = vi.hoisted(() => [] as Spawned[]);
const host = vi.hoisted(() => ({
  answer: (_command: string): { code: number; stdout?: string } => ({ code: 0 }),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { PassThrough: Pipe } = await import('node:stream');
  const { createServer: listen } = await import('node:net');
  const { EventEmitter: Emitter } = await import('node:events');
  const spawn = (file: string, args: string[], options: SpawnOptions = {}) => {
    const entry = { file, args: [...args], stdin: '' };
    spawned.push(entry);
    const child = Object.assign(new Emitter(), {
      stdin: new Pipe(),
      stdout: new Pipe(),
      stderr: new Pipe(),
      exitCode: null as number | null,
      killed: false,
      kill: () => {
        if (!child.killed) {
          child.killed = true;
          finish(null);
        }
        return true;
      },
      unref: () => {},
    });
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      child.exitCode = code;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => {
        child.emit('exit', code, null);
        child.emit('close', code, null);
      });
    };
    const forward = args.indexOf('-L');
    if (args.includes('-N') && forward !== -1) {
      // A forward carries traffic once something listens on its local end.
      const port = Number(args[forward + 1]!.split(':')[0]);
      const server = listen().listen(port, '127.0.0.1');
      const close = () => server.close();
      child.once('exit', close);
      return child;
    }
    child.stdin.on('data', (chunk: Buffer) => (entry.stdin += chunk.toString('latin1')));
    if (args.includes('-T')) {
      child.stdin.resume();
      return child; // a control channel stays open until it is closed
    }
    const piped = Array.isArray(options.stdio) && options.stdio[0] === 'pipe';
    const respond = () => {
      const answer = host.answer(args.at(-1) ?? '');
      if (answer.stdout) child.stdout.write(answer.stdout);
      finish(answer.code);
    };
    if (piped) {
      child.stdin.on('finish', respond);
      child.stdin.resume();
    } else setImmediate(respond);
    return child;
  };
  return { ...actual, spawn };
});

import { inspectHost, openControlChannel } from '../../src/lib/auth/control-channel.js';
import { hostControlHelper } from '../../src/lib/auth/host-control-helper.js';
import { runRemote } from '../../src/cli/remote.js';
import { AttachedDaemon } from '../../src/lib/connection/attached-daemon.js';
import { readDaemonPort } from '../../src/lib/connection/daemon-client.js';
import { detachedNohupWasReaped } from '../../src/lib/connection/frontend.js';
import { RemoteAccessControl } from '../../src/lib/host/remote-access.js';
import {
  installedVersion,
  installHostComponent,
  readInstallScript,
  runHostInstaller,
} from '../../src/lib/installation/bootstrap.js';
import {
  inspectHostRemoval,
  selectedHostCapabilities,
} from '../../src/lib/installation/host/helper.js';
import { hasPersistentHostInstallation } from '../../src/lib/installation/host/presence.js';
import {
  applyHostPurge,
  countHostPurgeHistory,
  inspectHostPurge,
  prepareHostPurge,
} from '../../src/lib/installation/host/purge.js';
import { finishHostRemoval, prepareHostRemoval } from '../../src/lib/installation/host/remove.js';
import { restoreInstalledDaemon } from '../../src/lib/installation/host/restore.js';
import {
  startInstalledDaemon,
  startInstalledDaemonForInspection,
} from '../../src/lib/installation/host/start.js';
import { removeDaemon, sweepDirtyWorktrees } from '../../src/lib/installation/remove-daemon.js';
import { showLogs } from '../../src/lib/logs.js';
import { hostPaths } from '../../src/lib/paths.js';
import { SshTransport } from '../../src/lib/transport/ssh.js';
import { openCallbackForward, openTunnel } from '../../src/lib/transport/tunnel.js';
import {
  RecordingTransport,
  type RecordedOperation,
  type ScriptedReply,
} from '../helpers/recording-transport.js';

const REMOVAL_ID = '11111111-1111-4111-8111-111111111111';
const PURGE_ID = '22222222-2222-4222-8222-222222222222';
const FINGERPRINT = 'a'.repeat(64);
const PROFILE = '0123456789';
const SNAPSHOT = './__snapshots__/posix-commands.json';

const saved = { home: process.env.PUDDLE_HOME, repo: process.env.PUDDLE_REPO };
let directory: string;
let clientHome: string;
let tarball: string;
let helper: Buffer;
let helperHash: string;
const servers: Server[] = [];

beforeAll(() => {
  directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-posix-invariance-')));
  clientHome = join(directory, '.puddle');
  process.env.PUDDLE_HOME = clientHome;
  process.env.PUDDLE_REPO = 'acme/puddle';
  // Written with forward slashes, as a POSIX client would: the name a tarball
  // is delivered under is what follows its last '/'.
  tarball = join(directory, 'puddled-v1.2.3-linux-x64.tar.gz').replaceAll('\\', '/');
  writeFileSync(tarball, 'archive');
  writeFileSync(`${tarball}.sha256`, 'sums');
  // The bundle the helper stage uploads (pnpm build writes it).
  helper = readFileSync(fileURLToPath(new URL('../../dist/host-control.mjs', import.meta.url)));
  helperHash = createHash('sha256').update(helper).digest('hex');
});

afterAll(() => {
  for (const server of servers) server.close();
  for (const [name, value] of [
    ['PUDDLE_HOME', saved.home],
    ['PUDDLE_REPO', saved.repo],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(directory, { recursive: true, force: true });
});

/** Fixed identities named, then every other UUID (random attempts and leases) made one. */
function clean(text: string, ports = false): string {
  const cleaned = text
    .replaceAll(resolve(tarball), '<tarball>')
    .replaceAll(tarball, '<tarball>')
    .replaceAll(clientHome, '<client-home>')
    .replaceAll(directory, '<temp>')
    .replaceAll(helperHash, '<helper-sha256>')
    .replaceAll(`size !== ${helper.length}`, 'size !== <helper-bytes>')
    .replaceAll(`maxOutputLength:${helper.length}`, 'maxOutputLength:<helper-bytes>')
    .replaceAll(REMOVAL_ID, '<removal-id>')
    .replaceAll(PURGE_ID, '<purge-id>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>');
  if (!ports) return cleaned;
  // The callback forward keeps its port on both ends; a tunnel picks its local one.
  return cleaned
    .replace(/\b(\d{2,5}):127\.0\.0\.1:\1\b/g, '<port>:127.0.0.1:<port>')
    .replace(/\b\d{2,5}:127\.0\.0\.1:/g, '<port>:127.0.0.1:');
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/** Stdin a step sent, by name when it is the installer or the helper. */
function stdinName(latin1: string): string {
  const bytes = Buffer.from(latin1, 'latin1');
  const script = readInstallScript();
  if (bytes.equals(Buffer.from(script))) return '<install.sh>';
  if (bytes.equals(gzipSync(script, { level: 9 }))) return '<install.sh, gzip>';
  if (bytes.equals(gzipSync(helper, { level: 9 }))) return '<host-control helper, gzip>';
  return digest(bytes);
}

function cleanRecorded(entries: RecordedOperation[]): unknown[] {
  return entries.map((entry) =>
    Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, clean(String(value))])),
  );
}

/** `-o Control…` and `-o BatchMode=yes`: only a client with ControlMaster sends them. */
function withoutControlMaster(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-o' && /^(Control(Master|Path|Persist)|BatchMode)=/.test(args[i + 1] ?? '')) {
      i += 1;
      continue;
    }
    out.push(args[i]!);
  }
  return out;
}

/**
 * The local ssh or scp programme. A Windows client resolves a bare `ssh` or
 * `scp` through PATH to its absolute `.exe` (`transport/spawn.ts`) before
 * spawning it. That path names a programme on this machine and never
 * reaches the host, so it is pinned by name.
 */
function clientProgram(file: string): string {
  if (process.platform !== 'win32') return file;
  const name = win32.basename(file).replace(/\.exe$/i, '');
  return win32.isAbsolute(file) && (name === 'ssh' || name === 'scp') ? name : file;
}

function cleanSpawned(entries: Spawned[], clientNeutral: boolean, ports: boolean): unknown[] {
  return entries.map(({ file, args, stdin }) => ({
    file: clientProgram(file),
    args: (clientNeutral ? withoutControlMaster(args) : args).map((arg) => clean(arg, ports)),
    ...(stdin === '' ? {} : { stdin: stdinName(stdin) }),
  }));
}

const capabilities = JSON.stringify({
  format: 1,
  version: '1.2.3',
  application: { major: 28, minor: 46 },
  remote: 5,
  runtime: { major: 1, minor: 3 },
  supported_runtime_majors: [1],
});

/** Per-step answers a healthy POSIX host gives. */
interface HostState {
  version: 'current' | 'legacy' | 'absent';
  gzip: boolean;
  helperCached: boolean;
  removal: string;
  purge: string;
  persistent: boolean;
  /** A host release's fork counter in its FORK_CAPABILITIES.json, for a step gated on it. */
  fork?: number;
}

function posixHost(state: HostState) {
  return (command: string): ScriptedReply => {
    const answer = (stdout: string, code = 0) => ({ code, stdout });
    if (command.includes('bin/runtime-current/VERSION')) return { code: 3 };
    if (command.includes('/VERSION'))
      return state.version === 'current' ? answer('1.2.3\n') : { code: 3 };
    if (command.startsWith('readlink '))
      return state.version === 'legacy' ? answer('versions/1.2.3\n') : { code: 1 };
    if (command.startsWith('command -v gzip')) return { code: state.gzip ? 0 : 1 };
    if (command.includes(' -e ') && command.includes('process.exit(3)'))
      return { code: state.helperCached ? 0 : 3 };
    if (command.includes('FORK_CAPABILITIES.json') && command.includes('head -c 32769'))
      return state.fork === undefined
        ? { code: 3 }
        : answer(
            JSON.stringify({
              format: 1,
              version: '1.2.3',
              database: { upstream: 56, fork: 20 },
              protocol: { fork: state.fork },
            }),
          );
    if (command.includes('head -c 32769')) return answer(capabilities);
    if (command.includes('--inspect-removal-result')) return answer('{}');
    if (command.includes('--inspect-removal')) return answer(state.removal);
    if (command.includes('--prepare-removal'))
      return answer(JSON.stringify({ id: REMOVAL_ID, fingerprint: FINGERPRINT, owners: [] }));
    if (command.includes('--count-purge-history'))
      return answer('{"profiles":1,"conversations":2,"archived_chats":3,"partial":false}');
    if (command.includes('--inspect-purge')) return answer(state.purge);
    if (command.includes('--prepare-purge')) return answer(state.purge);
    if (command.includes('connector.mjs --version'))
      return answer(
        'puddle-connector 1.2.3 cockpit controls 2 delete registration 1 maintenance grants 1',
      );
    if (command.includes('connector.mjs --inspect'))
      return answer(
        JSON.stringify({
          configured: false,
          enabled: false,
          connected: false,
          supervisor: null,
          devices: [],
        }),
      );
    if (command.includes('connector.mjs --admin'))
      return answer(JSON.stringify({ enabled: true, connected: false, devices: [] }));
    if (command.includes(' --inspect')) return answer('{"t":"error","code":"unavailable"}');
    if (command.includes('HOST_CAPABILITIES.json ] ||')) return { code: state.persistent ? 0 : 3 };
    if (command.includes('installation/removal/services.json ]')) return { code: 3 };
    if (command.startsWith('kill -0 ')) return { code: 1 };
    if (command.startsWith('tail -n 20 ')) return answer('puddled: listening\n');
    if (command.startsWith('readFile ')) {
      if (command.endsWith('/supervisor')) return answer('nohup\n');
      if (command.endsWith('/puddled.pid')) return answer('4242\n');
      if (command.endsWith('/runtime.json')) return answer('{"port":7999}');
      return { code: 1 };
    }
    if (command.includes('exec "${PUDDLE_HOME:-$HOME/.puddle}"/bin/current/puddled'))
      return { code: 1, stderr: 'puddled exited' };
    return { code: 0 };
  };
}

const DEFAULT_STATE: HostState = {
  version: 'current',
  gzip: true,
  helperCached: true,
  removal: '{"state":"none"}',
  purge: 'null',
  persistent: true,
};

/** Every transport call site a POSIX host sees, as one recording per step. */
async function recordCallSites(hostPlatform: 'linux' | 'darwin') {
  const steps: Record<string, unknown[]> = {};
  const step = async (
    name: string,
    run: (transport: RecordingTransport) => Promise<unknown>,
    overrides: Partial<HostState> = {},
    kind: 'ssh' | 'local' = 'ssh',
    prepare?: (transport: RecordingTransport) => Promise<unknown>,
  ) => {
    const transport = new RecordingTransport(
      kind,
      hostPlatform,
      posixHost({ ...DEFAULT_STATE, ...overrides }),
    );
    const script = readInstallScript();
    transport.name('<install.sh>', script);
    transport.name('<install.sh, gzip>', gzipSync(script, { level: 9 }));
    transport.name('<host-control helper, gzip>', gzipSync(helper, { level: 9 }));
    await prepare?.(transport);
    transport.recorded.length = 0;
    let outcome = 'resolved';
    try {
      await run(transport);
    } catch (error) {
      outcome = `rejected: ${(error as { code?: string }).code ?? (error as Error).message}`;
    }
    steps[name] = [...cleanRecorded(transport.recorded), { outcome: clean(outcome) }];
  };
  const staged = (transport: RecordingTransport) => hostControlHelper(transport);

  await step('installedVersion daemon', (t) => installedVersion(t));
  await step('installedVersion daemon, legacy selector', (t) => installedVersion(t), {
    version: 'legacy',
  });
  await step('installedVersion runtime', (t) => installedVersion(t, 'runtime'));
  await step('install daemon from a tarball, gzip', (t) =>
    installHostComponent(t, 'daemon', { tarball, version: '1.2.3' }),
  );
  await step(
    'install runtime from a tarball, no gzip',
    (t) => installHostComponent(t, 'runtime', { tarball, version: '1.2.3' }),
    { gzip: false },
  );
  await step(
    'install daemon from a tarball, local',
    (t) => installHostComponent(t, 'daemon', { tarball, version: '1.2.3' }),
    {},
    'local',
  );
  await step('runHostInstaller stage-only', (t) =>
    runHostInstaller(t, ['--version', '1.2.3', '--component', 'daemon', '--stage-only']),
  );
  await step('presence', (t) => hasPersistentHostInstallation(t));
  await step('start the selected daemon', (t) => startInstalledDaemon(t, 0));
  await step('start the selected daemon for inspection', (t) =>
    startInstalledDaemonForInspection(t, 0),
  );
  await step('helper capabilities', (t) => selectedHostCapabilities(t));
  await step('helper removal status', (t) => inspectHostRemoval(t));
  await step('prepare removal', (t) => prepareHostRemoval(t));
  await step('prepare removal, continuing', (t) => prepareHostRemoval(t), {
    removal: JSON.stringify({ state: 'removing', id: REMOVAL_ID }),
  });
  await step('finish removal', (t) =>
    finishHostRemoval(t, { id: REMOVAL_ID, fingerprint: FINGERPRINT, disposition: 'retain' }),
  );
  const purge = {
    id: PURGE_ID,
    phase: 'ready',
    fingerprint: FINGERPRINT,
    worktrees: [],
    attempt_id: null,
  };
  await step('inspect purge', (t) => inspectHostPurge(t));
  // Declared for fork 87: the purge review's conversation counts, one new helper action.
  await step('count purge history', (t) => countHostPurgeHistory(t), { fork: 87 });
  await step('prepare purge', (t) => prepareHostPurge(t, PURGE_ID), {
    purge: JSON.stringify(purge),
  });
  await step(
    'apply purge',
    (t) => applyHostPurge(t, purge as Parameters<typeof applyHostPurge>[1]),
    { purge: JSON.stringify(purge) },
  );
  await step('restore, nothing recorded', (t) => restoreInstalledDaemon(t));
  await step('restore a removed host', (t) => restoreInstalledDaemon(t), {
    removal: JSON.stringify({ state: 'removed', id: REMOVAL_ID }),
  });
  await step('restore, resuming', (t) => restoreInstalledDaemon(t), {
    removal: JSON.stringify({ state: 'restoring', id: REMOVAL_ID }),
  });
  await step('helper stage, upload', (t) => hostControlHelper(t), { helperCached: false });
  await step('helper stage, cached', (t) => hostControlHelper(t));
  await step(
    'control channel',
    async (t) => {
      const channel = await openControlChannel(t);
      channel.on('error', () => {});
      channel.destroy();
    },
    {},
    'ssh',
    staged,
  );
  await step('inspect host', (t) => inspectHost(t), {}, 'ssh', staged);
  await step('daemon port', (t) => readDaemonPort(t));
  await step('remote access status', (t) => new RemoteAccessControl(t).status(PROFILE));
  await step('remote access reset', (t) =>
    new RemoteAccessControl(t).request({ t: 'reset' }, () => true, PROFILE),
  );
  await step('session log', (t) => showLogs(t, { session: 's1', write: () => {} }));
  await step('session log --follow', (t) =>
    showLogs(t, { session: 's1', term: 'shell', follow: true, write: () => {} }),
  );
  await step('daemon log', (t) => showLogs(t, { write: () => {} }));
  await step('daemon log --follow', (t) => showLogs(t, { follow: true, write: () => {} }));
  await step('sweep worktrees', (t) => sweepDirtyWorktrees(t));
  await step('legacy remove', (t) => removeDaemon(t, { purge: false }), { persistent: false });
  await step('legacy remove --purge', (t) => removeDaemon(t, { purge: true }), {
    persistent: false,
  });
  await step('legacy remove, refused on a persistent host', (t) =>
    removeDaemon(t, { purge: false }),
  );
  await step('nohup reaped check', (t) => detachedNohupWasReaped(t));
  await step(
    'attached daemon, exits while starting',
    (t) => new AttachedDaemon(t as unknown as SshTransport).start(),
    {},
    'ssh',
    staged,
  );
  await step('attached daemon, stop', async (t) => {
    const lease = new AttachedDaemon(t as unknown as SshTransport);
    // The state a started lease holds (its own start needs a live host).
    Object.assign(lease as object, {
      command: { result: Promise.resolve({ code: 0, stdout: '', stderr: '' }), terminate() {} },
      commandExited: false,
      pid: 4242,
      leasePidPath: `${hostPaths.home}/attached-${REMOVAL_ID}.pid`,
    });
    await lease.stop();
  });
  return steps;
}

/** What SshTransport, its forwards and `puddle remote` spawn for a POSIX client. */
async function recordSpawns(platform: 'linux' | 'darwin') {
  const steps: Record<string, unknown[]> = {};
  const step = async (
    name: string,
    run: () => Promise<unknown>,
    { clientNeutral = false, ports = false } = {},
  ) => {
    spawned.length = 0;
    try {
      await run();
    } catch {
      // The recorded argv is the point; outcomes are pinned above.
    }
    steps[name] = cleanSpawned(spawned, clientNeutral, ports);
  };
  host.answer = posixHost(DEFAULT_STATE);
  const ssh = new SshTransport('alice@devbox', { platform });
  await step('open', () => ssh.open());
  await step('isAlive', () => ssh.isAlive());
  await step('cancelForward', () => ssh.cancelForward(4100, 4200));
  await step('exec', () => ssh.exec(`test -f ${hostPaths.current}/daemon/connector.mjs`));
  await step('exec with stdin', () => ssh.exec('sh -s', { stdin: 'exit 0\n' }));
  await step('readFile', () => ssh.readFile(hostPaths.supervisor));
  await step('copyTo', () => ssh.copyTo(tarball, '.puddle/cache/puddled.tar.gz'));
  await step('runAttached', () => ssh.runAttached('exec puddled').result);
  await step('openChannel', async () => {
    const channel = ssh.openChannel('helper --channel');
    channel.on('error', () => {});
    channel.destroy();
  });
  await step(
    'openTunnel',
    async () => {
      const tunnel = await openTunnel(ssh, 7434, { ready: async () => true });
      await tunnel.close();
    },
    { ports: true },
  );
  await step(
    'openCallbackForward',
    async () => {
      const free = createServer().listen(0, '127.0.0.1');
      servers.push(free);
      await new Promise((done) => free.once('listening', done));
      const port = (free.address() as { port: number }).port;
      await new Promise((done) => free.close(done));
      const close = await openCallbackForward(ssh, port);
      await close?.();
    },
    { ports: true },
  );
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    await step(
      'puddle remote devices',
      () =>
        runRemote({
          cmd: 'remote',
          action: 'devices',
          host: 'alice@devbox',
          profile: PROFILE,
          foreground: false,
        }),
      { clientNeutral: true },
    );
  } finally {
    write.mockRestore();
  }
  return steps;
}

it('sends a POSIX host exactly the commands it always received', async () => {
  const linux = await recordCallSites('linux');
  // A macOS host receives the same commands: none of these call sites branch on it.
  expect(await recordCallSites('darwin')).toEqual(linux);
  const spawnsLinux = await recordSpawns('linux');
  expect(await recordSpawns('darwin')).toEqual(spawnsLinux);
  await expect(
    `${JSON.stringify({ 'transport call sites': linux, 'ssh client': spawnsLinux }, null, 2)}\n`,
  ).toMatchFileSnapshot(SNAPSHOT);
}, 60_000);

it('pins the installers byte for byte', async () => {
  const sha = (path: string) =>
    createHash('sha256')
      .update(readFileSync(fileURLToPath(new URL(path, import.meta.url))))
      .digest('hex');
  await expect(
    `${JSON.stringify(
      {
        'scripts/install.sh': sha('../../../../scripts/install.sh'),
        'scripts/install-cli.sh': sha('../../../../scripts/install-cli.sh'),
      },
      null,
      2,
    )}\n`,
  ).toMatchFileSnapshot('./__snapshots__/posix-installers.json');
});
