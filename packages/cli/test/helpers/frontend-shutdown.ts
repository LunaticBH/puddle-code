import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, vi } from 'vitest';
import {
  type HostShutdownAttempt,
  type HostShutdownCommand,
  type HostShutdownReply,
  type HostShutdownServicesResult,
} from '@puddle/shared';
import { ipcPath } from '@puddle/shared/node';
import {
  releaseFiles,
  versionFixture,
  type ReleaseFixture,
} from '../../../shared/test/helpers/version.js';
import {
  startHostControl,
  type HostShutdownControl,
} from '../../../daemon/src/security/control.js';
import { LeaseRegistry } from '../../../daemon/src/security/leases.js';
import { HostConnection } from '../../src/lib/auth/connection-authority.js';
import {
  FrontendShutdown,
  type FrontendShutdownOptions,
} from '../../src/lib/host/shutdown/engine.js';
import type { Transport } from '../../src/lib/transport/transport.js';

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

/**
 * The daemon half as P1a answers it, held in memory. Each command records the channel
 * that carried it, and `release` records the channel whose socket closed.
 */
export class FakeShutdownDaemon implements HostShutdownControl {
  readonly commands: Array<{ command: HostShutdownCommand; channel: object }> = [];
  readonly released: object[] = [];
  readonly sessions = [randomUUID(), randomUUID()];
  attempt: (HostShutdownAttempt & { channel: object; servicesStopping: boolean }) | null = null;
  /** Status polls the loop answers `stopping` before it settles. */
  stoppingPolls = 1;
  settleAs: 'sessions_stopped' | 'incomplete' = 'sessions_stopped';
  /** Withheld before the daemon decides on stop-sessions, to test a browser that leaves. */
  acceptance: Promise<void> = Promise.resolve();
  servicesStopping: HostShutdownReply | null = null;
  /** Answers exit-daemon in place of the daemon's own checks, when set. */
  exitDaemon: HostShutdownReply | null = null;
  /** Called when an exit is accepted, as the daemon would begin its close. */
  onExit: (() => void) | null = null;
  onStatus: (() => void) | null = null;

  review(): HostShutdownReply {
    return {
      kind: 'review',
      review: {
        availability: 'ready',
        refusal: null,
        pending_attempt_id: null,
        review_id: randomUUID(),
        fingerprint: 'f'.repeat(64),
        owners: this.sessions.map((session_id, index) => ({
          session_id,
          profile_id: '0123456789',
          project_id: 'abcdef0123',
          kind: 'agent',
          title: `Session ${index}`,
          status: index === 0 ? 'running' : 'waiting_input',
          working: index === 0,
          agent_hint: null,
          huddle_lifecycle: null,
          blocker: null,
        })),
        daemon_work: { kernels: 0, programmes: 0, compilations: 0, terminals: 0 },
        supervisor: 'systemd',
        connector: 'running',
      },
    };
  }

  private reply(): HostShutdownReply {
    const { channel: _channel, servicesStopping: _stopping, ...attempt } = this.attempt!;
    return { kind: 'attempt', attempt };
  }

  async execute(
    command: HostShutdownCommand,
    authorised: () => boolean,
    channel: object,
  ): Promise<HostShutdownReply> {
    this.commands.push({ command, channel });
    switch (command.action) {
      case 'review':
        return this.review();
      case 'stop-sessions':
        await this.acceptance;
        // As the daemon: synchronous from the authority check to the attempt's creation.
        if (!authorised()) return { kind: 'error', code: 'rejected' };
        if (this.attempt) return { kind: 'error', code: 'busy' };
        this.attempt = {
          attempt_id: command.attempt_id,
          phase: 'stopping',
          owners: this.sessions.map((session_id) => ({
            session_id,
            outcome: 'planned',
            reason: null,
          })),
          channel,
          servicesStopping: false,
        };
        return this.reply();
      case 'status':
        this.onStatus?.();
        if (this.attempt?.attempt_id !== command.attempt_id)
          return { kind: 'error', code: 'unavailable' };
        if (this.attempt.phase === 'stopping' && this.stoppingPolls-- <= 0) {
          this.attempt.phase = this.settleAs;
          this.attempt.owners = this.attempt.owners.map((owner, index) =>
            this.settleAs === 'incomplete' && index === 0
              ? { ...owner, outcome: 'not_stopped', reason: 'unconsented_work' }
              : { ...owner, outcome: 'stopped' },
          );
        }
        return this.reply();
      case 'services-stopping':
        if (this.servicesStopping) return this.servicesStopping;
        if (
          this.attempt?.attempt_id !== command.attempt_id ||
          this.attempt.channel !== channel ||
          this.released.includes(channel)
        )
          return { kind: 'error', code: 'rejected' };
        this.attempt.servicesStopping = true;
        return this.reply();
      case 'exit-daemon':
        if (this.exitDaemon) return this.exitDaemon;
        if (
          this.attempt?.attempt_id !== command.attempt_id ||
          this.attempt.channel !== channel ||
          !this.attempt.servicesStopping ||
          this.released.includes(channel) ||
          this.sent('exit-daemon').length > 1
        )
          return { kind: 'error', code: 'rejected' };
        this.onExit?.();
        return this.reply();
      case 'abandon':
        if (this.attempt?.attempt_id !== command.attempt_id)
          return { kind: 'error', code: 'rejected' };
        if (this.attempt.servicesStopping && this.attempt.channel !== channel)
          return { kind: 'error', code: 'rejected' };
        // Mid-loop, the owners not yet reached stay planned.
        if (this.attempt.phase === 'stopping') this.attempt.phase = 'incomplete';
        return this.reply();
    }
  }

