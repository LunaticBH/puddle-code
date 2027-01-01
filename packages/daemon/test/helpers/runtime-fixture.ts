import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { puddlangEntryPoints } from '../../../../scripts/lib/puddlang-build.mjs';
import { afterAll, afterEach, beforeAll } from 'vitest';
import {
  runtimeLaunchSchema,
  huddleOwnerLaunchSchema,
  runtimeStateSchema,
  type RuntimeCommand,
  type RuntimeLaunch,
  type RuntimeState,
} from '@puddle/shared';
import { atomicPrivateJson, ipcPath } from '@puddle/shared/node';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { HostMemoryLedger } from '../../src/runtime/resources/host/ledger.js';
import { reserveRuntimeLaunchMemory } from '../../src/runtime/resources/host/bootstrap.js';
import {
  acquireRuntimeController,
  readRuntimeJson,
  runtimeDirectory,
} from '../../src/runtime/ownership/storage.js';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
export let bundleDir: string;
export const children: ChildProcess[] = [];
const homes: string[] = [];
let retainBundle = false;
/** Native job cleanup must establish absence before removing its executable tree. */
export function retainRuntimeHome(home: string): void {
  retainBundle = true;
  const index = homes.indexOf(home);
  if (index !== -1) homes.splice(index, 1);
  for (const [directory, ownerHome] of socketDirectories) {
    if (ownerHome === home) socketDirectories.delete(directory);
  }
}
export const clients: RuntimeClient[] = [];
export const controllers: ReturnType<typeof acquireRuntimeController>[] = [];
const socketDirectories = new Map<string, string>();

beforeAll(async () => {
  // Stage like a host release outside privacy-sensitive checkout directories.
  // launchd must not need Desktop/Documents access to read the test executable.
  bundleDir = mkdtempSync(
    join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'puddle-runtime-bundle-'),
  );
  const require = createRequire(join(packageRoot, 'package.json'));
  const copy = (from: string, to: string) => {
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true, dereference: true });
  };
  for (const name of ['node-pty', 'better-sqlite3']) {
    const root = dirname(require.resolve(`${name}/package.json`));
    const target = join(bundleDir, 'node_modules', name);
    copy(join(root, 'lib'), join(target, 'lib'));
    copy(join(root, 'package.json'), join(target, 'package.json'));
    for (const directory of ['build/Release', `prebuilds/${process.platform}-${process.arch}`]) {
      if (existsSync(join(root, directory))) copy(join(root, directory), join(target, directory));
    }
  }
  const nativeRequire = createRequire(require.resolve('better-sqlite3/package.json'));
  for (const name of ['bindings', 'file-uri-to-path']) {
    copy(
      dirname(nativeRequire.resolve(`${name}/package.json`)),
      join(bundleDir, 'node_modules', name),
    );
  }
  await build({
    entryPoints: {
      puddler: join(packageRoot, 'src/runtime/index.ts'),
      controller: join(packageRoot, 'test/helpers/runtime-controller.ts'),
      'provider-owner': join(packageRoot, 'test/helpers/runtime-provider-owner.ts'),
      'fake-codex': join(packageRoot, 'test/helpers/runtime-codex.ts'),
      'daemon-owner': join(packageRoot, 'test/helpers/runtime-daemon.ts'),
      'memory-owner': join(packageRoot, 'test/helpers/runtime-memory-owner.ts'),
      // The resident Windows supervisor (S2-8), allowed to start this bundle's owners.
      supervisor: join(packageRoot, 'test/helpers/windows-supervisor-entry.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    external: ['node-pty', 'better-sqlite3'],
    platform: 'node',
    format: 'esm',
    alias: {
      '@puddle/shared/node/host-control': fileURLToPath(
        new URL('../../../shared/src/node/host-control.ts', import.meta.url),
      ),
      '@puddle/shared/node/platform': fileURLToPath(
        new URL('../../../shared/src/node/platform.ts', import.meta.url),
      ),
      '@puddle/shared/node': fileURLToPath(
        new URL('../../../shared/src/node/security.ts', import.meta.url),
      ),
      '@puddle/shared': fileURLToPath(new URL('../../../shared/src/index.ts', import.meta.url)),
    },
    define: { __PUDDLER_VERSION__: JSON.stringify('runtime-test') },
    plugins: conptyHelperFixture(),
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({ type: 'module' }));
  await build({
    entryPoints: puddlangEntryPoints(join(packageRoot, '../..')),
    outdir: bundleDir,
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    alias: {
      '@puddle/shared': fileURLToPath(new URL('../../../shared/src/index.ts', import.meta.url)),
    },
  });
});
/**
 * Windows: the bundled owners start the test run's compiled ConPTY helper
 * (test/helpers/conpty-helper.global.ts). A release finds it in `bin\` beside
 * its modules (src/pty/conpty-helper-path.ts), which this bundle has not, and
 * production code reads no environment variable for it, so the bundle's copy
 * of that module is given the path instead. Off Windows the bundle is built
 * as before.
 */
function conptyHelperFixture(): Plugin[] {
  const helper = process.env.PUDDLE_TEST_CONPTY_HELPER;
  if (process.platform !== 'win32' || !helper) return [];
  return [
    {
      name: 'puddle-test-conpty-helper',
      setup(build) {
        build.onLoad({ filter: /[\\/]pty[\\/]conpty-helper-path\.ts$/ }, (args) => {
          const source = readFileSync(args.path, 'utf8');
          const unset = 'let override: string | null = null;';
          if (!source.includes(unset)) throw new Error(`${args.path} no longer has ${unset}`);
          return {
            contents: source.replace(
              unset,
              `let override: string | null = ${JSON.stringify(helper)};`,
            ),
            loader: 'ts',
          };
        });
      },
    },
  ];
}

afterAll(() => {
  if (!retainBundle) rmSync(bundleDir, { recursive: true, force: true });
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) await stopFixtureProcess(child);
  }
  for (const controller of controllers.splice(0)) controller.release();
  for (const home of homes.splice(0)) {
    try {
      rmSync(home, { recursive: true, force: true });
    } catch (error) {
      // An in-process owner keeps its runtime memory claim open until this
      // worker exits, and Windows cannot delete an open file. The test run's
      // guard removes the run's temporary directory, and this home in it.
      if (process.platform !== 'win32') throw error;
    }
  }
  // Windows pipes live in no directory of their own (`\\.\pipe` is shared).
  if (process.platform !== 'win32') {
    for (const directory of socketDirectories.keys())
      rmSync(directory, { recursive: true, force: true });
  }
  socketDirectories.clear();
});

