import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  HOST_SHUTDOWN_FEATURE,
  frontendShutdownRequestSchema,
  frontendShutdownReviewSchema,
  supportsApplicationFeature,
  type FrontendConnectorRestore,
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
import { windowsOps } from '../windows/ops.js';
import {
  selectedShutdownHelper,
  UnsupportedShutdownHelper,
  windowsShutdownCapable,
  type ShutdownHelper,
  type WindowsShutdownHost,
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
  /** What the start that launched this frontend did with a stopped connector. */
  connectorRestore?: 'none' | 'restored' | 'not_needed' | 'failed';
  /** A local Windows home's operations; this machine's own (`windowsOps`) when absent. */
  windows?: WindowsShutdownHost;
  /**
   * Over SSH: the platform the daemon reports in `GET /api/host` (28.60). An SSH transport
   * never knows its host's platform itself, and a Windows host there is never offered a
   * stop. A failed read offers nothing, reads no marker and is asked again at the next read.
   */
  daemonPlatform?: () => Promise<string | undefined>;
}

type MarkerRead = { generation: string | null; value: Promise<FrontendDaemonStop> };
/** A stop kind, and whether it may be kept for this control generation. */
type StopRead = { stop: FrontendDaemonStop; keep: boolean };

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
  private stopped = false;
  /** Windows: the last stop proved the daemon stopped but not its supervisor's exit (28.65). */
  private supervisorLeft = false;
  private probing: Promise<void> | null = null;
  /** The supervisor marker read for one control generation. A failed read is not kept. */
  private marker: MarkerRead | null = null;
  /** Reported until this frontend's next accepted shut down makes it stale. */
  private connectorRestore: FrontendConnectorRestore | null;

  constructor(
    private readonly transport: Transport,
    private readonly authority: MainAuthority,
    private readonly options: FrontendShutdownOptions = {},
  ) {
    this.helper = options.helper ?? selectedShutdownHelper(transport, options.windows);
    this.connect = options.connect ?? (() => new HostConnection(transport));
    this.sleep = options.sleep ?? ((ms) => delay(ms));
    const restore = options.connectorRestore;
    this.connectorRestore = restore === 'restored' || restore === 'failed' ? restore : null;
    authority.onChange(() => {
      if (authority.generation !== null && this.marker?.generation !== authority.generation) {
        this.marker = null;
        // Read once per generation, outside any status request.
        if (authority.state === 'ready') void this.daemonStop();
      }
      // The daemon answers again, after a probe or a start elsewhere: forget the stop.
      if (authority.state === 'ready' && this.stopped) {
        this.stopped = false;
        this.supervisorLeft = false;
        authority.resume();
      }
    });
    if (authority.state === 'ready') void this.daemonStop();
  }

  /** True after this frontend's own Shut down proved the daemon stopped. */
  get stoppedOnRequest(): boolean {
    return this.stopped;
  }

  private supported(): boolean {
    return supportsApplicationFeature(this.authority.version?.protocol, HOST_SHUTDOWN_FEATURE);
  }

  /**
   * How this frontend can stop the daemon. Read from the installer's marker, never a probe. A
   * nohup daemon is stopped by its own exit (P4). Nothing records how a daemon under a none
   * marker was started, so nothing could start it again and it is never offered. A local
   * Windows home (P5b) is stopped through its resident supervisor.
   */
  daemonStop(): Promise<FrontendDaemonStop> {
    if (!this.supported()) return Promise.resolve('unsupported');
    if (this.marker) return this.marker.value;
    const entry: MarkerRead = {
      generation: this.authority.generation,
      value: this.readDaemonStop().then(({ stop, keep }) => {
        // A transient failure answers this read only: the next one tries again.
        if (!keep && this.marker === entry) this.marker = null;
        return stop;
      }),
    };
    this.marker = entry;
    return entry.value;
  }

  private async readDaemonStop(): Promise<StopRead> {
    if (this.transport.hostPlatform === 'win32') return this.windowsStop();
    // Over SSH the platform comes first: no POSIX read may reach a Windows host, which has
    // no helper there. It is read when the connection becomes ready, outside any request.
    const platform =
      this.transport.kind !== 'local' && this.options.daemonPlatform
        ? await this.options.daemonPlatform().then(
            (value) => value ?? null,
            () => undefined,
          )
        : null;
    if (platform === 'win32') return { stop: 'unsupported', keep: true };
    // An unanswered platform read offers nothing, since the host may be Windows, and is
    // asked again at the next read.
    if (platform === undefined) return { stop: 'unsupported', keep: false };
    if (this.options.lease) return { stop: 'attached', keep: true };
    return this.readMarker();
  }

  private async readMarker(): Promise<StopRead> {
    try {
      const kind = (await this.transport.readFile(hostPaths.supervisor))?.trim() ?? '';
      const stop =
        kind === 'systemd' || kind === 'launchd'
          ? 'service'
          : kind === 'nohup'
            ? 'detached'
            : 'unsupported';
      return { stop, keep: true };
    } catch {
      return { stop: 'unsupported', keep: false };
    }
  }

  /**
   * A Windows home is offered a stop only locally, with a `task` or `detached` marker read
   * with the Windows rules from this machine's home, and a selected release that has the
   * Windows helper verbs. Nothing here runs a command or reads through the transport.
   */
  private async windowsStop(): Promise<StopRead> {
    if (this.transport.kind !== 'local') return { stop: 'unsupported', keep: true };
    try {
      const host = this.options.windows ?? windowsOps(this.transport);
      if (!host) return { stop: 'unsupported', keep: true };
      const [marker, capable] = await Promise.all([
        host.supervisorMarker(),
        windowsShutdownCapable(host),
      ]);
      return { stop: marker !== null && capable ? 'windows' : 'unsupported', keep: true };
    } catch {
      return { stop: 'unsupported', keep: false };
    }
  }

  /** The /frontend/status fields. A probe makes one establishment attempt, never more. */
  async status(probe: boolean) {
    if (probe && this.stopped) {
      this.probing ??= this.authority
        .establish()
        .catch(() => {})
        .finally(() => {
          this.probing = null;
        });
      await this.probing;
    }
    return {
      stopped_on_request: this.stopped,
      ...(this.stopped && this.supervisorLeft ? { supervisor_left: true } : {}),
      daemon_stop: await this.daemonStop(),
      ...(this.connectorRestore ? { connector_restore: this.connectorRestore } : {}),
    };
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
    const parent = this.parent();
    const daemonStop = await this.daemonStop();
    const reply = await this.withChannel(authorised, signal, parent, (channel) =>
      channel.hostShutdown({ action: 'review' }),
    );
    if (reply.kind !== 'review') throw replyError(reply);
    let review: FrontendShutdownReview = { ...reply.review, daemon_stop: daemonStop };
    if (review.availability === 'ready' && daemonStop !== 'unsupported') {
      // A fresh id that is never used: the helper only reads.
      const checked = await this.helper.inspect(randomUUID()).catch(() => null);
      requireBrowser(authorised, signal);
      requireParent(parent);
      if (checked) review = refineReview(review, checked);
      // Only the helper can say what starts a Windows home again: without it, no stop.
      else if (daemonStop === 'windows') review = { ...review, daemon_stop: 'unsupported' };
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
    // The frontend's own authority, as it was when the browser asked. Any change ends this.
    const parent = this.parent();
    let connection: AttemptConnection | null = null;
    let sent = false;
    try {
      requireParent(parent);
      const daemonStop = await this.daemonStop();
      requireBrowser(authorised, signal);
      requireParent(parent);
      const checked =
        daemonStop === 'unsupported'
          ? null
          : await this.helper.inspect(run.id).catch((error: unknown) => {
              if (error instanceof UnsupportedShutdownHelper) return null;
              throw new ShutdownRouteError(503, 'shutdown_unavailable');
            });
      requireBrowser(authorised, signal);
      requireParent(parent);
      const refusal = checked ? preflightRefusal(checked, daemonStop) : 'unsupported_supervision';
      if (refusal) {
        run.progress = refusedProgress(run.id, refusal);
        throw new ShutdownRouteError(409, 'shutdown_refused');
      }
      // A connector no service manager supervises was started outside Puddle and keeps running.
      // On Windows only a connector the supervisor parents has a stop planned.
      run.connector =
        daemonStop === 'windows'
          ? checked!.actions.some((action) => action.name === 'stop-connector')
          : daemonStop === 'service' && checked!.connector === 'running';
      const channel = this.connect();
      connection = channel;
      // Until the daemon accepts, the browser's request and the frontend's own authority
      // are the attempt's lifetime. Closing the channel before acceptance withdraws it.
      const close = () => channel.close();
      signal.addEventListener('abort', close, { once: true });
      const unwatch = this.authority.onChange(() => {
        if (!parent()) close();
      });
      let reply: HostShutdownReply;
      try {
        await channel.establish();
        requireBrowser(authorised, signal);
        requireParent(parent);
        sent = true;
        reply = await channel.hostShutdown({ action: 'stop-sessions', ...request });
      } finally {
        signal.removeEventListener('abort', close);
        unwatch();
      }
      if (reply.kind !== 'attempt') {
        sent = false;
        throw replyError(reply);
      }
      run.progress = sessionsProgress(reply.attempt);
      // The start that launched this frontend no longer describes the connector.
      this.connectorRestore = null;
      this.continuation = continueAttempt(run, channel, reply.attempt, {
        helper: this.helper,
        ...(this.options.lease ? { lease: this.options.lease } : {}),
        detached: daemonStop === 'detached',
        sleep: this.sleep,
        stopped: (supervisorLeft) => {
          this.stopped = true;
          this.supervisorLeft = supervisorLeft;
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
    const reply = await this.withChannel(authorised, signal, this.parent(), (channel) =>
      channel.hostShutdown({ action: 'abandon', attempt_id: attemptId }),
    );
    // The daemon also answers rejected for an attempt it no longer knows. Only an attempt
    // this frontend saw reach its services step is reported as having begun it.
    if (reply.kind === 'error' && reply.code === 'rejected')
      throw this.runs.get(attemptId)?.services
        ? new ShutdownRouteError(409, 'shutdown_services_started')
        : new ShutdownRouteError(409, 'shutdown_changed');
    if (reply.kind !== 'attempt') throw replyError(reply);
    return { attempt_id: attemptId };
  }

  /** A check of the frontend's own authority as it is now: ready, and the same generation. */
  private parent(): () => boolean {
    const generation = this.authority.generation;
    return () =>
      !!generation && this.authority.state === 'ready' && this.authority.generation === generation;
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
    parent: () => boolean,
    action: (channel: AttemptConnection) => Promise<T>,
  ): Promise<T> {
    requireBrowser(authorised, signal);
    requireParent(parent);
    const channel = this.connect();
    const close = () => channel.close();
    signal.addEventListener('abort', close, { once: true });
    const unwatch = this.authority.onChange(() => {
      if (!parent()) close();
    });
    try {
      await channel.establish();
      requireBrowser(authorised, signal);
      requireParent(parent);
      const result = await action(channel);
      requireBrowser(authorised, signal);
      return result;
    } catch (error) {
      throw error instanceof ShutdownRouteError
        ? error
        : new ShutdownRouteError(503, 'shutdown_unavailable');
    } finally {
      signal.removeEventListener('abort', close);
      unwatch();
      close();
    }
  }
}

function requireBrowser(authorised: () => boolean, signal: AbortSignal): void {
  if (signal.aborted || !authorised()) throw new ShutdownRouteError(401, 'browser_rejected');
}

/** The frontend's own connection changed or is down: answered without detail. */
function requireParent(parent: () => boolean): void {
  if (!parent()) throw new ShutdownRouteError(503, 'shutdown_unavailable');
}

function replyError(reply: HostShutdownReply): ShutdownRouteError {
  if (reply.kind !== 'error') return new ShutdownRouteError(503, 'shutdown_unavailable');
  if (reply.code === 'changed') return new ShutdownRouteError(409, 'shutdown_changed');
  if (reply.code === 'busy') return new ShutdownRouteError(409, 'shutdown_in_progress');
  return new ShutdownRouteError(503, 'shutdown_unavailable');
}
