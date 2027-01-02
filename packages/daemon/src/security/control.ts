import {
  CONNECTION_POLICY,
  CONTROL_MAX_BYTES,
  controlRequestSchema,
  hostUpdateReplySchema,
  hostMaintenanceReplySchema,
  hostShutdownReplySchema,
  type HostMaintenanceCommand,
  type HostShutdownCommand,
  type HostShutdownReply,
  type HostMaintenanceReply,
  type RemoteMaintenanceClaim,
  type HostUpdateCommand,
  type HostUpdateReply,
  type ControlResponse,
  type VersionResponse,
} from '@puddle/shared';
import { ipcPath, ipcProof, jsonLines, listenPrivate } from '@puddle/shared/node';
import { DAEMON_ALREADY_ACTIVE_EXIT } from '@puddle/shared/node/platform';
import type { Socket } from 'node:net';
import type { LeaseRegistry } from './leases.js';

export interface HostMaintenanceControl {
  check(profile: string, claim: RemoteMaintenanceClaim): boolean;
  execute(
    command: HostMaintenanceCommand,
    authorised: () => boolean,
  ): Promise<HostMaintenanceReply>;
}

/**
 * Shut down (fork 67). Host-wide local/SSH authority only. `channel` identifies the
 * carrying socket, and `release` is called with it when that socket closes.
 */
export interface HostShutdownControl {
  execute(
    command: HostShutdownCommand,
    authorised: () => boolean,
    channel: object,
  ): Promise<HostShutdownReply>;
  release(channel: object): void;
}

export interface HostControlOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /**
   * Accepts the `shutdown` request (fork 72) on Windows, which has no service
   * manager or signal to stop another process gracefully: called once the
   * request is acknowledged. Whoever can open this channel may already mint
   * leases, so it may also stop the daemon. Without it, and on every other
   * platform, the request is answered `invalid_control`, as an older daemon does.
   */
  onShutdown?: () => void;
}

/** The home's host pipe is already served, by another daemon or by anything else. */
export class HostControlServedError extends Error {
  constructor(options?: ErrorOptions) {
    super('Puddle control socket is already active', options);
    this.name = 'HostControlServedError';
  }
}

/**
 * Socket directory ownership is the bootstrap authority; HTTP tokens cannot enter here.
 *
 * A request carrying a `challenge` (Windows clients, fork 72) is answered with
 * `proof`, `ipcProof(home, 'host', challenge)`, showing that this server can
 * read the home. Requests without one are answered exactly as before.
 *
 * Two shutdown paths share this channel and stay separate: chat-mode's
 * `host-shutdown` attempts (fork 67) through `shutdown`, and the Windows proven
 * `shutdown` request (fork 72) through `options.onShutdown`.
 */
