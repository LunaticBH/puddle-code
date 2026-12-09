import { spawn, fork, execFileSync, type ChildProcess, type ForkOptions } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { frontendStatusSchema, type WsServerMessage } from '@puddle/shared';
import { findFreePort } from '../src/lib/transport/net.js';

export const root = fileURLToPath(new URL('../../../', import.meta.url));
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export async function until<T>(
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  timeout = 30_000,
): Promise<T> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (accept(value)) return value;
    await sleep(50);
  }
  throw new Error('Readiness deadline exceeded');
}
export function env(home: string): NodeJS.ProcessEnv {
  // Deliberate allowlist: no inherited orchestration, account or agent credentials.
  return {
    PATH: process.env.PATH,
    SHELL: '/bin/sh',
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    PUDDLE_HOME: home,
  };
}
export async function stop(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill(signal);
  await new Promise<void>((resolve) => child.once('exit', () => resolve()));
}
export async function startFixtureDaemon(home: string, extra: NodeJS.ProcessEnv = {}) {
  const daemon = fork(resolve(root, 'packages/cli/e2e/fixtures/daemon.mjs'), {
    // fork passes its options to spawn, which honours windowsHide; the
    // ForkOptions type does not list it.
    windowsHide: true,
    env: { ...env(home), ...extra },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  } as ForkOptions);
  let daemonLog = '';
  daemon.stdout!.on('data', (c) => (daemonLog += String(c)));
  daemon.stderr!.on('data', (c) => (daemonLog += String(c)));
  const port = await new Promise<number>((resolve, reject) => {
    daemon.once('message', (value) => resolve((value as { port: number }).port));
    daemon.once('exit', () => reject(new Error('Fixture daemon failed: ' + daemonLog)));
  });
  return { daemon, port };
}
export async function fixture(
  options: {
    caCert?: string;
    prepare?: (home: string) => void | Promise<void>;
    daemonEnv?: NodeJS.ProcessEnv;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-auth-e2e-'));
  // Installed files the frontend reads at launch, written before anything starts.
  await options.prepare?.(home);
  const { daemon, port } = await startFixtureDaemon(home, options.daemonEnv);
  const uiPort = await findFreePort();
  const origin = `http://localhost:${uiPort}`;
  const launch = () => {
    const child = spawn(
      process.execPath,
      [
        resolve(root, 'packages/cli/dist/index.js'),
        'launch',
        '--foreground',
        '--no-browser',
        '--no-upgrade',
        '--port',
        String(uiPort),
      ],
      {
        windowsHide: true,
        env: { ...env(home), ...(options.caCert ? { NODE_EXTRA_CA_CERTS: options.caCert } : {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (c) => (output += String(c)));
    child.stderr.on('data', (c) => (output += String(c)));
    return { child, output: () => output };
  };
  const frontend = launch();
  const invitation = await until(
    () => /#invite=(iv_[a-f0-9]{64})/.exec(frontend.output())?.[1],
    (value) => !!value,
  );
  const exchange = async (value: string) =>
    fetch(`${origin}/frontend/bootstrap`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ invitation: value }),
    });
  const response = await exchange(invitation!);
  if (!response.ok) throw new Error('Invitation exchange failed');
  const credential = ((await response.json()) as { credential: string }).credential;
  const req = (path: string, init: RequestInit = {}, cred = credential) =>
    fetch(origin + path, {
      ...init,
      headers: {
        origin,
        authorization: `Bearer ${cred}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    });
  return {
    home,
    daemon,
    port,
    uiPort,
    origin,
    frontend,
    credential,
    invitation: invitation!,
    exchange,
    launch,
    req,
    state: async () => frontendStatusSchema.parse(await (await req('/frontend/status')).json()),
    registry: () =>
      JSON.parse(readFileSync(join(home, 'cockpits/local.json'), 'utf8')) as {
        pid: number;
        launcherPath: string;
        nonce: string;
      },
    async close() {
      // A refresh created a different process; stop the registered replacement too.
      try {
        const record = this.registry();
        if (record.pid !== frontend.child.pid) process.kill(record.pid, 'SIGTERM');
      } catch {
        /* Already stopped. */
      }
      await stop(frontend.child);
      await stop(daemon);
    },
  };
}
export async function websocket(origin: string, credential: string) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
  const messages: WsServerMessage[] = [];
  ws.on('message', (raw) => messages.push(JSON.parse(String(raw)) as WsServerMessage));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ t: 'auth', token: credential }));
  await until(() => messages.some((m) => m.t === 'authenticated'), Boolean);
  return {
    ws,
    messages,
    send: (message: object) => ws.send(JSON.stringify(message)),
    close: () => ws.terminate(),
  };
}
export function repository(home: string): string {
  const path = join(home, 'repo');
  mkdirSync(path);
  execFileSync('git', ['init', '-b', 'main', path], { windowsHide: true, stdio: 'ignore' });
  execFileSync(
    'git',
    [
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Initial fixture',
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  return path;
}

export async function createSession(f: Awaited<ReturnType<typeof fixture>>) {
  const post = async (path: string, body: object) => {
    const response = await f.req(path, { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<Record<string, string | number>>;
  };
  const profile = await post('/api/profiles', { name: 'test' });
  const repo = await post('/api/repos', { path: repository(f.home) });
  const project = await post('/api/projects', {
    name: 'fixture',
    profile_id: profile.id,
    repo_id: repo.id,
  });
  const account = await post('/api/accounts', {
    profile_id: profile.id,
    agent_type: 'fake',
    label: 'test',
  });
  return post('/api/sessions', {
    project_id: project.id,
    account_id: account.id,
    separate_branch: false,
    separate_directory: false,
  });
}
