import { z } from 'zod';

/**
 * The resident Windows supervisor's private control pipe, `ipcPath(home,
 * 'supervisor')` (stage 2 plan, S2-8; protocol/fork.md "Private Windows
 * supervisor pipe"). One supervisor per home parents Windows runtime owners
 * (supervision kind `windows`): it starts each as a detached hidden child,
 * never restarts one, relays an authenticated graceful stop and ends what a
 * dead owner left on its consoles. Each connection carries one JSON line
 * each way. The answer's `proof` is `ipcProof(home, 'supervisor',
 * challenge)`: a pipe's name protects nothing on Windows, so a client
 * believes only a proven answer.
 *
 * This is the private contract's version 1, separate from the application
 * and runtime protocols. A request for another version, or a verb this
 * supervisor does not know, is answered `{t: 'error', code: 'unsupported'}`
 * (with its proof), so a newer client can tell an older supervisor apart.
 *
 * Version 2 (stage 4 plan, S4-7) makes the supervisor the Windows
 * equivalent of the systemd or launchd units for `puddled` and the
 * connector. It adds the verbs in SUPERVISOR_V2_VERBS, and every version 2
 * answer carries `daemon` and `connector` (supervisorServiceSchema). A
 * version 1 request is still answered in the version 1 shape, so a stage 2
 * or stage 3 daemon keeps working against a newer supervisor.
 */
export const SUPERVISOR_CONTRACT_VERSION = 1;
export const SUPERVISOR_CONTRACT_V2 = 2;

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
const pid = z.number().int().positive().max(0xffffffff);
const unixMs = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const SUPERVISOR_VERBS = [
  'status',
  'start-runtime',
  'stop-runtime',
  'runtimes',
  'shutdown',
] as const;
export type SupervisorVerb = (typeof SUPERVISOR_VERBS)[number];

/**
 * What every request carries: read first, so that an unknown version or
 * verb can be answered `unsupported` rather than dropped.
 */
export const supervisorEnvelopeSchema = z.object({
  v: z.number().int().positive().max(0xffff),
  t: z.string().min(1).max(64),
  challenge: hex64,
});

export const supervisorRequestSchema = z.discriminatedUnion('t', [
  z
    .object({
      v: z.literal(SUPERVISOR_CONTRACT_VERSION),
      t: z.enum(['status', 'runtimes', 'shutdown']),
      challenge: hex64,
    })
    .strict(),
  z
    .object({
      v: z.literal(SUPERVISOR_CONTRACT_VERSION),
      t: z.enum(['start-runtime', 'stop-runtime']),
      challenge: hex64,
      runtime_id: z.uuid(),
    })
    .strict(),
]);
export type SupervisorRequest = z.infer<typeof supervisorRequestSchema>;

/** One owner the supervisor started or re-adopted, as it last saw it. */
export const supervisorRuntimeSchema = z
  .object({
    runtime_id: z.uuid(),
    /** Null only while a start has not spawned yet. */
    pid: pid.nullable(),
    /** As Windows records it; null when it could not be read before the owner exited. */
    created_at_ms: unixMs.nullable(),
    state: z.enum(['starting', 'running', 'stopping', 'exited']),
    /** Once exited: the owner's status, null when unknown (a re-adopted owner's). */
    exit_code: z.number().int().nullable().optional(),
  })
  .strict();
export type SupervisorRuntime = z.infer<typeof supervisorRuntimeSchema>;

/** The bound on `runtimes`: the supervisor keeps no more exited owners than this. */
export const SUPERVISOR_RUNTIMES_MAX = 512;

export const supervisorResponseSchema = z
  .object({
    t: z.literal('supervisor'),
    v: z.literal(SUPERVISOR_CONTRACT_VERSION),
    proof: hex64,
    pid,
    /** The supervisor's own creation time; null when its ConPTY helper could not show it. */
    created_at_ms: unixMs.nullable(),
    /** `shutdown` was accepted: it starts nothing more. */
    stopping: z.boolean(),
    /**
     * It runs in a job that would end its owners with it (a job that kills
     * on close, or one its ConPTY helper cannot show is safe): it refuses
     * `start-runtime`, and a daemon must not select it.
     */
    contained: z.boolean(),
    /** Every owner it knows (`runtimes`), or the one a start or stop named. */
    runtimes: z.array(supervisorRuntimeSchema).max(SUPERVISOR_RUNTIMES_MAX).optional(),
    /** For `start-runtime` and `stop-runtime`. */
    outcome: z.enum(['accepted', 'already', 'refused']).optional(),
    message: z.string().max(512).optional(),
  })
  .strict();