export async function startHostControl(
  home: string,
  registry: LeaseRegistry,
  info: () => { port: number; version: VersionResponse } | null,
  update?: (command: HostUpdateCommand, authorised: () => boolean) => Promise<HostUpdateReply>,
  maintenance?: HostMaintenanceControl,
  shutdown?: HostShutdownControl,
  options: HostControlOptions = {},
) {
  const platform = options.platform ?? process.platform;
  const onShutdown = platform === 'win32' ? options.onShutdown : undefined;
  const sockets = new Set<Socket>();
  const server = await listenServed(ipcPath(home, 'host'), (socket) => {
    sockets.add(socket);
    let generation: string | undefined;
    const updateRequests = new Set<string>();
    let pendingUpdates = 0;
    let maintenanceClaim: RemoteMaintenanceClaim | undefined;
    let maintenanceProfile: string | undefined;
    let maintenanceRevoked = false;
    const channel = {};
    const maintenanceValid = () => {
      if (maintenanceRevoked || !maintenanceClaim || !maintenanceProfile || !maintenance)
        return false;
      try {
        if (maintenance.check(maintenanceProfile, maintenanceClaim)) return true;
      } catch {
        /* Missing or unreadable private authority fails closed. */
      }
      maintenanceRevoked = true;
      return false;
    };
    const send = (message: ControlResponse) => socket.write(JSON.stringify(message) + '\n');
    const fail = (proof: { proof?: string } = {}) => {
      send({ t: 'error', code: 'invalid_control', ...proof });
      socket.destroy();
    };
    const stop = jsonLines(
      socket,
      (value) => {
        const parsed = controlRequestSchema.safeParse(value);
        if (!parsed.success) return fail();
        const message = parsed.data;
        const proof =
          (message.t === 'open' || message.t === 'shutdown') && message.challenge !== undefined
            ? { proof: ipcProof(home, 'host', message.challenge) }
            : {};
        if (message.t === 'shutdown' && !onShutdown) return fail(proof);
        const ready = info();
        if (!ready) {
          send({ t: 'error', code: 'unavailable', ...proof });
          socket.end();
          return;
        }
        if (message.t === 'shutdown') {
          // Acknowledge first: stopping closes this channel with the others.
          socket.end(
            JSON.stringify({ t: 'shutting_down', ...proof } satisfies ControlResponse) + '\n',
          );
          if (generation) registry.revoke(generation);
          onShutdown!();
          return;
        }
        if (
          message.t === 'host-update' ||
          message.t === 'host-maintenance' ||
          message.t === 'host-shutdown'
        ) {
          // Both bounded RPCs share one channel budget; maintenance never renews it.
          if (updateRequests.has(message.request_id) || updateRequests.size >= 1024) return fail();
          updateRequests.add(message.request_id);
          const authority = generation ? registry.controlAuthority(generation) : null;
          const participating = () => !socket.destroyed && !!authority && authority.valid();
          const run = <Reply>(options: {
            authorised(): boolean;
            execute?: () => Promise<Reply>;
            parse(value: unknown): Reply;
            failure(code: 'rejected' | 'unavailable' | 'failed'): Reply;
            response(result: Reply): ControlResponse;
            /** A mutation's result stands once it happened, even if authority has since ended. */
            stands?(result: Reply): boolean;
          }) => {
            const reply = (result: Reply) => {
              if (socket.destroyed) return;
              const response = options.response(result);
              send(
                Buffer.byteLength(JSON.stringify(response)) > CONTROL_MAX_BYTES
                  ? options.response(options.failure('failed'))
                  : response,
              );
            };
            if (!options.authorised()) return reply(options.failure('rejected'));
            if (!options.execute || pendingUpdates >= 4)
              return reply(options.failure('unavailable'));
            pendingUpdates++;
            void Promise.resolve()
              .then(() => (options.authorised() ? options.execute!() : options.failure('rejected')))
              .then((result) =>
                reply(
                  options.authorised() || options.stands?.(result)
                    ? options.parse(result)
                    : options.failure('rejected'),
                ),
              )
              .catch(() => reply(options.failure(options.authorised() ? 'failed' : 'rejected')))
              .finally(() => pendingUpdates--);
          };
          if (message.t === 'host-shutdown') {
            const command = message.command;
            // The host-update admission: a profile-scoped or remote lease never reaches it.
            const authorised = () => participating() && authority?.profile === undefined;
            run<HostShutdownReply>({
              authorised,
              execute: shutdown ? () => shutdown.execute(command, authorised, channel) : undefined,
              parse: hostShutdownReplySchema.parse,
              failure: (code) => ({ kind: 'error', code }),
              response: (result) => ({
                t: 'host-shutdown-result',
                request_id: message.request_id,
                result,
              }),
              stands: (result) =>
                result.kind === 'attempt' &&
                ['stop-sessions', 'services-stopping', 'abandon', 'exit-daemon'].includes(
                  command.action,
                ),
            });
          } else if (message.t === 'host-update') {
            const authorised = () => participating() && authority?.profile === undefined;
            run<HostUpdateReply>({
              authorised,
              execute: update ? () => update(message.command, authorised) : undefined,
              parse: hostUpdateReplySchema.parse,
              failure: (code) => ({ ok: false, code, operation: null }),
              response: (result) => ({
                t: 'host-update-result',
                request_id: message.request_id,
                result,
              }),
            });
          } else {
            const authorised = () =>
              participating() && authority?.profile === maintenanceProfile && maintenanceValid();
            run<HostMaintenanceReply>({
              authorised,
              execute: maintenance
                ? () => maintenance.execute(message.command, authorised)
                : undefined,
              parse: hostMaintenanceReplySchema.parse,
              failure: (code) =>
                message.command.action === 'status'
                  ? {
                      kind: 'status',
                      status: {
                        availability: 'unavailable',
                        daemon_version: null,
                        capabilities: {
                          interruption_approval: false,
                          verify_completion: false,
                          continue_recovery: false,
                        },
                        result: null,
                      },
                    }
                  : { kind: 'result', result: { ok: false, code, operation: null } },
              response: (result) => ({
                t: 'host-maintenance-result',
                request_id: message.request_id,
                result,
              }),
            });
          }
          return;
        }
        if (message.t === 'close') {
          socket.end();
          if (generation) registry.revoke(generation);
          return;
        }
        if (message.t === 'open') {
          if (generation) return fail(proof);
          if (message.maintenance) {
            maintenanceClaim = message.maintenance;
            maintenanceProfile = message.profile;
            if (!maintenanceValid()) {
              send({ t: 'error', code: 'rejected', ...proof });
              socket.end();
              return;
            }
          }
          const issued = registry.create(message.profile);
          generation = issued.generation;
          send({
            t: 'authority',
            ...issued,
            ...ready,
            validForMs: CONNECTION_POLICY.leaseMs,
            ...proof,
          });
        } else {
          const renewed =
            generation &&
            (!maintenanceClaim || maintenanceValid()) &&
            registry.renew(generation, message.resources);
          if (!renewed) {
            send({ t: 'error', code: 'rejected' });
            socket.end();
            return;
          }
          send({ t: 'authority', ...renewed, ...ready, validForMs: CONNECTION_POLICY.leaseMs });
        }
      },
      fail,
    );
    socket.setTimeout(CONNECTION_POLICY.leaseMs, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('end', () => {
      if (generation) registry.revoke(generation);
    });
    socket.on('close', () => {
      stop();
      sockets.delete(socket);
      if (generation) registry.revoke(generation);
      shutdown?.release(channel);
    });
  });
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

/** listenPrivate, with a served name reported as HostControlServedError. */
async function listenServed(
  path: string,
  onConnection: Parameters<typeof listenPrivate>[1],
): ReturnType<typeof listenPrivate> {
  try {
    return await listenPrivate(path, onConnection);
  } catch (error) {
    if (error instanceof Error && error.message === 'Puddle control socket is already active')
      throw new HostControlServedError({ cause: error });
    throw error;
  }
}

/**
 * The exit status for a daemon whose start-up failed with `error`: on Windows,
 * DAEMON_ALREADY_ACTIVE_EXIT when the home's host pipe was already served
 * (another daemon, or a squatter, holds it), so a supervisor never restarts
 * it. Undefined otherwise: the error is thrown as before, as on POSIX.
 */
export function alreadyActiveExit(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  return platform === 'win32' && error instanceof HostControlServedError
    ? DAEMON_ALREADY_ACTIVE_EXIT
    : undefined;
}
