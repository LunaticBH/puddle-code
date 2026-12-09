import { z } from 'zod';
import { profileId, projectId, sessionId } from '../common.js';
import { sessionKindSchema, sessionStatusSchema } from '../agents/sessions.js';
import { HOST_REMOVAL_RUNTIME_LIMIT } from '../../installation/removal/runtime.js';

/** Application 28.57 introduced the reviewed host Shut down action. */
export const HOST_SHUTDOWN_FEATURE = { major: 28, minor: 57 } as const;

/**
 * Application 28.64 introduced Shut down on a native Windows host: the frontend's
 * `windows` stop kind and the selected helper's Windows verbs. The daemon's own review
 * is unchanged, so a Windows daemon still reports its supervisor as `unknown` there.
 */
export const WINDOWS_SHUTDOWN_FEATURE = { major: 28, minor: 64 } as const;

/** Why a live owner cannot be stopped as reviewed. It is retained, never killed. */
export const hostShutdownBlockerSchema = z.enum([
  'unavailable',
  'unsaved',
  'stop_pending',
  'huddle_cleanup',
]);

/** One live runtime owner as the daemon saw it. Never carries paths or private evidence. */
export const hostShutdownOwnerSchema = z.strictObject({
  session_id: sessionId,
  profile_id: profileId,
  project_id: projectId,
  kind: sessionKindSchema,
  title: z.string().max(256).nullable(),
  status: sessionStatusSchema,
  /** An agent running or starting, or a terminal with a foreground agent hint. */
  working: z.boolean(),
  agent_hint: z.string().max(64).nullable(),
  huddle_lifecycle: z.enum(['stopped', 'armed', 'interrupted']).nullable(),
  blocker: hostShutdownBlockerSchema.nullable(),
});

export const hostShutdownRefusalSchema = z.enum([
  'update_in_progress',
  'busy',
  'removal_in_progress',
  'shutdown_in_progress',
]);

const count = z.number().int().nonnegative().safe();

export const hostShutdownReviewSchema = z.strictObject({
  availability: z.enum(['ready', 'refused']),
  refusal: hostShutdownRefusalSchema.nullable(),
  /** Set with shutdown_in_progress: the earlier attempt that may still be abandoned. */
  pending_attempt_id: z.uuid().nullable(),
  review_id: z.uuid(),
  fingerprint: z.string().max(128),
  owners: z.array(hostShutdownOwnerSchema).max(HOST_REMOVAL_RUNTIME_LIMIT),
  /** Daemon-owned work that a daemon stop interrupts and never replays. */
  daemon_work: z.strictObject({
    kernels: count,
    programmes: count,
    compilations: count,
    terminals: count,
  }),
  /** The installer's marker, read as a file: a statement of intent, not live proof. */
  supervisor: z.enum(['systemd', 'launchd', 'nohup', 'none', 'unknown']),
  connector: z.enum(['absent', 'running', 'stopped', 'unknown']),
});

const consented = z.array(sessionId).max(HOST_REMOVAL_RUNTIME_LIMIT);

/** Private local/SSH host control only. Never a remote-maintenance or connector command. */
export const hostShutdownCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('review') }),
  z.strictObject({
    action: z.literal('stop-sessions'),
    review_id: z.uuid(),
    fingerprint: z.string().max(128),
    attempt_id: z.uuid(),
    /** The exact working sessions the owner was shown. Pressing Shut down is the consent. */
    consented,
  }),
  z.strictObject({ action: z.literal('status'), attempt_id: z.uuid() }),
  z.strictObject({ action: z.literal('services-stopping'), attempt_id: z.uuid() }),
  z.strictObject({ action: z.literal('abandon'), attempt_id: z.uuid() }),
  /**
   * A daemon no service manager supervises runs its ordinary graceful close and exits. Only
   * on the attempt's own channel, after services-stopping, and sent at most once.
   */
  z.strictObject({ action: z.literal('exit-daemon'), attempt_id: z.uuid() }),
]);

export const hostShutdownOwnerReasonSchema = z.enum([
  'unconsented_work',
  'stop_unconfirmed',
  'unsaved',
  'unavailable',
  'stop_pending',
  'huddle_cleanup',
  'changed',
  'launched_during_shutdown',
]);

