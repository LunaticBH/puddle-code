import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  SELF_PROTOCOL,
  runtimeLaunchSchema,
  sessionSchema,
  type SupervisorResponseV2,
  type WsServerMessage,
} from '@puddle/shared';
import { HostControlClient, homeHostProof } from '@puddle/shared/node/host-control';
import { ipcPath, readPrivateJson, secret } from '@puddle/shared/node';
import {
  daemonEnvironment,
  findExecutable,
  isPidAlive,
  setEnv,
  supervisorServiceRequest,
} from '@puddle/shared/node/platform';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { OWNER_PROCESS_FILE } from '../../../src/supervision/windows/owners.js';
import {
  DAEMON_PROCESS_FILE,
  daemonProcessSchema,
} from '../../../src/supervision/windows/daemon.js';
import { bundleDir } from '../../helpers/runtime-fixture.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { sh } from '../../helpers/git-fixtures.js';
import { waitUntil } from '../../helpers/process-trees.js';
import {
  ask,
  awaitRecordedOwner,
  forceKill,
  removeJobHost,
  startSupervisor,
  stopSupervisors,
  supervisorEnvironment,
  supervisorLog,
  waitForExit,
  waitForSupervisor,
} from '../../helpers/windows-supervisor-fixture.js';

/**
 * The resident Windows supervisor parents a real daemon (stage 4 plan,
 * S4-7), in temporary homes under the job host's breakaway job, with no
 * scheduled task and no WMI. Each home holds a release tree laid out as an
 * installer lays it (`bin\versions\<generation>` with this run's node.exe
 * copied to `bin\node.exe` and `daemon\puddled.mjs`) and a `bin\current`
 * junction. That `puddled.mjs` runs the runtime fixture's test daemon
 * (`daemon-owner.mjs`), whose terminals are owned by the bundle's owners,
 * which the fixture supervisor may start.
 *
 * The supervisor starts the daemon when it starts; the daemon proves its
 * host pipe; `stop-daemon` stops it gracefully; a daemon ended by
 * `taskkill /F` is restarted and adopts the terminal owner; a supervisor
 * restart stops and restarts the daemon, which adopts the owner again; and
 * the supervisor's `shutdown` leaves the owner running. A supervisor ended by
 * its pid takes its daemon with it (libuv's kill-on-close job), and a daemon
 * that runs without a supervisor is adopted by the next one, never started
 * beside.
 */
