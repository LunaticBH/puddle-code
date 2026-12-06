import { existsSync, mkdtempSync } from 'node:fs';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runtimeLaunchSchema, type RuntimeLaunch } from '@puddle/shared';
import { ipcPath, listenPrivate } from '@puddle/shared/node';
import { isPidAlive, listWindowsProcesses, supervisorRequest } from '@puddle/shared/node/platform';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { ptyRootsFile } from '../../../src/pty/pty-roots.js';
import { prepare, terminal } from '../../helpers/runtime-fixture.js';
import {
  marked,
  role,
  stopMarked,
  survivors,
  waitUntil,
  withRoles,
  writeTreeAgent,
  type TreeAgent,
} from '../../helpers/process-trees.js';
import {
  ask,
  awaitRecordedOwner,
  forceKill,
  recordWindowsRuntime,
  removeJobHost,
  startSupervisor,
  stopSupervisors,
  supervisorLog,
  waitForExit,
  waitForSupervisor,
} from '../../helpers/windows-supervisor-fixture.js';

/**
 * The resident Windows supervisor against real processes (stage 2 plan,
 * S2-8), in temporary homes, with no daemon, scheduled task or WMI: the
 * runtime fixture's bundled supervisor starts the bundle's real `puddler`
 * for a launch whose main terminal is the process-tree agent
 * (process-trees.ts), which leaves processes on its console and others that
 * left it (a GUI programme, a detached process, a Start-Process child).
 */