export const hostShutdownAttemptSchema = z.strictObject({
  attempt_id: z.uuid(),
  phase: z.enum(['stopping', 'sessions_stopped', 'incomplete']),
  owners: z
    .array(
      z.strictObject({
        session_id: sessionId,
        outcome: z.enum(['planned', 'started', 'stopped', 'not_stopped']),
        reason: hostShutdownOwnerReasonSchema.nullable(),
      }),
    )
    .max(HOST_REMOVAL_RUNTIME_LIMIT * 2),
});

export const hostShutdownReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('review'), review: hostShutdownReviewSchema }),
  z.strictObject({ kind: z.literal('attempt'), attempt: hostShutdownAttemptSchema }),
  z.strictObject({
    kind: z.literal('error'),
    code: z.enum(['rejected', 'unavailable', 'failed', 'busy', 'changed']),
  }),
]);

export const hostShutdownControlRequestSchema = z.strictObject({
  t: z.literal('host-shutdown'),
  request_id: z.uuid(),
  command: hostShutdownCommandSchema,
});
export const hostShutdownControlResponseSchema = z.strictObject({
  t: z.literal('host-shutdown-result'),
  request_id: z.uuid(),
  result: hostShutdownReplySchema,
});

/**
 * How this frontend can stop the daemon after its sessions. `detached` is a daemon that no
 * service manager supervises (an installer `nohup` marker): it is asked to exit on the
 * attempt's own channel and started again by the next explicit start. `windows` (28.64) is
 * a local Windows home's resident supervisor, which stops its connector and daemon and then
 * exits itself. It travels only between a CLI and the web assets that CLI serves.
 */
export const frontendDaemonStopSchema = z.enum([
  'service',
  'attached',
  'detached',
  'windows',
  'unsupported',
]);

export const frontendShutdownReviewSchema = z.strictObject({
  ...hostShutdownReviewSchema.shape,
  daemon_stop: frontendDaemonStopSchema,
  /**
   * 28.64, with `windows` only: what starts Puddle again after the supervisor exits. The
   * home's logon task at the next Windows sign-in (`sign_in`), or nothing until Puddle is
   * opened (`launch`). It comes from the selected helper, never from the daemon's review.
   */
  windows_start: z.enum(['sign_in', 'launch']).optional(),
  /**
   * 28.65, with `windows` only: the connector is `running`, but another process serves it, so
   * Shut down neither stops nor plans to stop it. Sent only when true: the review is strict.
   */
  connector_kept: z.literal(true).optional(),
});

export const frontendShutdownQuerySchema = z.strictObject({ attempt: z.uuid().optional() });

export const frontendShutdownRequestSchema = z.strictObject({
  review_id: z.uuid(),
  fingerprint: z.string().max(128),
  attempt_id: z.uuid(),
  consented,
});

/** "Cancel the earlier shut down": abandon an attempt before its services step began. */
export const frontendShutdownAbandonSchema = z.strictObject({ abandon: z.uuid() });

/** The body of POST /frontend/shutdown: a reviewed stop, or an abandon. */
export const frontendShutdownPostSchema = z.union([
  frontendShutdownRequestSchema,
  frontendShutdownAbandonSchema,
]);

/** The 202 reply, sent only after the daemon accepted the attempt. */
export const frontendShutdownAcceptedSchema = z.strictObject({ attempt_id: z.uuid() });

const stoppedItem = z.enum(['session', 'connector', 'daemon']);

export const frontendShutdownProgressSchema = z.strictObject({
  attempt_id: z.uuid(),
  phase: z.enum([
    'checking',
    'stopping_sessions',
    'stopping_connector',
    'stopping_daemon',
    'stopped',
    'incomplete',
    'refused',
  ]),
  stopped: z
    .array(z.strictObject({ what: stoppedItem, session_id: sessionId.optional() }))
    .max(HOST_REMOVAL_RUNTIME_LIMIT + 2),
  not_stopped: z
    .array(
      z.strictObject({
        what: stoppedItem,
        session_id: sessionId.optional(),
        reason: z.enum([
          ...hostShutdownOwnerReasonSchema.options,
          'service_unconfirmed',
          'service_reply_lost',
          'update_in_progress',
          'busy',
          'removal_in_progress',
          'unsupported_supervision',
        ]),
      }),
    )
    .max(HOST_REMOVAL_RUNTIME_LIMIT * 2 + 2),
  /**
   * Set when the daemon was not proven stopped but the connector this attempt stopped is
   * still stopped. Remote access stays off until Puddle is next started after a shut down,
   * or the host restarts. Nothing restores it while the daemon keeps running.
   */
  connector_restore: z.literal('pending').optional(),
});