/** What each launched fixture process is, so Windows can stop it gracefully. */
const fixtureProcesses = new WeakMap<ChildProcess, { home: string; id: string; entry: string }>();

/**
 * Stop a fixture process gracefully and wait for its exit. POSIX sends
 * SIGTERM, as before. On Windows a signal terminates the process outright,
 * so a runtime owner is asked over its proven pipe with the launch secret
 * (runtime `shutdown`), the test daemon gets a `stop` line on its stdin, and
 * only what does not exit in time is terminated.
 */
export async function stopFixtureProcess(child: ChildProcess): Promise<void> {
  const exited = once(child, 'exit');
  if (process.platform !== 'win32') {
    child.kill('SIGTERM');
    await exited;
    return;
  }
  const fixture = fixtureProcesses.get(child);
  try {
    if (fixture?.entry === 'daemon-owner.mjs') child.stdin?.end('stop\n');
    else if (fixture && fixture.entry !== 'controller.mjs') {
      const raw = readRuntimeJson(join(runtimeDirectory(fixture.home, fixture.id), 'launch.json'));
      await RuntimeClient.requestShutdown(fixture.home, runtimeLaunchSchema.parse(raw));
    } else child.kill();
  } catch {
    child.kill();
  }
  const timer = setTimeout(() => child.kill(), 15_000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

/** The fixture's main command: `/bin/sh` on POSIX, as before, and `node.exe` on Windows. */
export function fixtureCommand(home: string, platform = process.platform): RuntimeCommand {
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    const system = join(root, 'System32');
    return {
      file: process.execPath,
      args: ['-i'],
      cwd: home,
      env: {
        USERPROFILE: home,
        SystemRoot: root,
        PATH: `${dirname(process.execPath)};${system}`,
      },
      cols: 80,
      rows: 24,
    };
  }
  return {
    file: '/bin/sh',
    args: [],
    cwd: home,
    env: { HOME: home, PATH: '/usr/bin:/bin', PS1: 'runtime> ' },
    cols: 80,
    rows: 24,
  };
}

/**
 * A line typed into the fixture's main command (fixtureCommand, and the
 * runtime-test provider adapters): `/bin/sh` on POSIX, as before, and Node's
 * REPL on Windows, ended by Enter. Each Windows line prints its marker by
 * concatenation, so that the REPL's echo of the line never contains it.
 */
export function fixtureLine(posix: string, windows: string): string {
  return process.platform === 'win32' ? `${windows}\r` : posix;
}

export function environment(home: string): NodeJS.ProcessEnv {
  // Deliberately do not inherit the coding agent's orchestration variables.
  return { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
}
export function launchOwner(home: string, id: string, entry = 'puddler.mjs', path?: string) {
  if (entry !== 'daemon-owner.mjs' && entry !== 'controller.mjs') admitFixtureOwner(home, id);
  socketDirectories.set(dirname(ipcPath(home, `runtime:${id}`)), home);
  const child = spawn(process.execPath, [join(bundleDir, entry), '--home', home, '--runtime', id], {
    env: { ...environment(home), ...(path ? { PATH: path } : {}) },
    // On Windows the test daemon stops on a `stop` line, not on SIGTERM.
    stdio: [
      process.platform === 'win32' && entry === 'daemon-owner.mjs' ? 'pipe' : 'ignore',
      'pipe',
      'pipe',
    ],
    detached: true,
    windowsHide: true,
  });
  fixtureProcesses.set(child, { home, id, entry });
  children.push(child);
  let errors = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  return { child, errors: () => errors };
}

/** Existing owners can briefly hold the zero-wait ledger during fixture admission. */
export async function launchOwnerWhenAvailable(home: string, id: string, entry = 'puddler.mjs') {
  const deadline = performance.now() + 2000;
  for (;;) {
    try {
      return launchOwner(home, id, entry);
    } catch (error) {
      // This refusal occurs in admission, before spawn; never retry an uncertain
      // dispatch or a child failure. Yield so existing owners can finish writes.
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || performance.now() >= deadline)
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** Match production admission after each fixture finishes customising its launch intent. */
export function admitFixtureOwner(home: string, id: string): void {
  const directory = runtimeDirectory(home, id);
  if (existsSync(join(directory, 'retired.json')) || existsSync(join(directory, 'consumed.json')))
    return;
  const raw = readRuntimeJson(join(directory, 'launch.json'));
  const launch =
    typeof raw === 'object' && raw !== null && 'role' in raw && raw.role === 'huddle'
      ? huddleOwnerLaunchSchema.parse(raw)
      : runtimeLaunchSchema.parse(raw);
  const ledger = HostMemoryLedger.openExisting(home);
  if (!ledger) throw new Error('Fixture controller did not initialise runtime memory');
  let admitted: boolean;
  try {
    admitted = ledger.readGrant(launch.identity) !== null;
  } finally {
    ledger.close();
  }
  if (!admitted)
    reserveRuntimeLaunchMemory(home, launch.identity, Buffer.byteLength(JSON.stringify(launch)));
}
export function prepare(provider?: 'interactive' | 'headless', options: { bootId?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-runtime-host-'));
  homes.push(home);
  const controller = acquireRuntimeController(home);
  controllers.push(controller);
  const launch: RuntimeLaunch = {
    format: 1,
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      session_id: randomUUID(),
      canonical_worktree_path: home,
    },
    secret: randomBytes(32).toString('hex'),
    main: fixtureCommand(home),
    ...(options.bootId ? { boot_id: options.bootId } : {}),
    ...(provider
      ? {
          provider: {
            id: 'runtime-test',
            config_dir: home,
            mode: provider,
            skip_permissions: false,
          },
        }
      : {}),
  };
  const directory = runtimeDirectory(home, launch.identity.runtime_id);
  atomicPrivateJson(join(directory, 'launch.json'), launch);
  socketDirectories.set(dirname(ipcPath(home, `runtime:${launch.identity.runtime_id}`)), home);
  return { home, launch, controller, directory };
}
export async function setup(
  provider?: 'interactive' | 'headless',
  options: { bootId?: string } = {},
) {
  const { home, launch, controller, directory } = prepare(provider, options);
  const owner = launchOwner(
    home,
    launch.identity.runtime_id,
    provider ? 'provider-owner.mjs' : 'puddler.mjs',
  );
  await waitForOwner(owner, directory);
  const client = await RuntimeClient.open(home, launch, controller.record);
  clients.push(client);
  return { home, launch, controller, client, directory, owner };
}
export async function waitForOwner(
  owner: { child: ChildProcess; errors: () => string },
  directory: string,
) {
  const deadline = Date.now() + 15_000;
  while (true) {
    try {
      const state = runtimeStateSchema.parse(readRuntimeJson(join(directory, 'state.json')));
      if (state.state === 'running') break;
    } catch {
      /* Wait for the isolated runtime's initial state. */
    }
    if (owner.child.exitCode !== null || Date.now() > deadline)
      throw new Error(`Runtime did not start: ${owner.errors()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
export function terminal(state: RuntimeState | null) {
  const term = state?.terminals.find((item) => item.term === 'agent');
  if (!term) throw new Error('Runtime omitted main terminal');
  return term;
}
export async function waitForSnapshot(
  client: RuntimeClient,
  generation: string,
  expected: string,
): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await client.request({
      t: 'snapshot',
      term: 'agent',
      generation,
    });
    if (response.t === 'snapshot' && response.data.includes(expected)) return response.data;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Terminal did not contain ${expected}`);
}
