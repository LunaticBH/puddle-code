import { z } from 'zod';
import { profileId } from '../common.js';
import { versionResponseSchema } from './version.js';
import { hostUpdateControlRequestSchema, hostUpdateControlResponseSchema } from './host-updates.js';
import { remoteMaintenanceClaimSchema } from '../../remote/maintenance.js';
import {
  hostMaintenanceControlRequestSchema,
  hostMaintenanceControlResponseSchema,
} from './host-maintenance.js';
import {
  frontendConnectorRestoreSchema,
  frontendDaemonStopSchema,
  hostShutdownControlRequestSchema,
  hostShutdownControlResponseSchema,
} from './host-shutdown.js';

export const CONNECTION_POLICY = {
  participationMs: 15_000,
  leaseMs: 45_000,
  tokenMs: 60_000,
  rotationMs: 30_000,
  invitationMs: 300_000,
  browserIdleMs: 30 * 24 * 60 * 60 * 1000,
} as const;
export const CONTROL_MAX_BYTES = 256 * 1024;
export const resourceIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const connectionTokenSchema = z.string().regex(/^cn_[a-f0-9]{64}$/);
export const browserCredentialSchema = z.string().regex(/^br_[a-f0-9]{64}$/);
export const invitationSchema = z.string().regex(/^iv_[a-f0-9]{64}$/);
export const authErrorCodeSchema = z.enum([
  'browser_rejected',
  'upstream_expired',
  'upstream_unavailable',
  'protocol_mismatch',
]);
export type AuthErrorCode = z.infer<typeof authErrorCodeSchema>;
/**
 * Application 28.62. A Windows client cannot tell who serves a named pipe, and
 * any local user can create one whose name was seen while it was free. It
 * sends a fresh `challenge` with `open` or `shutdown` and believes only an
 * answer whose `proof` is `ipcProof(home, 'host', challenge)`, which only a
 * process that can read the home's private `ipc-key` can give. POSIX clients
 * send neither: the socket directory's ownership is their check, so their
 * frames are unchanged.
 */
export const ipcChallengeSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const ipcProofSchema = z.string().regex(/^[a-f0-9]{64}$/);
/** The application version that introduced host-control `challenge`, `proof` and `shutdown`. */
export const HOST_SHUTDOWN_INTRODUCED = { major: 28, minor: 62 } as const;
const ipcProofField = { proof: ipcProofSchema.optional() };
export const controlRequestSchema = z.discriminatedUnion('t', [
  hostUpdateControlRequestSchema,
  hostMaintenanceControlRequestSchema,
  hostShutdownControlRequestSchema,
  z
    .object({
      t: z.literal('open'),
      profile: profileId.optional(),
      maintenance: remoteMaintenanceClaimSchema.optional(),
      challenge: ipcChallengeSchema.optional(),
    })
    .strict(),
  z.object({ t: z.literal('renew'), resources: z.array(resourceIdSchema).max(2048) }).strict(),
  z.object({ t: z.literal('close') }).strict(),
  /**
   * A graceful daemon stop (28.62). Only Windows daemons accept it: Windows has
   * no service manager or signal to stop another process gracefully. POSIX and
   * older daemons answer `invalid_control`. Clients send it only to a peer at
   * 28.62 or later.
   */
  z.object({ t: z.literal('shutdown'), challenge: ipcChallengeSchema.optional() }).strict(),
]);
export const hostInspectionSchema = z.object({
  t: z.literal('inspection'),
  port: z.number().int().min(1).max(65535),
  version: versionResponseSchema,
  liveSessions: z.number().int().nonnegative(),
  ...ipcProofField,
});
export const controlResponseSchema = z.discriminatedUnion('t', [
  hostUpdateControlResponseSchema,
  hostMaintenanceControlResponseSchema,
  hostShutdownControlResponseSchema,
  z
    .object({
      t: z.literal('authority'),
      generation: z.string().uuid(),
      token: connectionTokenSchema.optional(),
      validForMs: z.number().int().positive().max(45_000),
      port: z.number().int().min(1).max(65535),
      version: versionResponseSchema,
      ...ipcProofField,
    })
    .strict(),
  hostInspectionSchema,
  /** Acknowledges `shutdown`: the daemon stops, then exits 0 (28.62). */
  z.object({ t: z.literal('shutting_down'), ...ipcProofField }).strict(),
  z
    .object({
      t: z.literal('error'),
      code: z.enum(['unavailable', 'rejected', 'invalid_control']),
      ...ipcProofField,
    })
    .strict(),
]);
export type ControlRequest = z.infer<typeof controlRequestSchema>;
export type ControlResponse = z.infer<typeof controlResponseSchema>;
export type HostInspection = z.infer<typeof hostInspectionSchema>;

