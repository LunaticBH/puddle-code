import type { Server, Socket } from 'node:net';
import {
  SUPERVISOR_CONTRACT_V2,
  SUPERVISOR_CONTRACT_VERSION,
  SUPERVISOR_LINE_BYTES,
  SUPERVISOR_V2_VERBS,
  SUPERVISOR_VERBS,
  supervisorEnvelopeSchema,
  supervisorRequestSchema,
  supervisorRequestV2Schema,
  type SupervisorError,
  type SupervisorRequestV2,
  type SupervisorResponse,
  type SupervisorResponseV2,
  type SupervisorRuntime,
} from '@puddle/shared';
import { jsonLines } from '@puddle/shared/node';
import type { SupervisorAnswer } from '@puddle/shared/node/platform';
import type { OwnerOutcome } from './owners.js';
import type { ServiceOutcome, SupervisedService } from './service.js';

/**
 * The resident Windows supervisor's core (stage 2 plan, S2-8): one per home,
 * single instance on its private `supervisor` pipe, parenting the home's
 * Windows runtime owners (owners.ts). It never restarts an owner, and its
 * own exit, `shutdown` included, never ends one.
 *
 * With `services` (stage 4 plan, S4-7, private contract version 2) it also
 * parents `puddled` and the connector as systemd or launchd would
 * (service.ts, daemon.ts, connector.ts): it starts the daemon when it starts
 * (and the connector while remote access is supervised), restarts either
 * after an abnormal exit, and stops both on its own `shutdown`, while
 * owners still run on. A daemon of the home that already runs is adopted
 * rather than started beside (daemon.ts). It stays resident when its
 * daemon exits. Version 1
 * requests are answered in the version 1 shape; without `services` only
 * version 1 is spoken. The selected daemon's startup
 * (host/startup/windows.ts) starts it when no supervisor answers, and Shut
 * down (host/shutdown/windows/) asks it to exit through its own `shutdown`.
 *
 * Single instance: when the pipe is already served, the holder is asked for
 * its proof. A proven holder is this home's supervisor (exit 0); one that
 * cannot be reached may be an elevated one, left to run (exit 0, logged);
 * one that answers without the proof is a squatter (exit 1).
 */

/** What the supervisor asks of the owners it parents (WindowsOwners). */
export interface OwnerControl {
  adopt(): Promise<void>;
  start(id: string): Promise<OwnerOutcome>;
  stop(id: string): Promise<OwnerOutcome>;
  list(): SupervisorRuntime[];
  /** Starts nothing more and waits for what was already taken; owners run on. */
  close(): Promise<void>;
}

export interface SupervisorDeps {
  pid: number;
  log(line: string): void;
  /** Serve the pipe; rejects with "already active" while another server holds it. */
  listen(onConnection: (socket: Socket) => void): Promise<Server>;
  /** Who answers on the pipe that `listen` found served. */
  holder(): Promise<SupervisorAnswer['kind']>;
  /**
   * Whether this process runs in a job that would end its owners with it:
   * one that kills on close, or one its helper cannot show is safe. Asked
   * once, first, and settled before any other dependency is used, so it
   * reads the job this process was started in (main.ts takes that reading
   * at its entry, pty/entry-job.ts).
   */
  contained(): Promise<boolean>;
  /** This process's creation time, as Windows records it; null when unknown. */
  created(): Promise<number | null>;
  proof(challenge: string): string;
  owners: OwnerControl;
  /** The daemon and the connector (contract version 2); unset, only version 1 is spoken. */
  services?: SupervisorServices;
}

export interface SupervisorServices {
  daemon: Pick<SupervisedService, 'start' | 'stop' | 'close' | 'view'>;
  connector: Pick<SupervisedService, 'start' | 'stop' | 'close' | 'view'>;
  /** Whether the connector should run when the supervisor starts (its marker). */
  connectorWanted(): boolean;
}

/** How long a connection may take to send its request. */
const REQUEST_MS = 15_000;
/** How long a request may take to be answered (a stop waits for the owner and its reap). */
export const SUPERVISOR_ANSWER_MS = 120_000;