  release(channel: object): void {
    this.released.push(channel);
  }

  /** Commands of one kind, in order. */
  sent(action: HostShutdownCommand['action']) {
    return this.commands.filter((entry) => entry.command.action === action);
  }
}

export const servicesResult = (
  attempt_id: string,
  fields: Partial<HostShutdownServicesResult> = {},
): HostShutdownServicesResult => ({
  attempt_id,
  refusal: null,
  supervisor: 'systemd',
  journal: 'present',
  actions: [
    { name: 'stop-connector', state: 'finished' },
    { name: 'stop-daemon', state: 'finished' },
    { name: 'restore-connector', state: 'planned' },
  ],
  connector: 'stopped',
  daemon: 'stopped',
  ...fields,
});

/**
 * Where the fixture's home is made. On Windows a home outside the user's profile has its
 * ACL checked through PowerShell the first time a process opens it, about 7.5 s here,
 * so the fixture makes its home inside the profile the CLI project's process guard gives
 * each worker, as a default home is. Nowhere else: never the real profile.
 */
function homeRoot(): string {
  const profile = process.env.PUDDLE_TEST_PROFILE_DIR;
  return process.platform === 'win32' && profile ? profile : tmpdir();
}

type HelperVerb = 'inspect' | 'stop' | 'withdraw';
type HelperAnswer = (attempt: string) => HostShutdownServicesResult | 'lost';

/**
 * A real private host-control socket in a temporary home, with the daemon half faked.
 * The transport scripts the selected helper: no command reaches a real service manager.
 */