export type SupervisorResponse = z.infer<typeof supervisorResponseSchema>;

export const supervisorErrorSchema = z
  .object({
    t: z.literal('error'),
    proof: hex64,
    /** `unsupported`: another contract version or an unknown verb. `invalid_request`: a malformed known one. */
    code: z.enum(['unsupported', 'invalid_request']),
  })
  .strict();
export type SupervisorError = z.infer<typeof supervisorErrorSchema>;

export const supervisorReplySchema = z.discriminatedUnion('t', [
  supervisorResponseSchema,
  supervisorErrorSchema,
]);
export type SupervisorReply = z.infer<typeof supervisorReplySchema>;

/**
 * Version 2 (S4-7): the version 1 verbs, plus `daemon` (the version 2
 * status), `start-daemon`, `stop-daemon`, `start-connector` and
 * `stop-connector`.
 */
export const SUPERVISOR_V2_VERBS = [
  ...SUPERVISOR_VERBS,
  'daemon',
  'start-daemon',
  'stop-daemon',
  'start-connector',
  'stop-connector',
] as const;
export type SupervisorV2Verb = (typeof SUPERVISOR_V2_VERBS)[number];
/** The verbs only a version 2 supervisor knows. */
export type SupervisorServiceVerb = Exclude<SupervisorV2Verb, SupervisorVerb>;

export const supervisorRequestV2Schema = z.discriminatedUnion('t', [
  z
    .object({
      v: z.literal(SUPERVISOR_CONTRACT_V2),
      t: z.enum([
        'status',
        'runtimes',
        'shutdown',
        'daemon',
        'start-daemon',
        'stop-daemon',
        'start-connector',
        'stop-connector',
      ]),
      challenge: hex64,
    })
    .strict(),
  z
    .object({
      v: z.literal(SUPERVISOR_CONTRACT_V2),
      t: z.enum(['start-runtime', 'stop-runtime']),
      challenge: hex64,
      runtime_id: z.uuid(),
    })
    .strict(),
]);
export type SupervisorRequestV2 = z.infer<typeof supervisorRequestV2Schema>;

/**
 * The daemon or the connector as the supervisor parents it. `stopped`: not
 * running and nothing scheduled (never started, asked to stop, exited 0 or
 * 75, or given up). `restarting`: an abnormal exit is waiting out its
 * backoff. `restarts` counts automatic restarts since the last explicit
 * start; `given_up` is set after ten failures in ten minutes and cleared by
 * the next explicit start.
 */
export const supervisorServiceSchema = z
  .object({
    state: z.enum(['stopped', 'starting', 'running', 'stopping', 'restarting']),
    pid: pid.nullable(),
    created_at_ms: unixMs.nullable(),
    restarts: z.number().int().nonnegative().max(0xffffffff),
    given_up: z.boolean(),
  })
  .strict();
export type SupervisorService = z.infer<typeof supervisorServiceSchema>;

/** A version 2 answer: the version 1 fields with `v: 2`, plus `daemon` and `connector`. */
export const supervisorResponseV2Schema = supervisorResponseSchema
  .extend({
    v: z.literal(SUPERVISOR_CONTRACT_V2),
    daemon: supervisorServiceSchema,
    connector: supervisorServiceSchema,
  })
  .strict();
export type SupervisorResponseV2 = z.infer<typeof supervisorResponseV2Schema>;

/** Any proven answer of either version; a client also checks `v` against what it asked. */
export const supervisorAnyReplySchema = z.union([
  supervisorResponseSchema,
  supervisorResponseV2Schema,
  supervisorErrorSchema,
]);
export type SupervisorAnyReply = z.infer<typeof supervisorAnyReplySchema>;

/** Bound on one line either way (a full `runtimes` answer fits well within it). */
export const SUPERVISOR_LINE_BYTES = 128 * 1024;