describe.skipIf(process.platform !== 'win32')('the supervisor parents a real daemon', () => {
  const homes: string[] = [];

  afterEach(async () => {
    // A supervisor's shutdown stops its daemon; the owners are the test's to stop.
    await stopSupervisors(homes);
    for (const home of homes.splice(0)) await stopOwners(home);
  });
  afterAll(() => removeJobHost());

  /** A home with a project and an installed fixture release selected by `bin\current`. */
  function home() {
    const f = runtimeDatabase();
    f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
      f.sessions.setStatus(f.session.id, 'exited'),
    );
    sh(f.home, 'init', '-b', 'main');
    mkdirSync(join(f.home, 'source'));
    writeFileSync(join(f.home, 'test-enable-runtime-launcher'), '');
    writeFileSync(join(f.home, 'test-renew-daemon-lease'), '');
    f.controller.release();
    const generation = join(f.home, 'bin', 'versions', '0.0.0-test~s47');
    mkdirSync(join(generation, 'bin'), { recursive: true });
    mkdirSync(join(generation, 'daemon'));
    copyFileSync(process.execPath, join(generation, 'bin', 'node.exe'));
    // The test daemon reads its home from its arguments; the supervisor passes PUDDLE_HOME.
    writeFileSync(
      join(generation, 'daemon', 'puddled.mjs'),
      [
        "process.argv.splice(2, process.argv.length, '--home', process.env.PUDDLE_HOME, '--runtime', 'daemon');",
        `await import(${JSON.stringify(pathToFileURL(join(bundleDir, 'daemon-owner.mjs')).href)});`,
        '',
      ].join('\n'),
    );
    symlinkSync(generation, join(f.home, 'bin', 'current'), 'junction');
    homes.push(f.home);
    return f;
  }

  /** The supervisor's environment, with Git (which the daemon runs for worktrees) on Path. */
  function environment(): NodeJS.ProcessEnv {
    const env = supervisorEnvironment();
    const git = findExecutable('git.exe', { platform: 'win32' });
    if (!git) throw new Error('git is not on Path');
    return { ...env, PATH: `${env.PATH};${dirname(git)}` };
  }

  async function services(dir: string): Promise<SupervisorResponseV2> {
    const answer = await supervisorServiceRequest(dir, 'daemon', { timeoutMs: 30_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor')
      throw new Error(`supervisor daemon: ${JSON.stringify(answer)} ${supervisorLog(dir)}`);
    return answer.reply;
  }

  interface Ready {
    port: number;
    token: string;
    pid: number;
  }

  /** Until the supervised daemon with a pid other than `previous` serves and has written its ready file. */
  async function daemonReady(dir: string, previous?: number): Promise<Ready> {
    let ready: Ready | undefined;
    await waitUntil(
      async () => {
        const daemon = (await services(dir)).daemon;
        if (daemon.state !== 'running' || daemon.pid === null || daemon.pid === previous)
          return false;
        try {
          ready = readRuntimeJson(join(dir, 'test-daemon-ready.json')) as Ready;
        } catch {
          return false;
        }
        return ready.pid === daemon.pid;
      },
      90_000,
      'the supervised daemon',
    ).catch((error: Error) => {
      throw new Error(`${error.message}: ${supervisorLog(dir)} ${daemonLog(dir)}`);
    });
    return ready!;
  }

  function daemonLog(dir: string): string {
    try {
      return readFileSync(join(dir, 'logs', 'puddled.out.log'), 'utf8').slice(-4096);
    } catch {
      return '(no daemon log)';
    }
  }

  function token(dir: string, ready: Ready): string {
    try {
      return (readRuntimeJson(join(dir, 'test-daemon-ready.json')) as Ready).token;
    } catch {
      return ready.token;
    }
  }

  function post(dir: string, ready: Ready, path: string, body: object) {
    const payload = JSON.stringify(body);
    return new Promise<{ status: number; text: string }>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: '127.0.0.1',
          port: ready.port,
          path,
          method: 'POST',
          agent: false,
          timeout: 60_000,
          headers: {
            authorization: `Bearer ${token(dir, ready)}`,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () =>
            resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString() }),
          );
        },
      );
      outgoing.on('timeout', () => outgoing.destroy(new Error(`POST ${path} timed out`)));
      outgoing.on('error', reject);
      outgoing.end(payload);
    });
  }

  async function attach(dir: string, ready: Ready, session: string) {
    const ws = new WebSocket(`ws://127.0.0.1:${ready.port}/ws`);
    const messages: WsServerMessage[] = [];
    ws.on('message', (data) => messages.push(JSON.parse(String(data)) as WsServerMessage));
    await once(ws, 'open');
    const send = (message: object) => ws.send(JSON.stringify({ session, ...message }));
    send({ t: 'auth', token: token(dir, ready), resource: secret() });
    await waitUntil(() => messages.some((m) => m.t === 'authenticated'), 20_000, 'auth');
    send({ t: 'attach', term: 'agent', cols: 120, rows: 30 });
    await waitUntil(() => messages.some((m) => m.t === 'replay'), 20_000, 'replay');
    const text = () =>
      messages.flatMap((m) => (m.t === 'output' || m.t === 'replay' ? [m.data] : [])).join('');
    return {
      ws,
      text,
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
    }
  }

  it('starts the selected daemon, which proves its pipe, and stops it gracefully', async () => {
    const f = home();
    const supervisor = startSupervisor(f.home, 'breakaway-ok', environment());
    expect((await waitForSupervisor(f.home, supervisor)).contained).toBe(false);
    const ready = await daemonReady(f.home);
    const status = await services(f.home);
    expect(status).toMatchObject({
      v: 2,
      daemon: { state: 'running', pid: ready.pid, restarts: 0, given_up: false },
      connector: { state: 'stopped', pid: null },
    });
    expect(
      daemonProcessSchema.parse(readPrivateJson(join(f.home, DAEMON_PROCESS_FILE))),
    ).toMatchObject({
      pid: ready.pid,
      generation: '0.0.0-test~s47',
    });

    // The supervised daemon answers a challenged open with the home's proof.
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
      // The daemon is this build, so it reports its fork counter beside the application protocol.
      expect(client.version?.protocol).toEqual(SELF_PROTOCOL);
    } finally {
      client.close();
    }

    // A second start is `already`; a stop goes through host control within the grace.
    expect(await supervisorServiceRequest(f.home, 'start-daemon')).toMatchObject({
      kind: 'proven',
      reply: { outcome: 'already' },
    });
    const stopped = await supervisorServiceRequest(f.home, 'stop-daemon', { timeoutMs: 60_000 });
    expect(stopped, supervisorLog(f.home)).toMatchObject({
      kind: 'proven',
      reply: { outcome: 'accepted', daemon: { state: 'stopped', pid: null } },
    });
    expect(supervisorLog(f.home)).not.toMatch(/did not stop in time/);
    expect(isPidAlive(ready.pid)).toBe(false);
    expect(existsSync(join(f.home, DAEMON_PROCESS_FILE))).toBe(false);
    // Nothing restarts a stopped daemon; the supervisor stays resident.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect((await services(f.home)).daemon.state).toBe('stopped');
    expect(supervisor.child.exitCode).toBeNull();
  }, 240_000);

  it('restarts a killed daemon, and the owner survives daemon and supervisor restarts', async () => {
    const f = home();
    const first = startSupervisor(f.home, 'breakaway-ok', environment());
    await waitForSupervisor(f.home, first);
    const ready = await daemonReady(f.home);
    const created = await post(f.home, ready, '/api/sessions', {
      project_id: f.project.id,
      kind: 'terminal',
      cwd: 'source',
    });
    expect(created.status, `${created.text} ${daemonLog(f.home)}`).toBe(201);
    const session = sessionSchema.parse(JSON.parse(created.text));
    const owner = f.runtimes.ownerOf(session.id)!;
    const ownerPid = (
      readRuntimeJson(join(runtimeDirectory(f.home, owner.runtime_id), OWNER_PROCESS_FILE)) as {
        pid: number;
      }
    ).pid;
    const terminal = await attach(f.home, ready, session.id);
    await terminal.type("Write-Output ('super' + 'vised-one')");
    await terminal.until('supervised-one');
    terminal.ws.terminate();

    // `taskkill /F` of the daemon: the supervisor restarts it, and the new one adopts the owner.
    await forceKill(ready.pid);
    await waitForExit(ready.pid);
    const restarted = await daemonReady(f.home, ready.pid);
    expect((await services(f.home)).daemon).toMatchObject({ state: 'running', restarts: 1 });
    expect(supervisorLog(f.home)).toMatch(/restarting puddled in 1 s/);
    expect(isPidAlive(ownerPid)).toBe(true);
    const second = await attach(f.home, restarted, session.id);
    expect(second.text()).toContain('supervised-one');
    expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(owner.runtime_id);
    second.ws.terminate();

    // A supervisor restart: its shutdown stops the daemon, the owner runs on, and the next
    // supervisor starts a daemon that adopts the owner again.
    const firstPid = (await ask(f.home, 'status')).pid;
    expect(await ask(f.home, 'shutdown')).toMatchObject({ stopping: true });
    expect(await first.exited).toBe(0);
    await waitForExit(firstPid);
    expect(isPidAlive(restarted.pid)).toBe(false);
    expect(isPidAlive(ownerPid)).toBe(true);
    const next = startSupervisor(f.home, 'breakaway-ok', environment());
    await waitForSupervisor(f.home, next);
    const third = await daemonReady(f.home, restarted.pid);
    const reattached = await attach(f.home, third, session.id);
    expect(reattached.text()).toContain('supervised-one');
    await reattached.type("Write-Output ('super' + 'vised-two')");
    await reattached.until('supervised-two');
    reattached.ws.terminate();
    expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(owner.runtime_id);

    // The supervisor's shutdown leaves the owner running.
    expect(await ask(f.home, 'shutdown')).toMatchObject({ stopping: true });
    expect(await next.exited).toBe(0);
    expect(isPidAlive(third.pid)).toBe(false);
    expect(isPidAlive(ownerPid)).toBe(true);
  }, 420_000);

  it('ends its daemon when it is ended, and adopts a daemon that runs without a supervisor', async () => {
    const f = home();
    // A supervisor ended by its pid takes its daemon with it: libuv's kill-on-close job.
    const first = startSupervisor(f.home, 'breakaway-ok', environment());
    await waitForSupervisor(f.home, first);
    const ready = await daemonReady(f.home);
    const supervisorPid = (await ask(f.home, 'status')).pid;
    await forceKill(supervisorPid);
    await waitForExit(supervisorPid);
    await waitForExit(ready.pid);

    // A daemon started as the supervisor starts one, but by no supervisor.
    const generation = realpathSync.native(join(f.home, 'bin', 'versions', '0.0.0-test~s47'));
    const env = daemonEnvironment(environment(), f.home);
    setEnv(env, 'PUDDLE_HOME', f.home, 'win32');
    const orphan = spawn(
      join(generation, 'bin', 'node.exe'),
      [join(generation, 'daemon', 'puddled.mjs')],
      { detached: true, windowsHide: true, stdio: 'ignore', cwd: f.home, env },
    );
    orphan.unref();
    const orphanPid = orphan.pid!;
    try {
      await waitUntil(
        () => {
          try {
            return (
              (readRuntimeJson(join(f.home, 'test-daemon-ready.json')) as Ready).pid === orphanPid
            );
          } catch {
            return false;
          }
        },
        90_000,
        'the unsupervised daemon',
      );
      const next = startSupervisor(f.home, 'breakaway-ok', environment());
      await waitForSupervisor(f.home, next);
      await waitUntil(
        async () => (await services(f.home)).daemon.state === 'running',
        60_000,
        'the adopted daemon',
      );
      expect((await services(f.home)).daemon, supervisorLog(f.home)).toMatchObject({
        state: 'running',
        pid: orphanPid,
        restarts: 0,
      });
      expect(supervisorLog(f.home)).toMatch(
        new RegExp(`adopted puddled \\(pid ${orphanPid}\\), which was already running`),
      );
      expect(supervisorLog(f.home)).not.toMatch(/exited 75/);
      expect(
        daemonProcessSchema.parse(readPrivateJson(join(f.home, DAEMON_PROCESS_FILE))),
      ).toMatchObject({ pid: orphanPid, generation: '0.0.0-test~s47' });
      // It is the supervisor's now: a stop goes through host control within the grace.
      const stopped = await supervisorServiceRequest(f.home, 'stop-daemon');
      expect(stopped, supervisorLog(f.home)).toMatchObject({
        kind: 'proven',
        reply: { outcome: 'accepted', daemon: { state: 'stopped', pid: null } },
      });
      expect(supervisorLog(f.home)).not.toMatch(/did not stop in time/);
      expect(isPidAlive(orphanPid)).toBe(false);
      expect(existsSync(join(f.home, DAEMON_PROCESS_FILE))).toBe(false);
    } finally {
      if (isPidAlive(orphanPid)) await forceKill(orphanPid);
    }
  }, 300_000);
});
