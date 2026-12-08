import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  HOST_SHUTDOWN_FEATURE,
  frontendShutdownRequestSchema,
  frontendShutdownReviewSchema,
  supportsApplicationFeature,
  type FrontendDaemonStop,
  type FrontendShutdownProgress,
  type FrontendShutdownRequest,
  type FrontendShutdownReview,
  type HostShutdownReply,
} from '@puddle/shared';
import type { HostControlClient } from '@puddle/shared/node/host-control';
import { HostConnection } from '../../auth/connection-authority.js';
import type { DaemonLease } from '../../connection/frontend.js';
import { hostPaths } from '../../paths.js';
import type { Transport } from '../../transport/transport.js';
import { continueAttempt, type AttemptConnection, type AttemptRun } from './attempt.js';
import {
  selectedShutdownHelper,
  UnsupportedShutdownHelper,
  type ShutdownHelper,
} from './helper.js';
import { checkingProgress, refusedProgress, sessionsProgress } from './progress.js';
import { preflightRefusal, refineReview } from './review.js';

/** A route answer without detail: the code names what happened, never why. */
export class ShutdownRouteError extends Error {
  constructor(
    readonly status: 401 | 409 | 503,
    readonly code: string,
  ) {
    super(code);
    this.name = 'ShutdownRouteError';
  }
}

type MainAuthority = Pick<
  HostControlClient,
  'state' | 'generation' | 'version' | 'onChange' | 'establish' | 'pause' | 'resume'
>;

export interface FrontendShutdownOptions {
  /** Present only for the SSH-attached daemon this frontend holds. */
  lease?: DaemonLease;
  helper?: ShutdownHelper;
  /** Each attempt and each read opens its own channel. */
  connect?: () => AttemptConnection;
  sleep?: (ms: number) => Promise<void>;
}

/** Results kept for GET ?attempt, newest last. */
const RUN_LIMIT = 8;

/**
 * Shut down for one local/SSH frontend (28.57). The browser's request matters only until
 * the daemon accepts. After that the attempt runs to its end on its own channel.
 */
export class FrontendShutdown {
  private readonly runs = new Map<string, AttemptRun>();
  private readonly helper: ShutdownHelper;
  private readonly connect: () => AttemptConnection;
  private readonly sleep: (ms: number) => Promise<void>;
  private active: AttemptRun | null = null;
  private continuation: Promise<void> | null = null;
  private stoppedOnRequest = false;
  private probing: Promise<void> | null = null;
  /** The supervisor marker read for one control generation. */
  private marker: { generation: string | null; value: Promise<FrontendDaemonStop> } | null = null;

  constructor(
    private readonly transport: Transport,
    private readonly authority: MainAuthority,
    private readonly options: FrontendShutdownOptions = {},
  ) {
    this.helper = options.helper ?? selectedShutdownHelper(transport);
    this.connect = options.connect ?? (() => new HostConnection(transport));
    this.sleep = options.sleep ?? ((ms) => delay(ms));
    authority.onChange(() => {
      if (authority.generation !== null && this.marker?.generation !== authority.generation)
        this.marker = null;
      // The daemon answers again, after a probe or a start elsewhere: forget the stop.
      if (authority.state === 'ready' && this.stoppedOnRequest) {
        this.stoppedOnRequest = false;
        authority.resume();
      }
    });
  }

  private supported(): boolean {
    return supportsApplicationFeature(this.authority.version?.protocol, HOST_SHUTDOWN_FEATURE);
  }

  /** How this frontend can stop the daemon. Read from the installer's marker, never a probe. */
  daemonStop(): Promise<FrontendDaemonStop> {
    if (!this.supported()) return Promise.resolve('unsupported');
    if (this.options.lease) return Promise.resolve('attached');
    this.marker ??= {
      generation: this.authority.generation,
      value: this.transport.readFile(hostPaths.supervisor).then(
        (marker) =>
          ['systemd', 'launchd'].includes(marker?.trim() ?? '') ? 'service' : 'unsupported',
        () => 'unsupported' as const,
      ),
    };
    return this.marker.value;
  }

  /** The /frontend/status fields. A probe makes one establishment attempt, never more. */
  async status(probe: boolean) {
    if (probe && this.stoppedOnRequest) {
      this.probing ??= this.authority
        .establish()
        .catch(() => {})
        .finally(() => {
          this.probing = null;
        });
      await this.probing;
    }
    return { stopped_on_request: this.stoppedOnRequest, daemon_stop: await this.daemonStop() };
  }

  progress(attemptId: string): FrontendShutdownProgress | null | undefined {
    return this.runs.get(attemptId)?.progress;
  }

  /** The attempt still running after its 202, if any. */
  settled(): Promise<void> {
    return this.continuation ?? Promise.resolve();
  }

  async review(authorised: () => boolean, signal: AbortSignal): Promise<FrontendShutdownReview> {
    this.requireSupported();
    const daemonStop = await this.daemonStop();
    const reply = await this.withChannel(authorised, signal, (channel) =>
      channel.hostShutdown({ action: 'review' }),
    );
    if (reply.kind !== 'review') throw replyError(reply);
    let review: FrontendShutdownReview = { ...reply.review, daemon_stop: daemonStop };
    if (review.availability === 'ready' && daemonStop !== 'unsupported') {
      // A fresh id that is never used: the helper only reads.
      const checked = await this.helper.inspect(randomUUID()).catch(() => null);
      requireBrowser(authorised, signal);
      if (checked) review = refineReview(review, checked);
    }
    return frontendShutdownReviewSchema.parse(review);
  }

