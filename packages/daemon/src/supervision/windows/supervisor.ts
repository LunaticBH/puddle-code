import type { Server, Socket } from 'node:net';
import {
  SUPERVISOR_CONTRACT_VERSION,
  SUPERVISOR_LINE_BYTES,
  SUPERVISOR_VERBS,
  supervisorEnvelopeSchema,
  supervisorRequestSchema,
  type SupervisorError,
  type SupervisorResponse,
  type SupervisorRuntime,
} from '@puddle/shared';
import { jsonLines } from '@puddle/shared/node';
import type { SupervisorAnswer } from '@puddle/shared/node/platform';
import type { OwnerOutcome } from './owners.js';

/**
 * The resident Windows supervisor's core (stage 2 plan, S2-8): one per home,
 * single instance on its private `supervisor` pipe, parenting the home's
 * Windows runtime owners (owners.ts). It never restarts an owner, and its
 * own exit, `shutdown` included, never ends one. In this stage it does not
 * supervise the daemon or the connector, and nothing starts it
 * automatically: that is stage 4's.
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
   * one that kills on close, or one its helper cannot show is safe.
   */
  contained(): Promise<boolean>;
  /** This process's creation time, as Windows records it; null when unknown. */
  created(): Promise<number | null>;
  proof(challenge: string): string;
  owners: OwnerControl;
}

/** How long a connection may take to send its request. */
const REQUEST_MS = 15_000;
/** How long a request may take to be answered (a stop waits for the owner and its reap). */
const ANSWER_MS = 120_000;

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
    const listened = await this.listen();
    if (typeof listened === 'number') return listened;
    this.server = listened;
    this.deps.log(`supervisor started (pid ${this.deps.pid})`);
    this.ready = (async () => {
      const [contained, created] = await Promise.all([
        this.deps.contained().catch(() => true),
        this.deps.created().catch(() => null),
      ]);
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
    return this.done;
  }

  /** Close the pipe and exit 0. Owners run on. */
  async shutdown(reason: string): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.stopping = true;
    this.deps.log(`supervisor stopping: ${reason}`);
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
  ): SupervisorResponse {
    return {
      t: 'supervisor',
      v: SUPERVISOR_CONTRACT_VERSION,
      proof: this.deps.proof(challenge),
      pid: this.deps.pid,
      created_at_ms: this.created,
      stopping: this.stopping,
      contained: this.contained,
      ...extra,
    };
  }

  private serve(socket: Socket): void {
    socket.setTimeout(REQUEST_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let used = false;
    const answer = (reply: SupervisorResponse | SupervisorError) => {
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
        if (
          envelope.data.v !== SUPERVISOR_CONTRACT_VERSION ||
          !(SUPERVISOR_VERBS as readonly string[]).includes(envelope.data.t)
        )
          return error('unsupported');
        const request = supervisorRequestSchema.safeParse(value);
        if (!request.success) return error('invalid_request');
        socket.setTimeout(ANSWER_MS);
        void this.handle(request.data).then(
          (extra) => answer(this.state(challenge, extra)),
          (failure: unknown) => {
            this.deps.log(
              `request ${request.data.t} failed: ${failure instanceof Error ? failure.message : failure}`,
            );
            answer(this.state(challenge, { outcome: 'refused', message: 'internal error' }));
          },
        );
      },
      () => socket.destroy(),
      SUPERVISOR_LINE_BYTES,
    );
    socket.on('close', stop);
  }

  private async handle(
    request: ReturnType<typeof supervisorRequestSchema.parse>,
  ): Promise<Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'>> {
    await this.ready;
    switch (request.t) {
      case 'status':
        return {};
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

function outcomeFields(
  result: OwnerOutcome,
): Pick<SupervisorResponse, 'runtimes' | 'outcome' | 'message'> {
  return {
    outcome: result.outcome,
    ...(result.message === undefined ? {} : { message: result.message.slice(0, 512) }),
    ...(result.runtime === undefined ? {} : { runtimes: [result.runtime] }),
  };
}
