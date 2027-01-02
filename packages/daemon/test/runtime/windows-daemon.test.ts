import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  SELF_PROTOCOL,
  runtimeLaunchSchema,
  runtimeSupervisorSchema,
  sessionSchema,
  type WsServerMessage,
} from '@puddle/shared';
import {
  HostControlClient,
  homeHostProof,
  requestHostShutdown,
} from '@puddle/shared/node/host-control';
import { ipcPath, listenPrivate, secret } from '@puddle/shared/node';
import {
  DAEMON_ALREADY_ACTIVE_EXIT,
  createWindowsProcess,
  findExecutable,
  isPidAlive,
  listWindowsProcesses,
  system32Path,
  type PowerShellRunner,
} from '@puddle/shared/node/platform';
import {
  detachedRuntimeCommandLine,
  dispatchDetachedRuntime,
} from '../../src/runtime/lifecycle/process.js';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { acquireHostClaim } from '../../src/security/claims.js';
import { OWNER_PROCESS_FILE } from '../../src/supervision/windows/owners.js';
import { bundleDir } from '../helpers/runtime-fixture.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';
import { sh } from '../helpers/git-fixtures.js';
import {
  marked,
  role,
  stopMarked,
  survivors,
  waitUntil,
  withRoles,
  writeTreeAgent,
  type TreeAgent,
} from '../helpers/process-trees.js';
import {
  ask,
  awaitRecordedOwner,
  forceKill,
  jobHost,
  removeJobHost,
  startSupervisor,
  stopSupervisors,
  supervisorEnvironment,
  supervisorLog,
  waitForExit,
  waitForSupervisor,
} from '../helpers/windows-supervisor-fixture.js';

/**
 * The daemon launches, adopts and stops Windows runtime owners end to end
 * (stage 2 plan, S2-9): a test daemon (the runtime fixture's
 * `daemon-owner.mjs`, startDaemon in a child, in a temporary home, with the
 * bundle's owner and this node) chooses the owner's lifetime itself. With
 * the fixture supervisor running in the home it gets `windows` owners (R1,
 * R3, the supervisor crash); without one it gets `detached` owners, which
 * the fixture starts by a local spawn instead of WMI. The R4 case squats an
 * owner's pipe. No scheduled task or service is registered, and WMI runs
 * only in the opt-in case (PUDDLE_TEST_WINDOWS_WMI=1). R5 is measured only
 * with PUDDLE_TEST_WINDOWS_R5=1.
 *
 * The test daemon runs under the job host in a job that allows breakaway and
 * does not kill on close: a `detached` owner the daemon spawns locally stays
 * in that job, which its ConPTY helper can show is safe, where the job the
 * test run's shell is in cannot be (S2-3), so a `host_session` owner would
 * refuse to start there.
 */