export const browserBootstrapSchema = z.object({ invitation: invitationSchema }).strict();
export const browserBootstrapResponseSchema = z.object({ credential: browserCredentialSchema });
export const browserLogoutResponseSchema = z.object({ status: z.literal('revoked') });
export const proxyTargetSchema = z.object({
  session: z.string().uuid(),
  port: z.number().int().min(1).max(65535),
});
export const proxyGrantRequestSchema = proxyTargetSchema.extend({
  path: z.string().max(8192).default('/'),
});
export const proxyGrantResponseSchema = z.object({ url: z.string().url() });
export const proxyExchangeSchema = z.object({ invitation: invitationSchema }).strict();
/**
 * The frontend's private launcher pipe. Its frames are private to one machine
 * and carry no protocol version. A Windows client first sends `challenge` and
 * releases the stored pipe secret only after a `proven` answer whose proof is
 * `ipcProof(home, launcherProofScope(path), challenge)`. `shutdown` asks a
 * Windows frontend to stop, since Windows has no signal another process can
 * send it, and is answered `stopping`.
 */
export const launcherRequestSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('invite'), secret: z.string().max(128).optional() }).strict(),
  z.object({ t: z.literal('shutdown'), secret: z.string().max(128).optional() }).strict(),
  z.object({ t: z.literal('challenge'), challenge: ipcChallengeSchema }).strict(),
]);
export const launcherResponseSchema = z.object({ url: z.string().url() }).strict();
export const launcherProvenSchema = z
  .object({ t: z.literal('proven'), proof: ipcProofSchema })
  .strict();
export const launcherShutdownResponseSchema = z.object({ t: z.literal('stopping') }).strict();
/** The proof scope of the launcher pipe at `path`. */
export const launcherProofScope = (path: string): string => `launcher-pipe:${path}`;
export const frontendStatusSchema = z.object({
  instance: z.string().uuid(),
  refreshId: z.string().uuid().nullable(),
  upstream: z.enum(['ready', 'upstream_expired', 'upstream_unavailable', 'protocol_mismatch']),
  /** Set after this frontend's own Shut down stopped the host (28.57). */
  stopped_on_request: z.boolean().optional(),
  /**
   * 28.65, Windows: set with `stopped_on_request` when this frontend's last Shut down proved
   * the daemon stopped but not the exit of the home's resident supervisor. Cleared once Puddle
   * runs again. The object is not strict, so an older page drops it.
   */
  supervisor_left: z.boolean().optional(),
  /** How this frontend can stop the daemon, so Shut down needs no extra read (28.57). */
  daemon_stop: frontendDaemonStopSchema.optional(),
  /** The start that launched this frontend restored, or failed to restore, the connector. */
  connector_restore: frontendConnectorRestoreSchema.optional(),
});
export const frontendStatusQuerySchema = z.strictObject({ probe: z.literal('1').optional() });

/** Private frontend storage: verifiers only, scoped to one target and origin. */
export const browserRecordSchema = z.object({
  id: z.string(),
  hash: z.string(),
  lastUsed: z.number(),
});
export const proxyRecordSchema = z.object({
  hash: z.string(),
  browser: z.string(),
  prefix: z.string(),
});
export const browserAuthorityStateSchema = z.object({
  version: z.literal(1),
  origin: z.string(),
  target: z.string(),
  browsers: z.array(browserRecordSchema),
  proxies: z.array(proxyRecordSchema),
});
export type FrontendStatus = z.infer<typeof frontendStatusSchema>;
export type BrowserRecord = z.infer<typeof browserRecordSchema>;
export type ProxyRecord = z.infer<typeof proxyRecordSchema>;