export class WindowsSupervisor {
  private server: Server | undefined;
  private stopping = false;
  private closing = false;
  private contained = true;
  private created: number | null = null;
  private ready: Promise<void> = Promise.resolve();
  private resolveDone!: (code: number) => void;
  private readonly done = new Promise<number>((resolve) => (this.resolveDone = resolve));

  constructor(private readonly deps: SupervisorDeps) {}

  /** Resolves with the supervisor's exit status. */
  async run(): Promise<number> {
    // First, before anything here may start a child (the pipe, the helper
    // behind `created`, re-adoption): a process that has started an ordinary
    // child can read as in a job of its own afterwards (`contained`).
    const contained = await this.deps.contained().catch(() => true);
    // A shutdown meanwhile has already settled the exit: never serve after it.
    if (this.closing) return this.done;
    const listened = await this.listen();
    if (typeof listened === 'number') return listened;
    this.server = listened;
    this.deps.log(`supervisor started (pid ${this.deps.pid})`);
    this.ready = (async () => {
      const created = await this.deps.created().catch(() => null);
      this.contained = contained;
      this.created = created;
      if (contained) {
        this.deps.log(
          'this supervisor runs in a job that would end its owners with it: it starts none',
        );
      }
      await this.deps.owners.adopt().catch((error: unknown) => {
        this.deps.log(`re-adoption failed: ${error instanceof Error ? error.message : error}`);
      });
    })();
    const services = this.deps.services;
    if (services) {
      // As a unit starts its process: the daemon, and the connector while remote access is supervised.
      void this.ready
        .then(async () => {
          if (this.stopping) return;
          await services.daemon.start();
          if (!this.stopping && services.connectorWanted()) await services.connector.start();
        })
        .catch((error: unknown) =>
          this.deps.log(
            `could not start the supervised services: ${error instanceof Error ? error.message : error}`,
          ),
        );
    }
    return this.done;
  }

