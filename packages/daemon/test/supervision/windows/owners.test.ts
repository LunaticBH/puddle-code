import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RuntimeLaunch, RuntimeSupervisor } from '@puddle/shared';
import { atomicPrivateJson, readPrivateJson } from '@puddle/shared/node';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import type { ConptyConsole, ConsoleInspector } from '../../../src/pty/conpty-jobs.js';
import type { ConsoleReapResult } from '../../../src/pty/console-reap.js';
import { ptyRootsFile, writePtyRoots } from '../../../src/pty/pty-roots.js';
import {
  OWNER_PROCESS_FILE,
  WindowsOwners,
  type WindowsOwnersOptions,
} from '../../../src/supervision/windows/owners.js';

/**
 * Owner management of the Windows supervisor (stage 2 plan, S2-8) with an
 * injected spawn, process table, helper, shutdown request and reap, over
 * real runtime records in a temporary home. Runs on every OS.
 */

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  killed = 0;
  unref() {}
  constructor(readonly pid: number | undefined) {
    super();
  }
  kill() {
    this.killed++;
    return true;
  }
  exit(code: number | null) {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

interface World {
  home: string;
  root: string;
  node: string;
  entry: string;
  table: WindowsProcess[];
  spawned: Array<{
    file: string;
    args: readonly string[];
    options: SpawnOptions;
    child: FakeChild;
  }>;
  shutdowns: string[];
  reaps: string[];
  log: string[];
  terminated: string[];
  alive: Set<number>;
  owners: WindowsOwners;
}

function world(options: Partial<WindowsOwnersOptions> & { refuseSpawn?: boolean } = {}): World {
  const home = mkdtempSync(join(tmpdir(), 'puddle-owners-'));
  homes.push(home);
  const root = join(home, 'bundle');
  mkdirSync(root, { recursive: true });
  const node = join(root, 'node.exe');
  const entry = join(root, 'puddler.mjs');
  writeFileSync(node, '');
  writeFileSync(entry, '');
  const made: World = {
    home,
    root,
    node,
    entry,
    table: [],
    spawned: [],
    shutdowns: [],
    reaps: [],
    log: [],
    terminated: [],
    alive: new Set(),
    owners: undefined as unknown as WindowsOwners,
  };
  let nextPid = 500;
  const helper: ConsoleInspector = {
    ready: async () => true,
    adopt: async () => null,
    classify: async (processes) => ({
      console: {
        rootCreatedAtMs: null,
        host: null,
        alive: async () => null,
        scan: async () => null,
        terminate: async (keys) => {
          made.terminated.push(...keys);
          return keys.length;
        },
        release: () => {},
      } satisfies ConptyConsole,
      processes: processes.map((entry) => ({
        ...entry,
        key: `${entry.pid}@${entry.createdAtMs}`,
        gui: false,
        consoleHost: 0,
      })),
    }),
  };
  made.owners = new WindowsOwners({
    home,
    log: (line) => made.log.push(line),
    allowedRoots: [root],
    helper,
    isAlive: (pid) => made.alive.has(pid),
    processes: async () => made.table,
    spawn: (file, args, spawnOptions) => {
      const child = new FakeChild(options.refuseSpawn ? undefined : nextPid++);
      made.spawned.push({ file, args, options: spawnOptions, child });
      setImmediate(() => {
        if (options.refuseSpawn) child.emit('error', new Error('refused'));
        else {
          made.table.push(process_(child.pid!, Date.now(), args));
          child.emit('spawn');
        }
      });
      return child as unknown as ChildProcess;
    },
    requestShutdown: async (_home, launch) => void made.shutdowns.push(launch.identity.runtime_id),
    reap: async (file): Promise<ConsoleReapResult> => {
      made.reaps.push(file);
      return { outcome: 'none', ended: 0 };
    },
    env: { PATH: made.root },
    timing: { shutdownGraceMs: 200, terminateWaitMs: 200, pollMs: 20 },
    ...options,
  });
  return made;
}

function process_(pid: number, createdAtMs: number, args: readonly string[]): WindowsProcess {
  return {
    pid,
    ppid: 1,
    name: 'node.exe',
    command: 'node',
    commandLine: `"node.exe" ${args.map((arg) => `"${arg}"`).join(' ')}`,
    createdAtMs,
  };
}

/** Records for one `windows` runtime, as the daemon's launcher will write them (S2-9). */
function runtime(
  made: World,
  overrides: { supervisor?: Partial<RuntimeSupervisor>; launch?: Partial<RuntimeLaunch> } = {},
) {
  const id = randomUUID();
  const identity = {
    runtime_id: id,
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: '1111111111',
    project_id: '2222222222',
    session_id: randomUUID(),
    canonical_worktree_path: made.home,
  };
  const directory = join(made.home, 'runtimes', id);
  // Private like the daemon's own runtime records (runtimeDirectory):
  // atomicPrivateJson refuses a group- or other-readable directory on POSIX.
  // Windows ignores the mode.
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  atomicPrivateJson(join(directory, 'launch.json'), {
    format: 1,
    identity,
    secret: randomBytes(32).toString('hex'),
    main: { file: made.node, args: [], cwd: made.home, env: {}, cols: 80, rows: 24 },
    ...overrides.launch,
  });
  atomicPrivateJson(join(directory, 'supervisor.json'), {
    format: 1,
    identity,
    kind: 'windows',
    name: `puddler-abcdef01-${id}.process`,
    domain: null,
    node_path: made.node,
    entry_path: made.entry,
    state: 'dispatched',
    ...overrides.supervisor,
  });
  return { id, directory };
}

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !check(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

describe('starting Windows owners', () => {
  it('starts a dispatched owner detached and hidden once, and records it', async () => {
    const made = world();
    const { id, directory } = runtime(made);
    const result = await made.owners.start(id);
    expect(result).toMatchObject({
      outcome: 'accepted',
      runtime: { runtime_id: id, pid: 500, state: 'running' },
    });
    const [spawned] = made.spawned;
    // The resolved paths that were checked (a temporary directory may itself resolve elsewhere).
    expect(spawned!.file).toBe(realpathSync.native(made.node));
    expect(spawned!.args).toEqual([
      realpathSync.native(made.entry),
      '--home',
      made.home,
      '--runtime',
      id,
    ]);
    expect(spawned!.options).toMatchObject({
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      cwd: made.home,
    });
    expect(spawned!.options.env).toEqual({
      PATH: made.root,
      NoDefaultCurrentDirectoryInExePath: 'puddle',
    });
    const record = readPrivateJson(join(directory, OWNER_PROCESS_FILE)) as Record<string, unknown>;
    expect(record).toMatchObject({ format: 1, pid: 500 });
    expect(record.created_at_ms).toEqual(expect.any(Number));
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'already' });
    expect(made.spawned).toHaveLength(1);
  });

  it('never restarts an owner that exited, and reaps its consoles once', async () => {
    const made = world();
    const { id, directory } = runtime(made);
    await made.owners.start(id);
    made.spawned[0]!.child.exit(3);
    await until(() => made.reaps.length === 1);
    expect(made.reaps).toEqual([ptyRootsFile(directory)]);
    expect(made.owners.list()).toEqual([
      expect.objectContaining({ runtime_id: id, state: 'exited', exit_code: 3 }),
    ]);
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'already' });
    expect(made.spawned).toHaveLength(1);
  });

  it('refuses retired, consumed, foreign-path, mismatched or other-kind runtimes before spawning', async () => {
    const made = world();
    const retired = runtime(made);
    writeFileSync(join(retired.directory, 'retired.json'), '{}');
    const consumed = runtime(made);
    writeFileSync(join(consumed.directory, 'consumed.json'), '{}');
    const elsewhere = mkdtempSync(join(tmpdir(), 'puddle-elsewhere-'));
    homes.push(elsewhere);
    const outside = join(elsewhere, 'node.exe');
    writeFileSync(outside, '');
    const foreignPath = runtime(made, { supervisor: { node_path: outside } });
    const relativePath = runtime(made, { supervisor: { entry_path: 'puddler.mjs' } });
    const mismatched = runtime(made);
    const record = readPrivateJson(join(mismatched.directory, 'launch.json')) as RuntimeLaunch;
    atomicPrivateJson(join(mismatched.directory, 'launch.json'), {
      ...record,
      identity: { ...record.identity, incarnation: randomUUID() },
    });
    const systemd = runtime(made, { supervisor: { kind: 'detached' } });
    const removed = runtime(made, { supervisor: { state: 'removed' } });
    const started = runtime(made);
    atomicPrivateJson(join(started.directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid: null,
      created_at_ms: null,
    });

    expect(await made.owners.start(retired.id)).toMatchObject({ outcome: 'already' });
    expect(await made.owners.start(consumed.id)).toMatchObject({ outcome: 'already' });
    expect(await made.owners.start(started.id)).toMatchObject({ outcome: 'already' });
    for (const refused of [foreignPath, relativePath, mismatched, systemd, removed]) {
      expect(await made.owners.start(refused.id)).toMatchObject({ outcome: 'refused' });
    }
    expect(await made.owners.start(randomUUID())).toMatchObject({
      outcome: 'refused',
      message: 'no such runtime',
    });
    expect(await made.owners.start('not-a-uuid')).toMatchObject({ outcome: 'refused' });
    expect(made.spawned).toEqual([]);
    // A refusal is not remembered as a start: the records may be fixed and asked again.
    expect(made.owners.list()).toEqual([]);
  });

  it('requires a release under <home>/bin/versions/<version> without injected roots', async () => {
    const made = world({ allowedRoots: undefined });
    const unreleased = runtime(made);
    expect(await made.owners.start(unreleased.id)).toMatchObject({
      outcome: 'refused',
      message: expect.stringMatching(/outside the allowed roots/),
    });
    const version = join(made.home, 'bin', 'versions', '1.2.3');
    mkdirSync(join(version, 'bin'), { recursive: true });
    writeFileSync(join(version, 'bin', 'node.exe'), '');
    writeFileSync(join(version, 'puddler.mjs'), '');
    // Directly in versions\ is not inside a release.
    writeFileSync(join(made.home, 'bin', 'versions', 'stray.mjs'), '');
    const stray = runtime(made, {
      supervisor: {
        node_path: join(version, 'bin', 'node.exe'),
        entry_path: join(made.home, 'bin', 'versions', 'stray.mjs'),
      },
    });
    expect(await made.owners.start(stray.id)).toMatchObject({ outcome: 'refused' });
    const released = runtime(made, {
      supervisor: {
        node_path: join(version, 'bin', 'node.exe'),
        entry_path: join(version, 'puddler.mjs'),
      },
    });
    expect(await made.owners.start(released.id)).toMatchObject({ outcome: 'accepted' });
  });

  it('runs the resolved executable that was checked, not the path through a link', async () => {
    const made = world();
    // A junction on Windows (no privilege needed), a directory link elsewhere.
    const link = join(made.home, 'bundle-link');
    symlinkSync(made.root, link, 'junction');
    const { id } = runtime(made, {
      supervisor: { node_path: join(link, 'node.exe'), entry_path: join(link, 'puddler.mjs') },
    });
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'accepted' });
    const [spawned] = made.spawned;
    expect(spawned!.file).toBe(realpathSync.native(made.node));
    expect(spawned!.args[0]).toBe(realpathSync.native(made.entry));
  });

  it('forgets a start whose record could not be written, spawning nothing', async () => {
    let failures = 1;
    const made = world({
      writeRecord: (file, value) => {
        if (failures-- > 0) throw new Error('disk full');
        atomicPrivateJson(file, value);
      },
    });
    const { id, directory } = runtime(made);
    expect(await made.owners.start(id)).toEqual({
      outcome: 'refused',
      message: 'could not record the start',
    });
    expect(made.spawned).toEqual([]);
    expect(made.owners.list()).toEqual([]);
    expect(existsSync(join(directory, OWNER_PROCESS_FILE))).toBe(false);
    // Nothing runs: a stop has nothing to wait for, and the start may be asked again.
    expect(await made.owners.stop(id)).toEqual({ outcome: 'already' });
    expect(made.shutdowns).toEqual([]);
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'accepted' });
    expect(made.spawned).toHaveLength(1);
  });

  it('records a refused spawn so the runtime is never started again', async () => {
    const made = world({ refuseSpawn: true });
    const { id, directory } = runtime(made);
    expect(await made.owners.start(id)).toMatchObject({
      outcome: 'refused',
      message: expect.stringMatching(/spawn failed/),
    });
    expect(existsSync(join(directory, OWNER_PROCESS_FILE))).toBe(true);
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'already' });
  });

  it('refuses every start once closing', async () => {
    const made = world();
    const { id } = runtime(made);
    await made.owners.close();
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'refused' });
    expect(made.spawned).toEqual([]);
  });
});

