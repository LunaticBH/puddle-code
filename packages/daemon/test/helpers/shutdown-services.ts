import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CompilationCommand,
  CompilationCommandRunner,
} from '../../src/compilation/process.js';
import type { ShutdownServiceOptions } from '../../src/host/shutdown/services.js';
import { acquireHostClaim } from '../../src/security/claims.js';
import { launchdObservation, systemdObservation } from './host-supervision.js';

type Component = 'daemon' | 'connector';

/**
 * A temporary home and a scripted service manager. Every supervisor command goes through
 * the injected runner: no test reaches systemctl or launchctl, and no PID is signalled.
 */
export function shutdownServicesFixture(kind: 'systemd' | 'launchd' = 'systemd') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-shutdown-services-'));
  const userHome = join(home, 'user');
  const root = join(home, 'bin/versions/0.4.0~ABC123');
  mkdirSync(join(root, 'bin'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'daemon'), { mode: 0o700 });
  symlinkSync(root, join(home, 'bin/current'));
  writeFileSync(join(home, 'supervisor'), kind, { mode: 0o600 });
  const uid = process.getuid!();
  const domain = `gui/${uid}`;
  const names: Record<Component, string> =
    kind === 'systemd'
      ? { daemon: 'puddled.service', connector: 'puddle-connector.service' }
      : { daemon: 'dev.puddle.puddled', connector: 'dev.puddle.connector' };
  const definitions: Record<Component, string> =
    kind === 'systemd'
      ? {
          daemon: join(userHome, '.config/systemd/user', names.daemon),
          connector: join(userHome, '.config/systemd/user', names.connector),
        }
      : {
          daemon: join(userHome, 'Library/LaunchAgents', `${names.daemon}.plist`),
          connector: join(userHome, 'Library/LaunchAgents', `${names.connector}.plist`),
        };
  const plist = (component: Component) => ({
    Label: names[component],
    ProgramArguments:
      component === 'connector'
        ? [join(home, 'bin/current/bin/node'), join(home, 'bin/current/daemon/connector.mjs')]
        : [join(home, 'bin/current/puddled')],
    EnvironmentVariables: { PRESERVE: 'private fixture value' },
  });
  for (const component of ['daemon', 'connector'] as const) {
    mkdirSync(join(definitions[component], '..'), { recursive: true, mode: 0o700 });
    writeFileSync(
      definitions[component],
      kind === 'systemd' ? `[Service]\nExisting=${component}\n` : JSON.stringify(plist(component)),
      { mode: 0o600 },
    );
  }
  const state = {
    running: { daemon: true, connector: true } as Record<Component, boolean>,
    pid: { daemon: 424_242, connector: 535_353 } as Record<Component, number>,
    /** The stop takes effect but its reply is lost. */
    lost: new Set<Component>(),
    /** The stop is acknowledged but the service never stops. */
    stuck: new Set<Component>(),
    /** The daemon exits but keeps its controller claim (a failed drain). */
    keepsController: false,
    /** The connector's unit or plist now differs from the reviewed one. */
    changed: new Set<Component>(),
    startLost: false,
    onStop: (_component: Component) => {},
    /** Called after a systemd definition read has been answered. */
    onCat: (_component: Component) => {},
  };
  writeFileSync(join(home, 'runtime.json'), JSON.stringify({ port: 7434, pid: state.pid.daemon }));
  let controller: { release(): void } | null = acquireHostClaim(home, 'daemon-controller');
  const componentOf = (name: string | undefined): Component | null =>
    name === names.daemon || name === `${domain}/${names.daemon}`
      ? 'daemon'
      : name === names.connector || name === `${domain}/${names.connector}`
        ? 'connector'
        : null;
  const stop = (component: Component) => {
    state.onStop(component);
    if (state.stuck.has(component)) return;
    state.running[component] = false;
    if (component === 'daemon' && !state.keepsController) {
      controller?.release();
      controller = null;
    }
  };
  const commands: CompilationCommand[] = [];
  const run: CompilationCommandRunner = async (command) => {
    commands.push(command);
    const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
    if (command.file === '/usr/bin/plutil') {
      const path = command.args.at(-1)!;
      const component = path === definitions.daemon ? 'daemon' : 'connector';
      return ok(JSON.stringify(plist(component)));
    }
    if (kind === 'systemd') {
      const action = command.args[1];
      const component = componentOf(command.args.at(-1));
      if (action === 'show' && command.args.includes('--property=Version'))
        return ok('Version=255\n');
      if (action === 'cat' && component) {
        const stdout = state.changed.has(component)
          ? 'changed'
          : `[Service]\nExisting=${component}\n`;
        state.onCat(component);
        return ok(stdout);
      }
      if (action === 'show' && component) {
        if (state.running[component])
          return ok(systemdObservation(state.pid[component], names[component]));
        let stdout = `Id=${names[component]}\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nNeedDaemonReload=no\n`;
        if (command.args.some((arg) => arg.includes(',Result'))) stdout += 'Result=success\n';
        return ok(stdout);
      }
      if (action === 'stop' && component) {
        stop(component);
        if (state.lost.has(component)) throw new Error('Stop reply lost');
        return ok();
      }
      if (action === 'start' && component) {
        state.running[component] = true;
        if (state.startLost) throw new Error('Start reply lost');
        return ok();
      }
      return { exitCode: 2, stdout: '', stderr: 'unexpected' };
    }
    const action = command.args[0];
    if (action === 'managername') return ok('Aqua\n');
    if (action === 'manageruid') return ok(`${uid}\n`);
    if (action === 'print-disabled') return ok();
    const component = componentOf(command.args[1]);
    if (action === 'print' && component)
      return state.running[component] ? ok() : { exitCode: 113, stdout: '', stderr: '' };
    if (action === 'list')
      return ok(
        (['daemon', 'connector'] as const)
          .filter((item) => state.running[item])
          .map((item) => launchdObservation(state.pid[item], names[item]).split('\n').at(-2))
          .join('\n') + '\n',
      );
    if (action === 'bootout' && component) {
      stop(component);
      if (state.lost.has(component)) throw new Error('Bootout reply lost');
      return ok();
    }
    if (action === 'bootstrap') {
      const target = command.args[2] === definitions.daemon ? 'daemon' : 'connector';
      state.running[target] = true;
      if (state.startLost) throw new Error('Bootstrap reply lost');
      return ok();
    }
    return { exitCode: 2, stdout: '', stderr: 'unexpected' };
  };
  let clock = 0;
  const options: ShutdownServiceOptions = {
    platform: kind === 'systemd' ? 'linux' : 'darwin',
    uid,
    userHome,
    run,
    connectorManager: async () => (state.running.connector ? { pid: state.pid.connector } : null),
    bootIdentity: async () => boot.current,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  const boot = { current: randomUUID() as string | null };
  const stops = () =>
    commands
      .filter(({ args }) => args.includes('stop') || args.includes('bootout'))
      .map(({ args }) => componentOf(args.at(-1)));
  const starts = () =>
    commands
      .filter(({ args }) => args.includes('start') || args.includes('bootstrap'))
      .map(({ args }) =>
        kind === 'systemd'
          ? componentOf(args.at(-1))
          : args.at(-1) === definitions.daemon
            ? 'daemon'
            : 'connector',
      );
  const mutations = () =>
    commands.filter(({ args }) =>
      ['stop', 'bootout', 'start', 'bootstrap', 'disable', 'enable', 'reset-failed'].some((verb) =>
        args.includes(verb),
      ),
    );
  /** The daemon starts again, as the next explicit launch would, holding its claim. */
  const relaunch = () => {
    state.running.daemon = true;
    state.pid.daemon += 1;
    writeFileSync(
      join(home, 'runtime.json'),
      JSON.stringify({ port: 7434, pid: state.pid.daemon }),
    );
    controller = acquireHostClaim(home, 'daemon-controller');
  };
  /** A detached daemon runs its own close (P4): its controller claim is released. */
  const exitDaemon = () => {
    state.running.daemon = false;
    controller?.release();
    controller = null;
  };
  const journal = (attempt: string) =>
    JSON.parse(readFileSync(join(home, 'shutdown/attempts', `${attempt}.json`), 'utf8')) as {
      actions: Array<{ action: string; state: string }>;
      boot_id: string | null;
    };
  return {
    home,
    root,
    kind,
    names,
    definitions,
    state,
    boot,
    commands,
    options,
    stops,
    starts,
    mutations,
    relaunch,
    exitDaemon,
    journal,
    journalExists: (attempt: string) =>
      existsSync(join(home, 'shutdown/attempts', `${attempt}.json`)),
    close() {
      controller?.release();
      rmSync(home, { recursive: true, force: true });
    },
  };
}