describe.skipIf(process.platform !== 'win32')('the Windows supervisor on Windows', () => {
  const homes: string[] = [];
  const launches: Array<{ home: string; launch: RuntimeLaunch }> = [];
  const markers: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    await stopSupervisors(homes.splice(0));
    for (const { home, launch } of launches.splice(0)) {
      await RuntimeClient.requestShutdown(home, launch).catch(() => {});
      // Its exit, before the bundle (whose native modules it has loaded) is removed.
      await awaitRecordedOwner(home, launch.identity.runtime_id);
    }
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const marker of markers.splice(0)) {
      // Owners asked to stop above have ended what was on their consoles.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await stopMarked(marker);
    }
  });
  afterAll(() => removeJobHost());

  /** A prepared runtime whose main terminal is the tree agent, recorded for the supervisor. */
  async function treeRuntime() {
    const prepared = prepare();
    const agent: TreeAgent = await writeTreeAgent({ orphans: true, ignoring: true });
    markers.push(agent.marker);
    const root = process.env.SystemRoot ?? 'C:\\Windows';
    const launch = runtimeLaunchSchema.parse({
      ...prepared.launch,
      main: {
        ...prepared.launch.main,
        file: process.execPath,
        args: agent.args,
        env: { ...prepared.launch.main.env, SystemRoot: root },
      },
    });
    recordWindowsRuntime(prepared.home, launch);
    launches.push({ home: prepared.home, launch });
    homes.push(prepared.home);
    return { ...prepared, launch, agent };
  }

  /** Until every member of the tree runs: the attached and the left. */
  async function treeMembers(agent: TreeAgent) {
    let members: Awaited<ReturnType<typeof marked>> = [];
    await waitUntil(
      async () => {
        members = (await marked(agent.marker)).filter(
          (entry) => !['cmd.exe', 'powershell.exe'].includes(entry.name.toLowerCase()),
        );
        const roles = new Set(members.map((entry) => role(entry)));
        return [...agent.attached, ...agent.left].every((name) => roles.has(name));
      },
      45_000,
      'the tree agent’s processes',
    );
    return {
      attached: withRoles(members, agent.attached),
      left: withRoles(members, agent.left),
    };
  }

  it('runs single instance: a second exits 0, beside a squatter it exits 1', async () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-supervisor-single-'));
    homes.push(home);
    const first = startSupervisor(home, 'detached');
    const status = await waitForSupervisor(home, first);
    // Started detached from the test run, it sits in a job it cannot show is safe.
    expect(status.contained).toBe(true);
    const second = startSupervisor(home, 'detached');
    expect(await second.exited).toBe(0);
    expect((await ask(home, 'status')).pid).toBe(status.pid);

    const squatted = mkdtempSync(join(tmpdir(), 'puddle-supervisor-squatted-'));
    servers.push(
      await listenPrivate(ipcPath(squatted, 'supervisor'), (socket) => {
        socket.on('error', () => {});
        socket.once('data', () =>
          socket.end(JSON.stringify({ t: 'supervisor', proof: '0'.repeat(64) }) + '\n'),
        );
      }),
    );
    expect(await supervisorRequest(squatted, 'status')).toEqual({ kind: 'foreign' });
    const third = startSupervisor(squatted, 'detached');
    expect(await third.exited).toBe(1);
    expect(supervisorLog(squatted)).toMatch(/cannot prove/);
  }, 90_000);

  it('reports contained under a job that kills on close, and refuses to start owners', async () => {
    const { home, launch } = await treeRuntime();
    const made = startSupervisor(home, 'kill-on-close');
    expect((await waitForSupervisor(home, made)).contained).toBe(true);
    const refused = await ask(home, 'start-runtime', launch.identity.runtime_id);
    expect(refused).toMatchObject({ outcome: 'refused', contained: true });
    expect(
      existsSync(join(home, 'runtimes', launch.identity.runtime_id, 'owner-process.json')),
    ).toBe(false);
  }, 90_000);

  it('starts an owner that survives its crash, is re-adopted after a restart and reaped when killed', async () => {
    const { home, launch, controller, directory, agent } = await treeRuntime();
    const made = startSupervisor(home);
    expect((await waitForSupervisor(home, made)).contained).toBe(false);
    const id = launch.identity.runtime_id;
    const started = await ask(home, 'start-runtime', id);
    expect(started.outcome, started.message).toBe('accepted');
    const owner = started.runtimes![0]!;
    expect(owner).toMatchObject({ runtime_id: id, state: 'running' });
    expect(owner.pid).toEqual(expect.any(Number));
    expect(owner.created_at_ms).toEqual(expect.any(Number));
    // The owner proves its pipe before it is told the secret.
    const client = await RuntimeClient.open(home, launch, controller.record);
    expect(terminal(client.state).term).toBe('agent');
    client.close();
    const tree = await treeMembers(agent);
    expect(await ask(home, 'start-runtime', id)).toMatchObject({ outcome: 'already' });

    // A crash of the supervisor: the detached owner and its PTY run on.
    const supervisorPid = (await ask(home, 'status')).pid;
    await forceKill(supervisorPid);
    await waitForExit(supervisorPid);
    expect(isPidAlive(owner.pid!)).toBe(true);
    expect(await survivors(tree.attached, 0)).toHaveLength(tree.attached.length);
    const again = await RuntimeClient.open(home, launch, controller.record);
    expect(again.state?.state).toBe('running');
    again.close();

    // A new supervisor re-adopts it, and never starts it again.
    const restarted = startSupervisor(home);
    await waitForSupervisor(home, restarted);
    expect((await ask(home, 'runtimes')).runtimes).toEqual([
      { runtime_id: id, pid: owner.pid, created_at_ms: owner.created_at_ms, state: 'running' },
    ]);
    expect(await ask(home, 'start-runtime', id)).toMatchObject({ outcome: 'already' });

    // The owner killed: the supervisor sees it exit and reaps only its consoles.
    await forceKill(owner.pid!);
    await waitUntil(
      async () => (await ask(home, 'runtimes')).runtimes?.[0]?.state === 'exited',
      20_000,
      'the supervisor to see the owner exit',
    );
    await waitUntil(() => !existsSync(ptyRootsFile(directory)), 30_000, 'the console reap');
    // The supervisor's own reap ended something (the console host at least), not only Windows.
    expect(supervisorLog(home)).toMatch(
      new RegExp(`runtime ${id}: console reap reaped, [1-9][0-9]* ended`),
    );
    expect(await survivors(tree.attached, 5000)).toEqual([]);
    expect(await survivors(tree.left, 0)).toHaveLength(tree.left.length);
    expect(await ask(home, 'start-runtime', id)).toMatchObject({ outcome: 'already' });
  }, 240_000);

  it('stops an owner and what was on its consoles, sparing what left them; shutdown leaves owners running', async () => {
    const stopped = await treeRuntime();
    const made = startSupervisor(stopped.home);
    await waitForSupervisor(stopped.home, made);
    const id = stopped.launch.identity.runtime_id;
    expect((await ask(stopped.home, 'start-runtime', id)).outcome).toBe('accepted');
    const tree = await treeMembers(stopped.agent);
    const pid = (await ask(stopped.home, 'runtimes')).runtimes![0]!.pid!;
    const stop = await ask(stopped.home, 'stop-runtime', id);
    expect(stop, supervisorLog(stopped.home)).toMatchObject({
      outcome: 'accepted',
      runtimes: [{ runtime_id: id, state: 'exited' }],
    });
    expect(isPidAlive(pid)).toBe(false);
    expect(await survivors(tree.attached, 5000)).toEqual([]);
    expect(await survivors(tree.left, 0)).toHaveLength(tree.left.length);
    expect(await ask(stopped.home, 'stop-runtime', id)).toMatchObject({ outcome: 'already' });

    // Shutdown: the supervisor exits 0 and another owner runs on.
    const kept = await treeRuntime();
    const other = startSupervisor(kept.home);
    await waitForSupervisor(kept.home, other);
    const keptId = kept.launch.identity.runtime_id;
    expect((await ask(kept.home, 'start-runtime', keptId)).outcome).toBe('accepted');
    const keptTree = await treeMembers(kept.agent);
    const keptPid = (await ask(kept.home, 'runtimes')).runtimes![0]!.pid!;
    expect(await ask(kept.home, 'shutdown')).toMatchObject({ stopping: true });
    // The job host exits with the supervisor's status.
    expect(await other.exited).toBe(0);
    expect(isPidAlive(keptPid)).toBe(true);
    expect(await survivors(keptTree.attached, 0)).toHaveLength(keptTree.attached.length);
    const table = await listWindowsProcesses({ fresh: true });
    expect(table.some((entry) => entry.pid === keptPid)).toBe(true);
  }, 240_000);
});