describe('stopping Windows owners', () => {
  it('asks the owner to shut down, waits for its exit and its reap', async () => {
    const made = world();
    const { id } = runtime(made);
    await made.owners.start(id);
    const child = made.spawned[0]!.child;
    const stopping = made.owners.stop(id);
    await until(() => made.shutdowns.length === 1);
    expect(made.owners.list()[0]!.state).toBe('stopping');
    child.exit(0);
    expect(await stopping).toMatchObject({
      outcome: 'accepted',
      runtime: { state: 'exited', exit_code: 0 },
    });
    expect(child.killed).toBe(0);
    expect(made.reaps).toHaveLength(1);
    // Idempotent once exited.
    expect(await made.owners.stop(id)).toMatchObject({ outcome: 'already' });
    expect(made.shutdowns).toHaveLength(1);
  });

  it('ends an owner by handle when it does not stop within the grace', async () => {
    const made = world();
    const { id } = runtime(made);
    await made.owners.start(id);
    const child = made.spawned[0]!.child;
    child.kill = () => {
      child.killed++;
      setImmediate(() => child.exit(1));
      return true;
    };
    expect(await made.owners.stop(id)).toMatchObject({ outcome: 'accepted' });
    expect(child.killed).toBe(1);
  });

  it('reports an owner that will not exit, and keeps it running for another stop', async () => {
    const made = world();
    const { id } = runtime(made);
    await made.owners.start(id);
    expect(await made.owners.stop(id)).toMatchObject({
      outcome: 'refused',
      message: 'owner did not exit',
      runtime: { state: 'running' },
    });
  });

  it('cancels a start that has not spawned yet', async () => {
    const made = world();
    const { id } = runtime(made);
    const starting = made.owners.start(id);
    const stopping = made.owners.stop(id);
    expect(await starting).toMatchObject({ outcome: 'refused', message: /cancelled/ });
    expect(await stopping).toMatchObject({ outcome: 'accepted', runtime: { state: 'exited' } });
    expect(made.spawned).toEqual([]);
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'already' });
  });

  it('answers `already` for a runtime it never started', async () => {
    const made = world();
    expect(await made.owners.stop(randomUUID())).toEqual({ outcome: 'already' });
  });

  it('refuses to stop an owner recorded for a runtime it does not track', async () => {
    const made = world();
    // Recorded by an earlier supervisor, whose supervisor.json no longer reads.
    const { id, directory } = runtime(made);
    atomicPrivateJson(join(directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid: 920,
      created_at_ms: 1_700_000_000_020,
    });
    writeFileSync(join(directory, 'supervisor.json'), '{');
    await made.owners.adopt();
    expect(made.owners.list()).toEqual([]);
    expect(await made.owners.stop(id)).toMatchObject({ outcome: 'refused' });
    // A retired runtime has nothing left to stop.
    writeFileSync(join(directory, 'retired.json'), '{}');
    expect(await made.owners.stop(id)).toEqual({ outcome: 'already' });
    expect(made.shutdowns).toEqual([]);
  });

  it('refuses a stop while the consoles are not reaped, and reaps again on the next one', async () => {
    const outcomes: ConsoleReapResult['outcome'][] = ['unavailable', 'incomplete'];
    const made = world({
      reap: async (file) => {
        made.reaps.push(file);
        return { outcome: outcomes.shift() ?? 'reaped', ended: 0 };
      },
    });
    const { id } = runtime(made);
    await made.owners.start(id);
    const stopping = made.owners.stop(id);
    await until(() => made.shutdowns.length === 1);
    made.spawned[0]!.child.exit(0);
    // The reap at exit was unavailable and the stop's own retry incomplete.
    expect(await stopping).toMatchObject({
      outcome: 'refused',
      message: 'consoles not reaped (incomplete)',
      runtime: { state: 'exited' },
    });
    expect(made.reaps).toHaveLength(2);
    // The next stop reaps again and only then answers that nothing is left.
    expect(await made.owners.stop(id)).toMatchObject({
      outcome: 'already',
      runtime: { state: 'exited' },
    });
    expect(made.reaps).toHaveLength(3);
    expect(await made.owners.stop(id)).toMatchObject({ outcome: 'already' });
    expect(made.reaps).toHaveLength(3);
    expect(made.shutdowns).toHaveLength(1);
  });

  it('answers `accepted` once a retried reap finishes within the same stop', async () => {
    const outcomes: ConsoleReapResult['outcome'][] = ['unavailable'];
    const made = world({
      reap: async (file) => {
        made.reaps.push(file);
        if (outcomes.length === 0) return { outcome: 'reaped', ended: 1 };
        throw new Error(`helper ${outcomes.shift()}`);
      },
    });
    const { id } = runtime(made);
    await made.owners.start(id);
    const stopping = made.owners.stop(id);
    await until(() => made.shutdowns.length === 1);
    made.spawned[0]!.child.exit(0);
    expect(await stopping).toMatchObject({ outcome: 'accepted', runtime: { state: 'exited' } });
    expect(made.reaps).toHaveLength(2);
  });
});