describe.skipIf(process.platform !== 'win32')('Windows owners through the real daemon', () => {
  const homes: string[] = [];
  const daemons: TestDaemon[] = [];
  const markers: string[] = [];
  const servers: Server[] = [];
  const claims: Array<{ release(): void }> = [];

  afterEach(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop();
    for (const home of homes) await stopOwners(home);
    await stopSupervisors(homes.splice(0));
    for (const server of servers.splice(0))
      await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const claim of claims.splice(0)) claim.release();
    for (const marker of markers.splice(0)) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await stopMarked(marker);
    }
  });
  afterAll(() => removeJobHost());

  interface TestDaemon {
    home: string;
    port: number;
    token: string;
    pid: number;
    child: ChildProcess;
    /** The tail of its standard error, for failure messages. */
    errors(): string;
    stop(): Promise<void>;
  }

  /** A home with a project whose repository is the home itself, ready for the launcher. */
  function home() {
    const f = runtimeDatabase();
    f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
      f.sessions.setStatus(f.session.id, 'exited'),
    );
    sh(f.home, 'init', '-b', 'main');
    mkdirSync(join(f.home, 'source'));
    writeFileSync(join(f.home, 'test-enable-runtime-launcher'), '');
    // These cases drive one daemon for longer than its lease.
    writeFileSync(join(f.home, 'test-renew-daemon-lease'), '');
    f.controller.release();
    homes.push(f.home);
    return f;
  }

  /** The supervisor's environment, with Git (which the daemon runs for worktrees) on Path. */
  function daemonEnvironment(): NodeJS.ProcessEnv {
    const env = supervisorEnvironment();
    const git = findExecutable('git.exe', { platform: 'win32' });
    if (!git) throw new Error('git is not on Path');
    return { ...env, PATH: `${env.PATH};${dirname(git)}` };
  }

  /** The fixture daemon under the job host; resolves once it serves. */
  async function startDaemon(dir: string): Promise<TestDaemon> {
    const ready = join(dir, 'test-daemon-ready.json');
    rmSync(ready, { force: true });
    const child = spawn(
      jobHost(),
      [
        'breakaway-ok',
        process.execPath,
        join(bundleDir, 'daemon-owner.mjs'),
        '--home',
        dir,
        '--runtime',
        'daemon',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: daemonEnvironment() },
    );
    let errors = '';
    child.stderr!.on('data', (chunk: Buffer) => (errors = (errors + String(chunk)).slice(-4096)));
    child.stdout!.on('data', (chunk: Buffer) => (errors = (errors + String(chunk)).slice(-4096)));
    let info: { port: number; token: string; pid: number } | undefined;
    await waitUntil(
      () => {
        if (child.exitCode !== null) throw new Error(`test daemon exited: ${errors}`);
        try {
          info = readRuntimeJson(ready) as typeof info;
          return true;
        } catch {
          return false;
        }
      },
      60_000,
      'the test daemon',
    );
    const made: TestDaemon = {
      ...info!,
      home: dir,
      child,
      errors: () => errors,
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.stdin!.end('stop\n');
        const timer = setTimeout(() => {
          void forceKill(made.pid).then(() => child.kill());
        }, 20_000);
        try {
          await exited;
        } finally {
          clearTimeout(timer);
        }
      },
    };
    daemons.push(made);
    return made;
  }

  /** `taskkill /F` on the test daemon itself, as a crash would end it. */
  async function crash(daemon: TestDaemon): Promise<void> {
    const exited = once(daemon.child, 'exit');
    await forceKill(daemon.pid);
    await exited;
    daemons.splice(daemons.indexOf(daemon), 1);
  }

  /** The daemon's latest token: a renewing fixture rewrites it as its lease rotates. */
  function currentToken(daemon: TestDaemon): string {
    try {
      return (readRuntimeJson(join(daemon.home, 'test-daemon-ready.json')) as { token: string })
        .token;
    } catch {
      return daemon.token;
    }
  }

  /**
   * One POST on a connection of its own: a pooled connection the daemon closes
   * once idle could otherwise be reused just as it closes.
   */
  function request(
    daemon: TestDaemon,
    path: string,
    body?: object,
  ): Promise<{ status: number; text(): Promise<string> }> {
    const payload = JSON.stringify(body ?? {});
    const token = currentToken(daemon);
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: '127.0.0.1',
          port: daemon.port,
          path,
          method: 'POST',
          agent: false,
          timeout: 60_000,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: response.statusCode ?? 0, text: async () => text });
          });
        },
      );
      outgoing.on('timeout', () => outgoing.destroy(new Error(`POST ${path} timed out`)));
      outgoing.on('error', reject);
      outgoing.end(payload);
    });
  }

  /**
   * A terminal session. With `onRefused`, a memory admission refused under
   * contention (refused before anything is dispatched) is asked again, up to
   * five times; R5 counts those refusals rather than failing on them.
   */
  async function createTerminal(daemon: TestDaemon, projectId: string, onRefused?: () => void) {
    for (let attempt = 0; ; attempt++) {
      const created = await request(daemon, '/api/sessions', {
        project_id: projectId,
        kind: 'terminal',
        cwd: 'source',
      });
      const text = await created.text();
      if (
        onRefused &&
        attempt < 5 &&
        created.status === 503 &&
        /runtime_memory_unavailable/.test(text)
      ) {
        onRefused();
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      expect(created.status, `${text} ${daemon.errors()}`).toBe(201);
      return sessionSchema.parse(JSON.parse(text));
    }
  }

  async function attach(daemon: TestDaemon, session: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/ws`);
    const messages: WsServerMessage[] = [];
    ws.on('message', (data) => messages.push(JSON.parse(String(data)) as WsServerMessage));
    await once(ws, 'open');
    const send = (message: object) => ws.send(JSON.stringify({ session, ...message }));
    send({ t: 'auth', token: currentToken(daemon), resource: secret() });
    await waitUntil(() => messages.some((m) => m.t === 'authenticated'), 20_000, 'auth');
    send({ t: 'attach', term: 'agent', cols: 120, rows: 30 });
    await waitUntil(() => messages.some((m) => m.t === 'replay'), 20_000, 'replay');
    const text = () =>
      messages.flatMap((m) => (m.t === 'output' || m.t === 'replay' ? [m.data] : [])).join('');
    return {
      ws,
      text,
      /** Types `line` and Enter, in short pieces as keystrokes arrive. */
      async type(line: string) {
        const data = `${line}\r`;
        for (let at = 0; at < data.length; at += 32) {
          send({ t: 'stdin', term: 'agent', data: data.slice(at, at + 32) });
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      async until(expected: string, ms = 60_000) {
        await waitUntil(() => text().includes(expected), ms, `terminal output ${expected}`).catch(
          (error: Error) => {
            throw new Error(`${error.message}; the terminal shows: ${text().slice(-2000)}`);
          },
        );
      },
    };
  }

  /** Ends every owner recorded in `dir` gracefully, then by force while its pid is still the one recorded. */
  async function stopOwners(dir: string): Promise<void> {
    const root = join(dir, 'runtimes');
    if (!existsSync(root)) return;
    for (const id of readdirSync(root)) {
      const directory = runtimeDirectory(dir, id);
      try {
        const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
        await RuntimeClient.requestShutdown(dir, launch).catch(() => {});
      } catch {
        continue;
      }
      if (existsSync(join(directory, OWNER_PROCESS_FILE))) await awaitRecordedOwner(dir, id);
      try {
        const { pid } = readRuntimeJson(join(directory, 'test-supervisor-pid.json')) as {
          pid: number;
        };
        await waitForExit(pid, 20_000).catch(() => forceKill(pid));
      } catch {
        // Not started by the local spawn.
      }
    }
  }

  function ownerPid(dir: string, id: string): number {
    const directory = runtimeDirectory(dir, id);
    if (existsSync(join(directory, OWNER_PROCESS_FILE)))
      return (readRuntimeJson(join(directory, OWNER_PROCESS_FILE)) as { pid: number }).pid;
    return (readRuntimeJson(join(directory, 'test-supervisor-pid.json')) as { pid: number }).pid;
  }

  /** Until every member of the tree agent's tree runs. */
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
      60_000,
      'the tree agent’s processes',
    );
    return { attached: withRoles(members, agent.attached), left: withRoles(members, agent.left) };
  }

  /** A command for the PowerShell terminal: one process attached to its console, one in a console of its own. */
  function attachedAndSpared(marker: string): string {
    const keep = "'-e','setInterval(()=>{},1e9)'";
    return (
      `Start-Process -NoNewWindow -FilePath '${process.execPath}' -ArgumentList ${keep},'${marker}:attached'; ` +
      `Start-Process -WindowStyle Hidden -FilePath '${process.execPath}' -ArgumentList ${keep},'${marker}:spared'`
    );
  }

  it('adopts a windows owner across a daemon crash and a supervisor crash, and stops it as a placement (R1)', async () => {
    const f = home();
    const supervisor = startSupervisor(f.home, 'breakaway-ok');
    const status = await waitForSupervisor(f.home, supervisor);
    expect(status.contained).toBe(false);
    const daemon = await startDaemon(f.home);
    const session = await createTerminal(daemon, f.project.id);
    const owner = f.runtimes.ownerOf(session.id)!;
    expect(owner.state).toBe('running');
    const directory = runtimeDirectory(f.home, owner.runtime_id);
    expect(
      runtimeSupervisorSchema.parse(readRuntimeJson(join(directory, 'supervisor.json'))),
    ).toMatchObject({ kind: 'windows', state: 'dispatched', domain: null });
    expect(
      runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json'))).lifetime,
    ).toBe('service');
    const pid = ownerPid(f.home, owner.runtime_id);
    expect((await ask(f.home, 'runtimes')).runtimes).toEqual([
      expect.objectContaining({ runtime_id: owner.runtime_id, pid, state: 'running' }),
    ]);

    const first = await attach(daemon, session.id);
    await first.type("Write-Output ('mark' + 'er-one')");
    await first.until('marker-one');
    first.ws.terminate();

    // A crashed daemon leaves the owner and its terminal running; the next adopts it.
    await crash(daemon);
    expect(isPidAlive(pid)).toBe(true);
    const second = await startDaemon(f.home);
    const reattached = await attach(second, session.id);
    expect(reattached.text()).toContain('marker-one');
    expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(owner.runtime_id);
    await reattached.type("Write-Output ('mark' + 'er-two')");
    await reattached.until('marker-two');

    // A crashed supervisor leaves the owner running; a restarted one re-adopts it.
    await forceKill(status.pid);
    await waitForExit(status.pid);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(isPidAlive(pid)).toBe(true);
    const restarted = startSupervisor(f.home, 'breakaway-ok');
    await waitForSupervisor(f.home, restarted);
    expect((await ask(f.home, 'runtimes')).runtimes).toEqual([
      expect.objectContaining({ runtime_id: owner.runtime_id, pid, state: 'running' }),
    ]);

    // A placement stop ends what is attached to the console and spares a Start-Process child.
    const marker = mkdtempSync(join(tmpdir(), 'puddle-r1-'));
    markers.push(marker);
    await reattached.type(attachedAndSpared(marker));
    let attached: Awaited<ReturnType<typeof marked>> = [];
    let spared: Awaited<ReturnType<typeof marked>> = [];
    await waitUntil(
      async () => {
        const members = await marked(marker);
        attached = withRoles(members, ['attached']);
        spared = withRoles(members, ['spared']);
        return attached.length === 1 && spared.length === 1;
      },
      60_000,
      'the attached and spared children',
    );
    reattached.ws.terminate();
    const killed = await request(second, `/api/sessions/${session.id}/kill`);
    expect(killed.status, await killed.text()).toBe(200);
    expect(f.runtimes.get(owner.runtime_id)?.state).toBe('exited');
    await waitForExit(pid);
    expect(await survivors(attached, 10_000)).toEqual([]);
    expect(await survivors(spared, 0)).toHaveLength(1);
    // The supervisor saw its owner exit and reaped it.
    await waitUntil(
      async () =>
        (await ask(f.home, 'runtimes')).runtimes?.find((r) => r.runtime_id === owner.runtime_id)
          ?.state === 'exited',
      30_000,
      'the supervisor to see the exit',
    );
    expect(supervisorLog(f.home)).not.toMatch(/console reap failed/);
  }, 300_000);

  it('proves its host pipe, refuses a second daemon with 75 and stops on shutdown while its owner runs on (S4-4)', async () => {
    const f = home();
    const supervisor = startSupervisor(f.home, 'breakaway-ok');
    await waitForSupervisor(f.home, supervisor);
    const daemon = await startDaemon(f.home);

    // The daemon answers a challenged open with the home's proof.
    const client = new HostControlClient(
      async () => connect(ipcPath(f.home, 'host')),
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      homeHostProof(f.home),
    );
    try {
      await client.establish();
      expect(client.state).toBe('ready');
      expect(client.version?.protocol).toEqual(SELF_PROTOCOL);
      expect(client.peer).toEqual(SELF_PROTOCOL);
    } finally {
      client.close();
    }

    // A second daemon of the same home stops before it opens anything.
    const second = spawn(
      jobHost(),
      [
        'breakaway-ok',
        process.execPath,
        join(bundleDir, 'daemon-owner.mjs'),
        '--home',
        f.home,
        '--runtime',
        'daemon',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: daemonEnvironment() },
    );
    let secondErrors = '';
    second.stderr!.on('data', (chunk: Buffer) => (secondErrors += String(chunk)));
    const [secondCode] = (await once(second, 'exit')) as [number | null];
    expect(secondCode, secondErrors).toBe(DAEMON_ALREADY_ACTIVE_EXIT);

    const session = await createTerminal(daemon, f.project.id);
    const owner = f.runtimes.ownerOf(session.id)!;
    const pid = ownerPid(f.home, owner.runtime_id);
    const terminal = await attach(daemon, session.id);
    await terminal.type("Write-Output ('shut' + 'down-one')");
    await terminal.until('shutdown-one');
    terminal.ws.terminate();

    // The requested stop exits 0 and leaves the owner and its terminal running.
    const exited = once(daemon.child, 'exit');
    await expect(requestHostShutdown(f.home, { peer: SELF_PROTOCOL })).resolves.toBe('stopping');
    const [code] = (await exited) as [number | null];
    expect(code, daemon.errors()).toBe(0);
    expect(isPidAlive(pid)).toBe(true);
    await expect(requestHostShutdown(f.home, { peer: SELF_PROTOCOL })).resolves.toBe('absent');

    // The next daemon adopts the owner.
    const next = await startDaemon(f.home);
    const reattached = await attach(next, session.id);
    expect(reattached.text()).toContain('shutdown-one');
    expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(owner.runtime_id);
    await reattached.type("Write-Output ('shut' + 'down-two')");
    await reattached.until('shutdown-two');
    reattached.ws.terminate();
  }, 300_000);

  it('reaps only what was on a killed owner’s consoles (R3)', async () => {
    const f = home();
    const supervisor = startSupervisor(f.home, 'breakaway-ok');
    await waitForSupervisor(f.home, supervisor);
    const daemon = await startDaemon(f.home);
    const session = await createTerminal(daemon, f.project.id);
    const owner = f.runtimes.ownerOf(session.id)!;
    const pid = ownerPid(f.home, owner.runtime_id);
    const agent = await writeTreeAgent({ ignoring: true });
    markers.push(agent.marker);
    // An unrelated process of this test, on no console of the owner's.
    const unrelated = spawn(
      process.execPath,
      ['-e', 'setInterval(()=>{},1e9)', `${agent.marker}:unrelated`],
      {
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    await once(unrelated, 'spawn');
    try {
      const terminal = await attach(daemon, session.id);
      await terminal.type(
        ['&', ...[process.execPath, ...agent.args].map((arg) => `'${arg}'`)].join(' '),
      );
      await terminal.until('READY', 90_000);
      const tree = await treeMembers(agent);
      terminal.ws.terminate();
      await forceKill(pid);
      await waitForExit(pid);
      // The ignoring child outlives the console close until the reap ends it.
      expect(await survivors(tree.attached, 45_000)).toEqual([]);
      expect(await survivors(tree.left, 0)).toHaveLength(tree.left.length);
      expect(isPidAlive(unrelated.pid!)).toBe(true);
      await waitUntil(
        () => f.runtimes.get(owner.runtime_id)?.state !== 'running',
        60_000,
        'the daemon to retire the lost owner',
      );
    } finally {
      unrelated.kill();
    }
  }, 300_000);

  it('starts a detached host_session owner without a supervisor and stops it', async () => {
    const f = home();
    const daemon = await startDaemon(f.home);
    const session = await createTerminal(daemon, f.project.id);
    const owner = f.runtimes.ownerOf(session.id)!;
    const directory = runtimeDirectory(f.home, owner.runtime_id);
    expect(
      runtimeSupervisorSchema.parse(readRuntimeJson(join(directory, 'supervisor.json'))),
    ).toMatchObject({ kind: 'detached', state: 'dispatched' });
    const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
    expect(launch.lifetime).toBe('host_session');
    expect(launch.boot_id).toMatch(/^[0-9a-f-]{36}$/);
    const pid = ownerPid(f.home, owner.runtime_id);
    const terminal = await attach(daemon, session.id);
    await terminal.type("Write-Output ('deta' + 'ched-ok')");
    await terminal.until('detached-ok');
    terminal.ws.terminate();
    // The daemon's crash leaves a detached owner running too, and the next adopts it.
    await crash(daemon);
    expect(isPidAlive(pid)).toBe(true);
    const second = await startDaemon(f.home);
    const reattached = await attach(second, session.id);
    expect(reattached.text()).toContain('detached-ok');
    reattached.ws.terminate();
    const killed = await request(second, `/api/sessions/${session.id}/kill`);
    expect(killed.status, await killed.text()).toBe(200);
    expect(f.runtimes.get(owner.runtime_id)?.state).toBe('exited');
    await waitForExit(pid);
  }, 300_000);

  it('never sends the launch secret to a squatted owner pipe and keeps the binding (R4)', async () => {
    const f = runtimeDatabase();
    homes.push(f.home);
    const id = f.binding.runtime_id;
    // The owner's claim is held (as by a live owner), so absence cannot be concluded.
    claims.push(acquireHostClaim(f.home, `runtime:${id}`));
    let connections = 0;
    let received = Buffer.alloc(0);
    servers.push(
      await listenPrivate(ipcPath(f.home, `runtime:${id}`), (socket) => {
        connections++;
        socket.on('error', () => {});
        socket.on('data', (chunk: Buffer) => {
          received = Buffer.concat([received, chunk]);
          // A forged proof, framed as the runtime protocol frames.
          const body = Buffer.from(JSON.stringify({ t: 'proven', id: 1, proof: '0'.repeat(64) }));
          const frame = Buffer.alloc(4);
          frame.writeUInt32BE(body.length);
          socket.write(Buffer.concat([frame, body]));
        });
      }),
    );
    f.controller.release();
    const daemon = await startDaemon(f.home);
    await waitUntil(() => connections > 0, 60_000, 'the daemon to try the owner pipe');
    await new Promise((resolve) => setTimeout(resolve, 5000));
    expect(received.toString('utf8')).toContain('challenge');
    expect(received.toString('utf8')).not.toContain(f.launch.secret);
    expect(received.toString('utf8')).not.toContain('"hello"');
    expect(existsSync(join(runtimeDirectory(f.home, id), 'retired.json'))).toBe(false);
    expect(['exited', 'failed']).not.toContain(f.runtimes.get(id)?.state);
    await daemon.stop();
  }, 180_000);

  /** An R5 result: printed, and appended to PUDDLE_TEST_WINDOWS_R5_OUT when set. */
  function report(line: string): void {
    console.log(line);
    const out = process.env.PUDDLE_TEST_WINDOWS_R5_OUT;
    if (out) appendFileSync(out, `${line}\n`);
  }

  it.each([1, 10, 30])(
    'measures terminal start-up and owner working set for %i owners (R5, opt-in)',
    async (count) => {
      if (process.env.PUDDLE_TEST_WINDOWS_R5 !== '1') return;
      const f = home();
      const supervisor = startSupervisor(f.home, 'breakaway-ok');
      await waitForSupervisor(f.home, supervisor);
      const daemon = await startDaemon(f.home);
      const startups: number[] = [];
      const sessions: string[] = [];
      let refused = 0;
      for (let n = 0; n < count; n++) {
        let started = performance.now();
        const session = await createTerminal(daemon, f.project.id, () => {
          refused++;
          started = performance.now() + 250;
        });
        startups.push(performance.now() - started);
        sessions.push(session.id);
      }
      // Let each owner's terminal settle before reading memory.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const owners = sessions.map((id) => ownerPid(f.home, f.runtimes.ownerOf(id)!.runtime_id));
      const table = await listWindowsProcesses({ fresh: true });
      const helpers = owners.map(
        (pid) =>
          table.find(
            (entry) => entry.ppid === pid && entry.name.toLowerCase() === 'puddle-conpty.exe',
          )?.pid,
      );
      const ids = [...owners, ...helpers.filter((pid): pid is number => pid !== undefined)];
      const { stdout } = await promisify(execFile)(
        system32Path(join('WindowsPowerShell', 'v1.0', 'powershell.exe')),
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-Process -Id ${ids.join(',')} | ForEach-Object { "$($_.Id) $($_.WorkingSet64)" }`,
        ],
        { windowsHide: true },
      );
      const sets = new Map(
        stdout
          .trim()
          .split(/\r?\n/)
          .map((line) => line.trim().split(' ').map(Number) as [number, number]),
      );
      const perOwner = owners.map(
        (pid, n) => (sets.get(pid) ?? 0) + (helpers[n] ? (sets.get(helpers[n]) ?? 0) : 0),
      );
      const sorted = [...startups].sort((a, b) => a - b);
      const at = (q: number) =>
        sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
      const mib = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;
      report(
        `R5 ${JSON.stringify({
          owners: count,
          startup_ms: {
            median: Math.round(at(0.5)),
            p95: Math.round(at(0.95)),
            max: Math.round(sorted.at(-1)!),
          },
          working_set_mib_per_owner: {
            median: mib([...perOwner].sort((a, b) => a - b)[Math.floor(perOwner.length / 2)]!),
            max: mib(Math.max(...perOwner)),
          },
          helpers_found: helpers.filter((pid) => pid !== undefined).length,
          admission_refusals: refused,
        })}`,
      );
      // Placement stops, one at a time, measured rather than asserted: what a
      // stop leaves unconfirmed is ended by the test's own cleanup, which ends
      // every owner of the larger runs too (each stop here waits up to 15 s).
      const stops: Array<{ ms: number; status: number }> = [];
      for (const id of count <= 10 ? sessions : []) {
        const started = performance.now();
        const killed = await request(daemon, `/api/sessions/${id}/kill`);
        await killed.text();
        stops.push({ ms: Math.round(performance.now() - started), status: killed.status });
      }
      report(`R5 stops ${JSON.stringify(stops)}`);
      expect(perOwner.every((bytes) => bytes > 0)).toBe(true);
    },
    470_000,
  );

  it.skipIf(process.env.PUDDLE_TEST_WINDOWS_WMI !== '1')(
    'creates a process through WMI that outlives a job that kills on close (opt-in)',
    async () => {
      const marker = mkdtempSync(join(tmpdir(), 'puddle-wmi-'));
      markers.push(marker);
      // Windows PowerShell runs inside the job host's kill-on-close job, and asks WMI.
      const inJob: PowerShellRunner = (script, env, timeoutMs) =>
        new Promise((resolve) => {
          const encoded = Buffer.from(script, 'utf16le').toString('base64');
          execFile(
            jobHost(),
            [
              'kill-on-close',
              system32Path(join('WindowsPowerShell', 'v1.0', 'powershell.exe')),
              '-NoLogo',
              '-NoProfile',
              '-NonInteractive',
              '-EncodedCommand',
              encoded,
            ],
            { env: { ...supervisorEnvironment(), ...env }, windowsHide: true, timeout: timeoutMs },
            (error, stdout, stderr) =>
              resolve({ code: error ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }),
          );
        });
      // The daemon's own detached dispatch, with a stand-in owner that only waits.
      const entry = join(marker, 'stand-in owner.mjs');
      writeFileSync(entry, 'setInterval(() => {}, 1e9);');
      const id = randomUUID();
      const record = runtimeSupervisorSchema.parse({
        format: 1,
        identity: {
          runtime_id: id,
          incarnation: randomUUID(),
          launch_id: randomUUID(),
          profile_id: '1111111111',
          project_id: '2222222222',
          session_id: randomUUID(),
          canonical_worktree_path: marker,
        },
        kind: 'detached',
        name: `puddler-0123abcd-${id}.process`,
        domain: null,
        node_path: process.execPath,
        entry_path: entry,
        state: 'dispatching',
      });
      let pid = 0;
      await dispatchDetachedRuntime(marker, record, undefined, {
        platform: 'win32',
        createProcess: async (line, directory) =>
          (pid = await createWindowsProcess(line, directory, { powershell: inJob })),
      });
      // The job host has exited, closing its job; the WMI child runs on.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(isPidAlive(pid)).toBe(true);
      const table = await listWindowsProcesses({ fresh: true });
      expect(table.find((each) => each.pid === pid)?.commandLine).toBe(
        detachedRuntimeCommandLine(marker, record),
      );
    },
    120_000,
  );
});