  /** Close the pipe and exit 0. Owners run on. */
  async shutdown(reason: string): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.stopping = true;
    this.deps.log(`supervisor stopping: ${reason}`);
    const services = this.deps.services;
    if (services) {
      // Before the pipe closes, so no new supervisor starts a daemon beside the stopping one.
      await Promise.all([services.connector.close(), services.daemon.close()]);
    }
    const server = this.server;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await this.deps.owners.close();
    this.deps.log('supervisor stopped; its owners run on');
    this.resolveDone(0);
  }

  private async listen(): Promise<Server | number> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.deps.listen((socket) => this.serve(socket));
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('already active')) throw error;
      }
      const holder = await this.deps.holder();
      if (holder === 'proven') {
        this.deps.log('another supervisor already runs for this home');
        return 0;
      }
      if (holder === 'foreign') {
        this.deps.log(
          'the supervisor pipe is held by a process that cannot prove it reads this home',
        );
        return 1;
      }
      if (holder === 'unavailable' || attempt > 0) {
        this.deps.log(
          'another process holds this home’s supervisor pipe, but this one cannot reach it ' +
            '(it may run elevated): leaving the home to it',
        );
        return 0;
      }
      // `absent`: the holder has just gone; try once more.
    }
  }

  private state(
    challenge: string,
    extra: Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'> = {},
    version: number = SUPERVISOR_CONTRACT_VERSION,
  ): SupervisorResponse | SupervisorResponseV2 {
    const base: SupervisorResponse = {
      t: 'supervisor',
      v: SUPERVISOR_CONTRACT_VERSION,
      proof: this.deps.proof(challenge),
      pid: this.deps.pid,
      created_at_ms: this.created,
      stopping: this.stopping,
      contained: this.contained,
      ...extra,
    };
    const services = this.deps.services;
    if (version !== SUPERVISOR_CONTRACT_V2 || !services) return base;
    return {
      ...base,
      v: SUPERVISOR_CONTRACT_V2,
      daemon: services.daemon.view(),
      connector: services.connector.view(),
    };
  }

  /** The verbs of a contract version this supervisor speaks; null for another version. */
  private verbs(version: number): readonly string[] | null {
    if (version === SUPERVISOR_CONTRACT_VERSION) return SUPERVISOR_VERBS;
    if (version === SUPERVISOR_CONTRACT_V2 && this.deps.services) return SUPERVISOR_V2_VERBS;
    return null;
  }

  private serve(socket: Socket): void {
    socket.setTimeout(REQUEST_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let used = false;
    const answer = (reply: SupervisorResponse | SupervisorResponseV2 | SupervisorError) => {
      if (!socket.destroyed) socket.end(JSON.stringify(reply) + '\n');
    };
    const stop = jsonLines(
      socket,
      (value) => {
        if (used) return socket.destroy();
        used = true;
        const envelope = supervisorEnvelopeSchema.safeParse(value);
        if (!envelope.success) return socket.destroy();
        const { challenge } = envelope.data;
        const error = (code: SupervisorError['code']) =>
          answer({ t: 'error', proof: this.deps.proof(challenge), code });
        const version = envelope.data.v;
        const verbs = this.verbs(version);
        if (!verbs || !verbs.includes(envelope.data.t)) return error('unsupported');
        const request =
          version === SUPERVISOR_CONTRACT_V2
            ? supervisorRequestV2Schema.safeParse(value)
            : supervisorRequestSchema.safeParse(value);
        if (!request.success) return error('invalid_request');
        socket.setTimeout(SUPERVISOR_ANSWER_MS);
        void this.handle(request.data).then(
          (extra) => answer(this.state(challenge, extra, version)),
          (failure: unknown) => {
            this.deps.log(
              `request ${request.data.t} failed: ${failure instanceof Error ? failure.message : failure}`,
            );
            answer(
              this.state(challenge, { outcome: 'refused', message: 'internal error' }, version),
            );
          },
        );
      },
      () => socket.destroy(),
      SUPERVISOR_LINE_BYTES,
    );
    socket.on('close', stop);
  }

  private async handle(
    request: ReturnType<typeof supervisorRequestSchema.parse> | SupervisorRequestV2,
  ): Promise<Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'>> {
    await this.ready;
    switch (request.t) {
      case 'status':
      case 'daemon':
        return {};
      case 'start-daemon':
      case 'start-connector': {
        if (this.stopping) return { outcome: 'refused', message: 'supervisor stopping' };
        const services = this.deps.services!;
        const service = request.t === 'start-daemon' ? services.daemon : services.connector;
        return serviceFields(await service.start());
      }
      case 'stop-daemon':
        return serviceFields(await this.deps.services!.daemon.stop());
      case 'stop-connector':
        return serviceFields(await this.deps.services!.connector.stop());
      case 'runtimes':
        return { runtimes: this.deps.owners.list() };
      case 'shutdown':
        // Answered with `stopping` set; the pipe closes after this answer.
        setImmediate(() => void this.shutdown('shutdown requested over the supervisor pipe'));
        this.stopping = true;
        return {};
      case 'start-runtime': {
        if (this.stopping) return { outcome: 'refused', message: 'supervisor stopping' };
        if (this.contained) {
          return {
            outcome: 'refused',
            message: 'contained: the supervisor runs in a job that would end its owners',
          };
        }
        return outcomeFields(await this.deps.owners.start(request.runtime_id));
      }
      case 'stop-runtime':
        return outcomeFields(await this.deps.owners.stop(request.runtime_id));
    }
  }
}

function serviceFields(
  result: ServiceOutcome,
): Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'> {
  return {
    outcome: result.outcome,
    ...(result.message === undefined ? {} : { message: result.message.slice(0, 512) }),
  };
}

function outcomeFields(
  result: OwnerOutcome,
): Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'> {
  return {
    outcome: result.outcome,
    ...(result.message === undefined ? {} : { message: result.message.slice(0, 512) }),
    ...(result.runtime === undefined ? {} : { runtimes: [result.runtime] }),
  };
}