describe('re-adopting Windows owners', () => {
  function recorded(made: World, pid: number, createdAtMs: number, commandId?: string) {
    const { id, directory } = runtime(made);
    atomicPrivateJson(join(directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid,
      created_at_ms: createdAtMs,
    });
    made.table.push(
      process_(pid, createdAtMs, [made.entry, '--home', made.home, '--runtime', commandId ?? id]),
    );
    return { id, directory };
  }

  it('re-adopts a live owner, holds it, and ends it by the hold when it will not stop', async () => {
    const made = world();
    const { id, directory } = recorded(made, 900, 1_700_000_000_000);
    writePtyRoots(ptyRootsFile(directory), { pid: 900, createdAtMs: 1_700_000_000_000 }, []);
    made.alive.add(900);
    await made.owners.adopt();
    expect(made.owners.list()).toEqual([
      { runtime_id: id, pid: 900, created_at_ms: 1_700_000_000_000, state: 'running' },
    ]);
    const stopping = made.owners.stop(id);
    await until(() => made.terminated.length === 1);
    expect(made.terminated).toEqual(['900@1700000000000']);
    expect(made.shutdowns).toEqual([id]);
    made.alive.delete(900);
    expect(await stopping).toMatchObject({ outcome: 'accepted', runtime: { state: 'exited' } });
    expect(made.reaps).toEqual([ptyRootsFile(directory)]);
  });

  it('notices a re-adopted owner exiting and reaps it, without restarting it', async () => {
    const made = world();
    const { id } = recorded(made, 901, 1_700_000_000_001);
    made.alive.add(901);
    await made.owners.adopt();
    made.alive.delete(901);
    await until(() => made.reaps.length === 1);
    expect(made.owners.list()[0]).toMatchObject({ state: 'exited', exit_code: null });
    expect(await made.owners.start(id)).toMatchObject({ outcome: 'already' });
    expect(made.spawned).toEqual([]);
  });

  it('reaps a recorded owner that died while no supervisor ran, even when its pid is reused', async () => {
    const made = world();
    const gone = runtime(made);
    atomicPrivateJson(join(gone.directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid: 902,
      created_at_ms: 1_700_000_000_002,
    });
    const reused = recorded(made, 903, 1_700_000_000_003);
    made.table[made.table.length - 1] = {
      ...made.table[made.table.length - 1]!,
      createdAtMs: 1_800_000_000_000,
    };
    await made.owners.adopt();
    await until(() => made.reaps.length === 2);
    expect(made.owners.list().map((owner) => owner.state)).toEqual(['exited', 'exited']);
    expect(made.terminated).toEqual([]);
    expect(reused.id).not.toBe(gone.id);
  });

  it('leaves alone an owner whose process does not name it, and refuses to stop it', async () => {
    const made = world();
    const { id } = recorded(made, 904, 1_700_000_000_004, randomUUID());
    const disagreeing = recorded(made, 905, 1_700_000_000_005);
    writePtyRoots(
      ptyRootsFile(disagreeing.directory),
      { pid: 905, createdAtMs: 1_600_000_000_000 },
      [],
    );
    await made.owners.adopt();
    expect(made.owners.list()).toEqual([]);
    expect(await made.owners.stop(id)).toMatchObject({ outcome: 'refused' });
    expect(await made.owners.stop(disagreeing.id)).toMatchObject({ outcome: 'refused' });
    expect(made.shutdowns).toEqual([]);
    expect(made.reaps).toEqual([]);
  });

  it('re-adopts an owner it started while the record still said dispatching', async () => {
    const made = world();
    const { id, directory } = runtime(made, { supervisor: { state: 'dispatching' } });
    atomicPrivateJson(join(directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid: 910,
      created_at_ms: 1_700_000_000_010,
    });
    made.table.push(
      process_(910, 1_700_000_000_010, [made.entry, '--home', made.home, '--runtime', id]),
    );
    made.alive.add(910);
    await made.owners.adopt();
    expect(made.owners.list()).toEqual([
      { runtime_id: id, pid: 910, created_at_ms: 1_700_000_000_010, state: 'running' },
    ]);
    const stopping = made.owners.stop(id);
    await until(() => made.shutdowns.length === 1);
    made.alive.delete(910);
    expect(await stopping).toMatchObject({ outcome: 'accepted', runtime: { state: 'exited' } });
    expect(made.reaps).toEqual([ptyRootsFile(directory)]);
  });

  it('ends a re-adopted owner the helper did not hold at adoption through a fresh ask', async () => {
    const made = world();
    const { id } = recorded(made, 911, 1_700_000_000_011);
    let silent = true;
    const classified: Array<{ pid: number; createdAtMs: number | null }> = [];
    let released = 0;
    made.owners = new WindowsOwners({
      home: made.home,
      log: (line) => made.log.push(line),
      allowedRoots: [made.root],
      isAlive: (pid) => made.alive.has(pid),
      processes: async () => made.table,
      requestShutdown: async (_home, launch) =>
        void made.shutdowns.push(launch.identity.runtime_id),
      reap: async (file) => {
        made.reaps.push(file);
        return { outcome: 'none', ended: 0 };
      },
      helper: {
        ready: async () => true,
        adopt: async () => null,
        classify: async (processes) => {
          classified.push(...processes);
          if (silent) return null;
          return {
            console: {
              rootCreatedAtMs: null,
              host: null,
              alive: async () => null,
              scan: async () => null,
              terminate: async (keys) => {
                made.terminated.push(...keys);
                made.table = made.table.filter((entry) => entry.pid !== 911);
                return keys.length;
              },
              release: () => void released++,
            },
            processes: processes.map((entry) => ({
              ...entry,
              key: `${entry.pid}@${entry.createdAtMs}`,
              gui: false,
              consoleHost: 0,
            })),
          };
        },
      },
      timing: { shutdownGraceMs: 100, terminateWaitMs: 500, pollMs: 20 },
    });
    await made.owners.adopt();
    expect(made.owners.list()[0]).toMatchObject({ runtime_id: id, state: 'running' });
    silent = false;
    expect(await made.owners.stop(id)).toMatchObject({
      outcome: 'accepted',
      runtime: { state: 'exited' },
    });
    expect(made.shutdowns).toEqual([id]);
    expect(classified.at(-1)).toEqual({ pid: 911, createdAtMs: 1_700_000_000_011 });
    expect(made.terminated).toEqual(['911@1700000000011']);
    expect(released).toBe(1);
  });

  it('skips retired and other-kind records', async () => {
    const made = world();
    const retired = recorded(made, 906, 1);
    writeFileSync(join(retired.directory, 'retired.json'), '{}');
    const detached = runtime(made, { supervisor: { kind: 'detached' } });
    atomicPrivateJson(join(detached.directory, OWNER_PROCESS_FILE), {
      format: 1,
      pid: 908,
      created_at_ms: 3,
    });
    await made.owners.adopt();
    expect(made.owners.list()).toEqual([]);
    expect(made.reaps).toEqual([]);
  });
});