/** What the start that launched this frontend did with a connector a Shut down stopped. */
export const frontendConnectorRestoreSchema = z.enum(['restored', 'failed']);

const helperRefusal = z.enum([
  'update_in_progress',
  'busy',
  'removal_in_progress',
  'unsupported_supervision',
  'attempt_exists',
  /** The daemon or connector service could not be identified exactly, so nothing was stopped. */
  'service_unknown',
]);

/** `stop-supervisor` (28.64) is a Windows home's resident supervisor's own `shutdown`. */
export const hostShutdownServiceActionSchema = z.enum([
  'stop-connector',
  'stop-daemon',
  'restore-connector',
  'stop-supervisor',
]);

/**
 * Private output of the host helper's `--inspect-shutdown` and `--stop-services`.
 * It stays between the helper and the CLI engine and is never sent to a browser.
 */
export const hostShutdownServicesResultSchema = z.strictObject({
  attempt_id: z.uuid(),
  refusal: helperRefusal.nullable(),
  /** `windows_task` and `windows_detached` (28.64): a Windows home's installer marker. */
  supervisor: z.enum([
    'systemd',
    'launchd',
    'nohup',
    'none',
    'windows_task',
    'windows_detached',
    'unknown',
  ]),
  /** Whether this attempt's journal exists. A lost reply is observed through it. */
  journal: z.enum(['absent', 'present']),
  /**
   * The journal's states: `skipped` was never dispatched, found unnecessary or refused by
   * its own checks before the send. On Windows, `stop-supervisor` in any state but
   * `finished` means the supervisor is not proven gone: the stop is incomplete even with
   * the daemon stopped. A `stop-connector` that finished while `stop-supervisor` did not
   * leaves remote access off until that supervisor next starts.
   */
  actions: z
    .array(
      z.strictObject({
        name: hostShutdownServiceActionSchema,
        state: z.enum(['planned', 'started', 'finished', 'skipped']),
      }),
    )
    .max(4),
  connector: z.enum(['absent', 'running', 'stopped', 'unconfirmed', 'unknown']),
  daemon: z.enum(['running', 'stopped', 'unconfirmed', 'unknown']),
});

/**
 * Private output of `--start-daemon`: what became of the connector the latest shut down
 * stopped. A failed restore never fails the start and is never retried.
 */
export const hostShutdownRestoreResultSchema = z.strictObject({
  connector_restore: z.enum(['none', 'restored', 'not_needed', 'failed']),
});

export type HostShutdownOwner = z.infer<typeof hostShutdownOwnerSchema>;
export type HostShutdownReview = z.infer<typeof hostShutdownReviewSchema>;
export type HostShutdownCommand = z.infer<typeof hostShutdownCommandSchema>;
export type HostShutdownOwnerReason = z.infer<typeof hostShutdownOwnerReasonSchema>;
export type HostShutdownAttempt = z.infer<typeof hostShutdownAttemptSchema>;
export type HostShutdownReply = z.infer<typeof hostShutdownReplySchema>;
export type FrontendDaemonStop = z.infer<typeof frontendDaemonStopSchema>;
export type FrontendShutdownReview = z.infer<typeof frontendShutdownReviewSchema>;
export type FrontendShutdownRequest = z.infer<typeof frontendShutdownRequestSchema>;
export type FrontendShutdownPost = z.infer<typeof frontendShutdownPostSchema>;
export type FrontendShutdownProgress = z.infer<typeof frontendShutdownProgressSchema>;
export type FrontendConnectorRestore = z.infer<typeof frontendConnectorRestoreSchema>;
export type HostShutdownServicesResult = z.infer<typeof hostShutdownServicesResultSchema>;
export type HostShutdownServiceAction = z.infer<typeof hostShutdownServiceActionSchema>;
export type HostShutdownRestoreResult = z.infer<typeof hostShutdownRestoreResultSchema>;