export async function frontendShutdownFixture(
  options: {
    /** The running daemon's fork counter: this build's unless set. */
    fork?: number;
    marker?: string | null;
    /** The selected release's metadata: this build's unless set. */
    release?: ReleaseFixture;
    engine?: Partial<FrontendShutdownOptions>;
    /** The platform the transport reports for the host. */
    hostPlatform?: NodeJS.Platform;
    /** A Windows home's marker as its operations read it: `task` unless set. */
    windowsMarker?: string | null;
  } = {},
) {
  const home = mkdtempSync(join(homeRoot(), 'puddle-shutdown-frontend-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const daemon = new FakeShutdownDaemon();
  const registry = new LeaseRegistry();
  cleanup.push(() => registry.dispose());
  let available = true;
  /** Messages refused while the daemon is unavailable: on a fresh channel, its open. */
  let refused = 0;
  const create = vi.spyOn(registry, 'create');
  const stopControl = await startHostControl(
    home,
    registry,
    () => {
      if (!available) {
        refused++;
        return null;
      }
      return {
        port: 7434,
        version: versionFixture({
          version: '0.4.37',
          ...(options.fork === undefined ? {} : { fork: options.fork }),
        }),
      };
    },
    undefined,
    undefined,
    daemon,
  );
  cleanup.push(stopControl);
  const helper: Record<HelperVerb, HelperAnswer> = {
    inspect: (attempt) =>
      servicesResult(attempt, {
        journal: 'absent',
        actions: [],
        daemon: 'running',
        connector: 'running',
      }),
    stop: (attempt) => servicesResult(attempt),
    withdraw: (attempt) =>
      servicesResult(attempt, {
        supervisor: 'nohup',
        refusal: 'attempt_exists',
        actions: [{ name: 'stop-daemon', state: 'skipped' }],
        connector: 'absent',
        daemon: 'running',
      }),
  };
  /** Each helper run, with the channels the daemon had seen close by then. */
  const helperCalls: Array<{
    verb: HelperVerb;
    attempt: string;
    released: object[];
    /** Whether the engine's newest channel was still open on its own side. */
    attemptOpen: boolean;
  }> = [];
  /** Every channel the engine opened, for a review, an abandon or an attempt. */
  const connections: HostConnection[] = [];
  const release = releaseFiles(options.release);
  const answerHelper = (flag: string, attempt: string) => {
    const verb: HelperVerb =
      flag === 'stop-services' ? 'stop' : flag === 'withdraw-exit' ? 'withdraw' : 'inspect';
    helperCalls.push({
      verb,
      attempt,
      released: [...daemon.released],
      attemptOpen: connections.at(-1)?.state === 'ready',
    });
    const answer = helper[verb](attempt);
    if (answer === 'lost') return { code: -1, stdout: '', stderr: '/private/path SECRET' };
    return { code: 0, stdout: JSON.stringify(answer), stderr: '' };
  };
  const exec = vi.fn(async (command: string) => {
    for (const name of ['HOST_CAPABILITIES.json', 'FORK_CAPABILITIES.json'] as const)
      if (command.includes(name)) {
        const text = release[name];
        return text === null
          ? { code: 3, stdout: '', stderr: '' }
          : { code: 0, stdout: text, stderr: '' };
      }
    const match =
      /--(inspect-shutdown|stop-services|withdraw-exit) --attempt ([0-9a-f-]{36})$/.exec(command);
    if (!match) throw new Error(`Unexpected host command: ${command}`);
    return answerHelper(match[1]!, match[2]!);
  });
  /**
   * A local Windows home's operations (P5b): the marker, the selected release's capabilities
   * and its helper run as argv. Nothing reaches a real home, supervisor or process.
   */
  const windows = {
    supervisorMarker: vi.fn(async () => {
      const marker = options.windowsMarker === undefined ? 'task' : options.windowsMarker;
      return marker === 'task' || marker === 'detached' ? marker : null;
    }),
    readSelectedFile: vi.fn(async (name: string) =>
      name === 'HOST_CAPABILITIES.json' || name === 'FORK_CAPABILITIES.json' ? release[name] : null,
    ),
    runSelectedHelper: vi.fn(async (args: readonly string[], _timeoutMs: number) => {
      const [flag, attemptFlag, attempt] = args;
      if (
        args.length !== 3 ||
        attemptFlag !== '--attempt' ||
        !/^--(inspect-shutdown|stop-services|withdraw-exit)$/.test(flag ?? '')
      )
        throw new Error(`Unexpected helper argv: ${args.join(' ')}`);
      return answerHelper(flag!.slice(2), attempt!);
    }),
  };
  // A local transport opens the private socket under PUDDLE_HOME.
  vi.stubEnv('PUDDLE_HOME', home);
  cleanup.push(() => {
    vi.unstubAllEnvs();
  });
  const transport: Transport = {
    kind: 'local',
    label: 'fixture-host',
    ...(options.hostPlatform ? { hostPlatform: options.hostPlatform } : {}),
    exec,
    openChannel: () => connect(ipcPath(home, 'host')),
    readFile: vi.fn(async (path: string) =>
      path.endsWith('/supervisor')
        ? options.marker === undefined
          ? 'systemd\n'
          : options.marker
        : null,
    ),
    copyTo: async () => {
      throw new Error('Not used');
    },
    dispose() {},
  };
  const authority = new HostConnection(transport);
  cleanup.push(() => authority.close());
  await authority.establish();
  const engine = new FrontendShutdown(transport, authority, {
    // Paces the engine's status reads; no test waits on it for time to pass.
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1))),
    connect: () => {
      const connection = new HostConnection(transport);
      connections.push(connection);
      return connection;
    },
    ...(options.hostPlatform === 'win32' ? { windows } : {}),
    ...options.engine,
  });
  cleanup.push(() => engine.settled());
  return {
    home,
    daemon,
    registry,
    helper,
    helperCalls,
    connections,
    exec,
    windows,
    /** Channels that reached the daemon's open, answered or refused. */
    opens: () => create.mock.calls.length + refused,
    stopControl,
    transport,
    authority,
    engine,
    setAvailable(value: boolean) {
      available = value;
    },
    cleanup(close: () => void | Promise<void>) {
      cleanup.push(close);
    },
  };
}