  async start(
    input: FrontendShutdownRequest,
    authorised: () => boolean,
    signal: AbortSignal,
  ): Promise<{ attempt_id: string }> {
    const request = frontendShutdownRequestSchema.parse(input);
    if (this.active) throw new ShutdownRouteError(409, 'shutdown_busy');
    this.requireSupported();
    const run: AttemptRun = {
      id: request.attempt_id,
      progress: checkingProgress(request.attempt_id),
      services: false,
      connector: false,
    };
    if (this.runs.has(run.id)) throw new ShutdownRouteError(409, 'shutdown_busy');
    this.active = run;
    this.remember(run);
    let connection: AttemptConnection | null = null;
    let sent = false;
    try {
      const daemonStop = await this.daemonStop();
      requireBrowser(authorised, signal);
      const checked =
        daemonStop === 'unsupported'
          ? null
          : await this.helper.inspect(run.id).catch((error: unknown) => {
              if (error instanceof UnsupportedShutdownHelper) return null;
              throw new ShutdownRouteError(503, 'shutdown_unavailable');
            });
      requireBrowser(authorised, signal);
      const refusal = checked ? preflightRefusal(checked, daemonStop) : 'unsupported_supervision';
      if (refusal) {
        run.progress = refusedProgress(run.id, refusal);
        throw new ShutdownRouteError(409, 'shutdown_refused');
      }
      run.connector = checked!.connector === 'running';
      const channel = this.connect();
      connection = channel;
      // Until the daemon accepts, the browser's request is the attempt's lifetime.
      const close = () => channel.close();
      signal.addEventListener('abort', close, { once: true });
      let reply: HostShutdownReply;
      try {
        await channel.establish();
        requireBrowser(authorised, signal);
        sent = true;
        reply = await channel.hostShutdown({ action: 'stop-sessions', ...request });
      } finally {
        signal.removeEventListener('abort', close);
      }
      if (reply.kind !== 'attempt') {
        sent = false;
        throw replyError(reply);
      }
      run.progress = sessionsProgress(reply.attempt);
      this.continuation = continueAttempt(run, channel, reply.attempt, {
        helper: this.helper,
        ...(this.options.lease ? { lease: this.options.lease } : {}),
        sleep: this.sleep,
        stopped: () => {
          this.stoppedOnRequest = true;
          this.authority.pause();
        },
      }).finally(() => {
        this.active = null;
        this.continuation = null;
      });
      return { attempt_id: run.id };
    } catch (error) {
      connection?.close();
      this.active = null;
      // A stop-sessions without its answer may have been accepted: unknown, never resent.
      if (sent) run.progress = null;
      else if (run.progress?.phase === 'checking') this.runs.delete(run.id);
      throw error instanceof ShutdownRouteError
        ? error
        : new ShutdownRouteError(503, 'shutdown_unavailable');
    }
  }

  /** "Cancel the earlier shut down", only before its services step began. */
  async abandon(
    attemptId: string,
    authorised: () => boolean,
    signal: AbortSignal,
  ): Promise<{ attempt_id: string }> {
    this.requireSupported();
    if (this.active?.id === attemptId && this.active.services)
      throw new ShutdownRouteError(409, 'shutdown_services_started');
    const reply = await this.withChannel(authorised, signal, (channel) =>
      channel.hostShutdown({ action: 'abandon', attempt_id: attemptId }),
    );
    if (reply.kind === 'error' && reply.code === 'rejected')
      throw new ShutdownRouteError(409, 'shutdown_services_started');
    if (reply.kind !== 'attempt') throw replyError(reply);
    return { attempt_id: attemptId };
  }

  private requireSupported(): void {
    if (!this.supported()) throw new ShutdownRouteError(409, 'shutdown_unsupported');
  }

  private remember(run: AttemptRun): void {
    this.runs.set(run.id, run);
    for (const id of this.runs.keys()) {
      if (this.runs.size <= RUN_LIMIT) break;
      if (id !== this.active?.id) this.runs.delete(id);
    }
  }

  /** One short-lived channel per read, closed by the browser's request ending. */
  private async withChannel<T>(
    authorised: () => boolean,
    signal: AbortSignal,
    action: (channel: AttemptConnection) => Promise<T>,
  ): Promise<T> {
    requireBrowser(authorised, signal);
    const channel = this.connect();
    const close = () => channel.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      await channel.establish();
      requireBrowser(authorised, signal);
      const result = await action(channel);
      requireBrowser(authorised, signal);
      return result;
    } catch (error) {
      throw error instanceof ShutdownRouteError
        ? error
        : new ShutdownRouteError(503, 'shutdown_unavailable');
    } finally {
      signal.removeEventListener('abort', close);
      close();
    }
  }
}

function requireBrowser(authorised: () => boolean, signal: AbortSignal): void {
  if (signal.aborted || !authorised()) throw new ShutdownRouteError(401, 'browser_rejected');
}

function replyError(reply: HostShutdownReply): ShutdownRouteError {
  if (reply.kind !== 'error') return new ShutdownRouteError(503, 'shutdown_unavailable');
  if (reply.code === 'changed') return new ShutdownRouteError(409, 'shutdown_changed');
  if (reply.code === 'busy') return new ShutdownRouteError(409, 'shutdown_in_progress');
  return new ShutdownRouteError(503, 'shutdown_unavailable');
}
