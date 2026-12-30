import { z } from 'zod';
import { isQualifiedHostPath } from '../host-path.js';
import {
  runtimeNativeTurnCursorSchema,
  runtimeNativeTurnPageSchema,
  runtimeNativeTurnStatusSchema,
  runtimeTurnOriginSchema,
} from './native-turns.js';
import {
  AGENT_PROMPT_LIMITS,
  agentPromptFingerprintSchema,
  agentPromptInputDigestSchema,
  agentPromptPreviewSchema,
} from '../api/agents/agent-signal.js';
import { agentEffortSchema, agentModelSchema } from '../api/agents/launch-options.js';

/** Private daemon ↔ runtime contract, independent of the application and remote protocols. */
export const RUNTIME_PROTOCOL_VERSION = { major: 1, minor: 4 } as const;

export const RUNTIME_LIMITS = {
  frameBytes: 8 * 1024 * 1024,
  inputBytes: 64 * 1024,
  outputBytes: 256 * 1024,
  pendingRequests: 64,
  queuedBytes: 16 * 1024 * 1024,
  requestMs: 15_000,
  handshakeMs: 5_000,
  terminals: 32,
  journalEvents: 4096,
  journalBytes: 2 * 1024 * 1024,
  eventPage: 256,
  turnPromptBytes: 64 * 1024,
  turnReplyBytes: 256 * 1024,
  environmentVariables: 128,
  environmentValueBytes: 32 * 1024,
  historySegments: 256,
  historyLogBytes: 64 * 1024 * 1024,
  historyLogFiles: 1024,
  historySnapshotBytes: 64 * 1024 * 1024,
  pendingCheckpoints: 64,
  pendingCheckpointBytes: 16 * 1024 * 1024,
  launchRefs: 16_384,
} as const;

const id = z.uuid();
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const text = z.string().max(4096);
let hostPlatformOverride: string | undefined;
/**
 * The platform whose host path rule runtime records are parsed under: the
 * platform this code runs on, read at parse time (never at module load, so a
 * bundle judges paths where it runs). Without a Node `process`, the POSIX rule.
 */
function runtimeHostPlatform(): string {
  return hostPlatformOverride ?? globalThis.process?.platform ?? 'linux';
}
/**
 * Parse runtime records as a host running `platform` would, until the returned
 * function restores the previous platform: the seam that lets tests check both
 * host path rules, or fixtures that describe a POSIX host, on any OS.
 */
export function overrideRuntimeHostPlatform(platform: string): () => void {
  const previous = hostPlatformOverride;
  hostPlatformOverride = platform;
  return () => {
    hostPlatformOverride = previous;
  };
}
/** `overrideRuntimeHostPlatform` for the duration of the synchronous `parse`. */
export function withRuntimeHostPlatform<T>(platform: string, parse: () => T): T {
  const restore = overrideRuntimeHostPlatform(platform);
  try {
    return parse();
  } finally {
    restore();
  }
}
/**
 * A fully qualified path on the runtime's host (`isQualifiedHostPath`): `/`-rooted
 * off Windows, as in every earlier runtime protocol, and a drive or UNC path on
 * Windows (1.3).
 */
export const runtimeHostPathSchema = text.refine(
  (value) => isQualifiedHostPath(value, runtimeHostPlatform()),
  'Absolute host path required',
);
const path = runtimeHostPathSchema;
const protocol = z.object({ major: sequence, minor: sequence });
const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
const terminalName = z.string().regex(/^(agent|shell-[1-9][0-9]{0,5})$/);
const size = { cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(1000) };
const environmentName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .max(256);
const environmentValue = z
  .string()
  .max(RUNTIME_LIMITS.environmentValueBytes)
  .refine(
    (value) =>
      !value.includes('\0') &&
      new TextEncoder().encode(value).length <= RUNTIME_LIMITS.environmentValueBytes,
  );
export const runtimeEnvDeltaSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('unset'), name: environmentName }),
  z.object({
    op: z.literal('set'),
    name: environmentName,
    value: environmentValue,
  }),
]);
export type RuntimeEnvDelta = z.infer<typeof runtimeEnvDeltaSchema>;

/** Private launch seed; the runtime caches reports while puddled remains the application DB writer. */
export const runtimeCaptureSchema = z.object({
  enabled: z.boolean(),
  values: z
    .record(environmentName, environmentValue)
    .refine((values) => Object.keys(values).length <= RUNTIME_LIMITS.environmentVariables),
});
export const runtimeEnvironmentStateSchema = z.object({
  enabled: z.boolean(),
  count: z.number().int().min(0).max(RUNTIME_LIMITS.environmentVariables),
});

/** Separate from REST models so application changes cannot silently change this contract. */
export const runtimeIdentitySchema = z.object({
  runtime_id: id,
  incarnation: id,
  launch_id: id,
  profile_id: z.string().regex(/^[a-f0-9]{10}$/),
  project_id: z.string().regex(/^[a-f0-9]{10}$/),
  session_id: id,
  canonical_worktree_path: path,
});
export type RuntimeIdentity = z.infer<typeof runtimeIdentitySchema>;

export const runtimeTerminalSchema = z.object({
  term: terminalName,
  generation: id,
  pid: z.number().int().positive().nullable(),
  exit_code: z.number().int().nullable(),
  ...size,
});
export type RuntimeTerminal = z.infer<typeof runtimeTerminalSchema>;

export const runtimeThemeSchema = z.object({
  fg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type RuntimeTheme = z.infer<typeof runtimeThemeSchema>;

/** One current attention condition, not a replayable history of alerts. */
export const runtimeAttentionSchema = z.object({
  id,
  segment_id: id,
  reason: z.enum(['waiting_input', 'exited']),
  created_at: z.iso.datetime().max(32),
});
export type RuntimeAttention = z.infer<typeof runtimeAttentionSchema>;

/**
 * One current usage-limit condition for the owner's current segment, never a
 * history. A `screen` match can come from model output that prints the phrase,
 * so only `hook` and `status_row` may ever drive an automatic switch. A source a
 * later owner adds reads as `screen`, the weakest, so it fails closed instead of
 * breaking this parser.
 */
export const runtimeLimitSchema = z.object({
  id,
  segment_id: id,
  observed_at: z.iso.datetime().max(32),
  source: z.enum(['screen', 'status_row', 'hook']).catch('screen'),
});
export type RuntimeLimit = z.infer<typeof runtimeLimitSchema>;
export type RuntimeLimitSource = RuntimeLimit['source'];

/**
 * The one permission prompt an owner believes is open (roadmap chat-mode C22),
 * held in owner memory only: never journaled or written to its state file. The
 * owner mints `id`, since the hook payload names no tool call. `permission`
 * describes the request from its hook signal. `notice` offers no answer: a
 * dialog is waiting but its open signal was lost or late, or it was answered
 * from the chat (C24 review) and keeps only its tool name, digest and size
 * until its close. A kind a later owner adds
 * reads as `notice`, which offers no answer, so it fails closed.
 */
export const runtimePromptSchema = z.object({
  id,
  segment_id: id,
  opened_at: z.iso.datetime().max(32),
  kind: z.enum(['permission', 'notice']).catch('notice'),
  tool_name: z.string().min(1).max(AGENT_PROMPT_LIMITS.toolBytes).optional(),
  input_sha256: agentPromptInputDigestSchema.optional(),
  input_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  preview: agentPromptPreviewSchema,
  fingerprint: agentPromptFingerprintSchema.optional(),
});
export type RuntimePrompt = z.infer<typeof runtimePromptSchema>;

export const runtimeSegmentSchema = z.object({
  id,
  start_cursor: sequence,
  agent_session_ref: z.string().min(1).max(200).nullable(),
});
export type RuntimeSegment = z.infer<typeof runtimeSegmentSchema>;

/** A mutation names the placement that the caller actually resolved, never a moving alias. */
export const runtimePlacementSchema = z.object({ segment_id: id, session_id: id });
export type RuntimePlacement = z.infer<typeof runtimePlacementSchema>;
export const runtimePlacementBindingSchema = runtimePlacementSchema.extend({ through: sequence });
export type RuntimePlacementBinding = z.infer<typeof runtimePlacementBindingSchema>;
export const runtimeCheckpointSchema = z
  .object({
    format: z.literal(1),
    identity: runtimeIdentitySchema,
    segment: runtimeSegmentSchema,
    through: sequence,
    terminal: runtimeTerminalSchema,
    data: z.string().max(RUNTIME_LIMITS.frameBytes),
  })
  .refine((value) => value.through >= value.segment.start_cursor);
export type RuntimeCheckpoint = z.infer<typeof runtimeCheckpointSchema>;

export const runtimeCommandSchema = z.object({
  file: text.min(1).refine((value) => !value.includes('\0')),
  args: z
    .array(
      z
        .string()
        .max(64 * 1024)
        .refine((value) => !value.includes('\0')),
    )
    .max(512),
  cwd: path,
  env: z
    .record(
      z
        .string()
        .regex(/^[^=\0]+$/)
        .max(256),
      z
        .string()
        .max(64 * 1024)
        .refine((value) => !value.includes('\0')),
    )
    .refine((value) => Object.keys(value).length <= 512, 'Too many environment variables'),
  ...size,
});
export type RuntimeCommand = z.infer<typeof runtimeCommandSchema>;

export const runtimeProviderLaunchSchema = z
  .object({
    id: z.string().min(1).max(64),
    config_dir: path,
    mode: z.enum(['interactive', 'headless']),
    skip_permissions: z.boolean(),
    command_args: z
      .array(
        z
          .string()
          .max(4096)
          .refine((s) => !s.includes('\0')),
      )
      .max(128)
      .optional(),
    prompt: z
      .string()
      .max(64 * 1024)
      .optional(),
    resume_ref: z.string().min(1).max(200).optional(),
    /** Exact adapter-declared id passed on a new preset-id launch, not a resume. */
    initial_ref: z.string().min(1).max(200).optional(),
    /** The launching controller can materialise a released copy independently of its source. */
    detached_forks: z.literal(1).optional(),
    detached_fresh_chats: z.literal(1).optional(),
    /** Existing native ids before a minted-id launch; recovery must exclude them. */
    prior_refs: z.array(z.string().min(1).max(200)).max(RUNTIME_LIMITS.launchRefs).optional(),
    /**
     * The session's stored model and effort (chat mode C28), passed to the agent
     * as launch arguments. An older owner strips them without an error, so the
     * daemon checks the selected release's `launchOptions: 1` before storing one.
     */
    model: agentModelSchema.optional(),
    effort: agentEffortSchema.optional(),
  })
  .refine(
    (value) => !(value.resume_ref && (value.initial_ref || value.prior_refs)),
    'A resume cannot carry new-launch identity evidence',
  );
export type RuntimeProviderLaunch = z.infer<typeof runtimeProviderLaunchSchema>;

/** Exact provider observations, with no nonce or application placement object. */
export const runtimeLifecycleSchema = z
  .object({
    event: z.enum(['session_start', 'session_end']),
    agent_session_ref: z.string().min(1).max(200).optional(),
    cwd: path,
    source: z.enum(['startup', 'resume', 'clear', 'fork', 'compact', 'exit', 'other']),
    parent_agent_session_ref: z.string().min(1).max(200).optional(),
    /** Detached saved copy of this bound source. Older controllers keep the source binding. */
    forked_agent_session_ref: z.string().min(1).max(200).optional(),
    fresh_agent_session_ref: z.string().min(1).max(200).optional(),
    native_title: z.string().max(4096).optional(),
    native_created_at: z.iso.datetime({ offset: true }).optional(),
    native_updated_at: z.iso.datetime({ offset: true }).optional(),
  })
  .refine(
    (value) => value.event !== 'session_start' || value.agent_session_ref !== undefined,
    'A native start requires an exact conversation ref',
  )
  .refine(
    (value) =>
      value.forked_agent_session_ref === undefined ||
      (value.event === 'session_start' &&
        value.source === 'other' &&
        value.agent_session_ref !== value.forked_agent_session_ref),
    'A detached fork requires distinct source and child refs',
  )
  .refine(
    (value) =>
      value.fresh_agent_session_ref === undefined ||
      (value.event === 'session_start' &&
        value.source === 'other' &&
        !value.forked_agent_session_ref &&
        value.agent_session_ref !== value.fresh_agent_session_ref),
    'A detached fresh conversation requires a distinct source and no fork parent',
  );
export type RuntimeLifecycle = z.infer<typeof runtimeLifecycleSchema>;

export const runtimeAgentStateSchema = z.object({
  native_turn_events: z.literal(1).optional(),
  /** The owner reports usage limits in `limit`. Older owners omit both. */
  limit_events: z.literal(1).optional(),
  /**
   * The owner reports permission prompts in `prompt`: its provider installed the
   * hooks that describe them. Absent means prompts are unknown, not that none is open.
   */
  prompt_events: z.literal(1).optional(),
  /**
   * The owner handles `answer-prompt` (chat mode C24). An owner without it
   * would refuse the unknown request by closing its connection, so the daemon
   * never sends it there.
   */
  prompt_answers: z.literal(1).optional(),
  /**
   * The owner passed the provider launch's `model` and `effort` to the agent
   * (chat mode C28). An owner without it ignored them.
   */
  launch_options: z.literal(1).optional(),
  provider: z.string().min(1).max(64),
  native_sync: z.enum(['full', 'fallback']),
  status: z.enum(['starting', 'running', 'waiting_input', 'exited']),
  agent_session_ref: z.string().min(1).max(200).nullable(),
  control_ready: z.boolean(),
  sidecar_pids: z.array(z.number().int().positive()).max(32),
  hidden_ports: z.array(z.number().int().min(1).max(65535)).max(64),
});
export type RuntimeAgentState = z.infer<typeof runtimeAgentStateSchema>;

export const runtimeTurnSchema = z.object({
  turn: sequence.refine((value) => value > 0),
  status: z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']),
  /** Native identity at admission; a new headless conversation may initially have none. */
  expected_ref: z.string().min(1).max(200).nullable(),
});
export type RuntimeTurn = z.infer<typeof runtimeTurnSchema>;

export const runtimeTurnResultSchema = runtimeTurnSchema
  .extend({
    reply: z
      .string()
      .max(RUNTIME_LIMITS.turnReplyBytes)
      .refine((value) => new TextEncoder().encode(value).length <= RUNTIME_LIMITS.turnReplyBytes)
      .optional(),
    error: z.string().max(4096).optional(),
  })
  .refine(
    (value) =>
      value.status === 'completed'
        ? value.reply !== undefined && value.error === undefined
        : value.reply === undefined &&
          (value.status === 'running' ? value.error === undefined : value.error !== undefined),
    'Turn outcome fields do not match its status',
  );
export type RuntimeTurnResult = z.infer<typeof runtimeTurnResultSchema>;

/** Essential observations are retained separately from disposable terminal output. */
export const runtimeRetainedEventSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('env-delta'),
    cursor: sequence,
    term: terminalName,
    generation: id,
    delta: runtimeEnvDeltaSchema,
  }),
  z.object({
    t: z.literal('cwd'),
    cursor: sequence,
    term: terminalName,
    generation: id,
    cwd: path,
  }),
  z.object({ t: z.literal('capture-env'), cursor: sequence, enabled: z.boolean() }),
  z.object({ t: z.literal('clear-env'), cursor: sequence }),
  z.object({
    t: z.literal('turn-started'),
    cursor: sequence,
    turn: runtimeTurnSchema.extend({ status: z.literal('running') }),
  }),
  z.object({
    t: z.literal('turn-finished'),
    cursor: sequence,
    result: runtimeTurnResultSchema.refine(
      (value) => value.status !== 'running',
      'Turn has not finished',
    ),
  }),
  z.object({
    t: z.literal('native-lifecycle'),
    cursor: sequence,
    lifecycle: runtimeLifecycleSchema,
    segment: runtimeSegmentSchema,
    previous_segment_id: id.nullable(),
  }),
  z.object({
    t: z.literal('native-collision'),
    cursor: sequence,
    agent_session_ref: z.string().min(1).max(200),
  }),
  z.object({ t: z.literal('terminal-created'), cursor: sequence, terminal: runtimeTerminalSchema }),
  z.object({
    t: z.literal('osc-title'),
    cursor: sequence,
    term: z.literal('agent'),
    generation: id,
    segment_id: id,
    title: z.string().min(1).max(80),
  }),
  z.object({
    t: z.literal('exit'),
    cursor: sequence,
    term: terminalName,
    generation: id,
    exit_code: z.number().int(),
  }),
]);
export type RuntimeRetainedEvent = z.infer<typeof runtimeRetainedEventSchema>;

export const runtimeJournalStatusSchema = z.object({
  cursor: sequence,
  acknowledged: sequence,
  lost_through: sequence,
  persistence_pending: z.boolean(),
});

export const runtimeEventPageSchema = z.object({
  events: z.array(runtimeRetainedEventSchema).max(RUNTIME_LIMITS.eventPage),
  through: sequence,
  more: z.boolean(),
  gap: z.boolean(),
  journal: runtimeJournalStatusSchema,
});
export type RuntimeEventPage = z.infer<typeof runtimeEventPageSchema>;

export const runtimeStateSchema = z.object({
  identity: runtimeIdentitySchema,
  build: z.string().min(1).max(128),
  /** Process-group separation does not establish survival of host session teardown. */
  lifetime: z.enum(['service', 'host_session', 'unknown']).optional(),
  protocol,
  state: z.enum(['prepared', 'running', 'exited', 'failed']),
  terminals: z.array(runtimeTerminalSchema).max(RUNTIME_LIMITS.terminals),
  event_cursor: sequence,
  command_cursor: sequence,
  persistence_pending: z.boolean(),
  journal: runtimeJournalStatusSchema,
  native_turns: runtimeNativeTurnStatusSchema.optional(),
  agent: runtimeAgentStateSchema.nullable(),
  turn: runtimeTurnSchema.nullable(),
  environment: runtimeEnvironmentStateSchema,
  /** Omitted by older experimental owners; null means no frontend report yet. */
  theme: runtimeThemeSchema.nullable().optional(),
  attention: runtimeAttentionSchema.nullable().optional(),
  /** Omitted by owners without `limit_events`; null means no limit known. */
  limit: runtimeLimitSchema.nullable().optional(),
  /**
   * Present only when the agent reports `prompt_events: 1`, and omitted by older
   * owners. Absent means prompts are unknown. Null means none is open.
   */
  prompt: runtimePromptSchema.nullable().optional(),
  /** Transient foreground hint for a terminal placement; never a native binding. */
  terminal_agent: z.string().min(1).max(64).nullable().optional(),
  binding: runtimePlacementBindingSchema.nullable(),
  history: z.object({
    current: runtimeSegmentSchema,
    pending_checkpoints: z.number().int().min(0).max(RUNTIME_LIMITS.pendingCheckpoints),
    gap: z.boolean(),
  }),
});
export type RuntimeState = z.infer<typeof runtimeStateSchema>;

export const runtimeRequestSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    id,
    protocol,
    runtime_id: id,
    incarnation: id,
    secret: hex64,
    controller_id: id,
    controller_epoch: sequence,
  }),
  /**
   * 1.3, Windows clients only: the first frame of a connection, before `hello`.
   * The owner answers `proven` with `ipcProof(home, 'runtime:<id>', challenge)`,
   * so a client sends the launch secret only to a server that can read the home.
   */
  z.object({ t: z.literal('challenge'), id, challenge: hex64 }),
  /**
   * 1.3: stop the owner gracefully, as SIGTERM does. Authorised by the launch
   * secret and identity alone, before or after `hello`, never by a controller.
   */
  z.object({
    t: z.literal('shutdown'),
    id,
    runtime_id: id,
    incarnation: id,
    secret: hex64,
  }),
  z.object({ t: z.literal('inspect'), id, sequence }),
  z.object({
    t: z.literal('attention-preview'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    attention_id: id,
  }),
  z.object({
    t: z.literal('theme'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    colours: runtimeThemeSchema,
  }),
  z.object({
    t: z.literal('bind-placement'),
    id,
    sequence,
    binding: runtimePlacementBindingSchema,
  }),
  z.object({
    t: z.literal('capture-env'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    enabled: z.boolean(),
  }),
  z.object({ t: z.literal('clear-env'), id, sequence, placement: runtimePlacementSchema }),
  z.object({
    t: z.literal('native-turns'),
    id,
    sequence,
    after: runtimeNativeTurnCursorSchema.nullable(),
  }),
  z.object({ t: z.literal('events'), id, sequence, after: sequence }),
  z.object({ t: z.literal('ack-events'), id, sequence, through: sequence }),
  z.object({
    t: z.literal('start-turn'),
    origin: runtimeTurnOriginSchema.optional(),
    id,
    sequence,
    placement: runtimePlacementSchema,
    turn: runtimeTurnSchema.shape.turn,
    expected_ref: runtimeTurnSchema.shape.expected_ref,
    prompt: z
      .string()
      .min(1)
      .max(RUNTIME_LIMITS.turnPromptBytes)
      .refine((value) => new TextEncoder().encode(value).length <= RUNTIME_LIMITS.turnPromptBytes),
    output_schema: z
      .record(z.string().max(256), z.unknown())
      .refine(
        (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 64 * 1024,
        'Output schema exceeds its byte limit',
      )
      .optional(),
  }),
  z.object({ t: z.literal('turn-result'), id, sequence, turn: runtimeTurnSchema.shape.turn }),
  z.object({
    t: z.literal('cancel-turn'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    turn: runtimeTurnSchema.shape.turn,
  }),
  z.object({ t: z.literal('snapshot'), id, sequence, term: terminalName, generation: id }),
  z.object({
    t: z.literal('segment-snapshot'),
    id,
    sequence,
    segment_id: id,
    term: terminalName,
    generation: id,
  }),
  z.object({
    t: z.literal('input'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    term: terminalName,
    generation: id,
    data: z.string().max(RUNTIME_LIMITS.inputBytes),
    source: z.enum(['human', 'script']),
  }),
  z.object({
    t: z.literal('resize'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    term: terminalName,
    generation: id,
    ...size,
  }),
  z.object({
    t: z.literal('spawn-shell'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    term: terminalName.refine((value) => value !== 'agent'),
    command: runtimeCommandSchema,
  }),
  z.object({
    t: z.literal('kill-terminal'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    term: terminalName,
    generation: id,
  }),
  z.object({ t: z.literal('stop'), id, sequence, placement: runtimePlacementSchema }),
  /**
   * Type the plain answer to the open prompt `prompt_id`, only after the owner's
   * own screen check (chat mode C24). Sent once and never retried.
   */
  z.object({
    t: z.literal('answer-prompt'),
    id,
    sequence,
    placement: runtimePlacementSchema,
    prompt_id: id,
    choice: z.enum(['approve', 'deny']),
  }),
]);
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>;

/**
 * What the owner did with `answer-prompt`. Only `sent` typed anything. An
 * outcome this parser does not know reads as `uncertain`, never as a refusal.
 */
export const runtimePromptAnswerOutcomeSchema = z
  .enum(['sent', 'prompt_changed', 'prompt_not_on_screen', 'prompt_unchecked', 'uncertain'])
  .catch('uncertain');
export type RuntimePromptAnswerOutcome = z.infer<typeof runtimePromptAnswerOutcomeSchema>;

export const runtimeResponseSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('attention-preview'), id, attention_id: id, text: z.string().max(4096) }),
  z.object({ t: z.literal('state'), id, state: runtimeStateSchema }),
  z.object({ t: z.literal('ok'), id }),
  /** 1.3: the answer to `challenge`. */
  z.object({ t: z.literal('proven'), id, proof: hex64 }),
  z.object({
    t: z.literal('prompt-answer'),
    id,
    prompt_id: id,
    outcome: runtimePromptAnswerOutcomeSchema,
  }),
  z.object({
    t: z.literal('env-cleared'),
    id,
    through: sequence,
    cleared: z.number().int().min(0).max(RUNTIME_LIMITS.environmentVariables),
  }),
  z.object({ t: z.literal('native-turns'), id, page: runtimeNativeTurnPageSchema }),
  z.object({ t: z.literal('events'), id, page: runtimeEventPageSchema }),
  z.object({ t: z.literal('turn'), id, result: runtimeTurnResultSchema }),
  z.object({ t: z.literal('segment-snapshot'), id, checkpoint: runtimeCheckpointSchema }),
  z.object({
    t: z.literal('snapshot'),
    id,
    term: terminalName,
    generation: id,
    cursor: sequence,
    segment_id: id,
    data: z.string().max(RUNTIME_LIMITS.frameBytes),
  }),
  z.object({
    t: z.literal('error'),
    id,
    code: z.enum([
      'invalid_request',
      'incompatible',
      'unauthorised',
      'fenced',
      'busy',
      'stale_terminal',
      'stale_placement',
      'duplicate_request',
      'result_unavailable',
      'failed',
    ]),
    message: z.string().max(1024),
  }),
]);
export type RuntimeResponse = z.infer<typeof runtimeResponseSchema>;

export const runtimeEventSchema = z.discriminatedUnion('t', [
  ...runtimeRetainedEventSchema.options,
  z.object({
    t: z.literal('terminal-agent-state'),
    cursor: sequence,
    agent: z.string().min(1).max(64).nullable(),
  }),
  z.object({
    t: z.literal('attention-state'),
    cursor: sequence,
    attention: runtimeAttentionSchema.nullable(),
  }),
  /** Not journaled, like attention. An older daemon ignores the unknown type. */
  z.object({
    t: z.literal('limit-state'),
    cursor: sequence,
    limit: runtimeLimitSchema.nullable(),
  }),
  /** Not journaled, like limits. An older daemon ignores the unknown type. */
  z.object({
    t: z.literal('prompt-state'),
    cursor: sequence,
    prompt: runtimePromptSchema.nullable(),
  }),
  z.object({ t: z.literal('agent-state'), cursor: sequence, agent: runtimeAgentStateSchema }),
  z.object({
    t: z.literal('output'),
    cursor: sequence,
    term: terminalName,
    generation: id,
    segment_id: id,
    data: z.string().max(RUNTIME_LIMITS.outputBytes),
  }),
]);
export type RuntimeEvent = z.infer<typeof runtimeEventSchema>;

export const runtimeMessageSchema = z.union([runtimeResponseSchema, runtimeEventSchema]);
export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;

const messageTypes = new Set([
  ...runtimeResponseSchema.options.map((schema) => schema.shape.t.value),
  ...runtimeEventSchema.options.map((schema) => schema.shape.t.value),
]);
const messageEnvelope = z.object({ t: z.string().min(1).max(64) });

/** Future additive event types are ignored; malformed known messages remain errors. */
export function parseRuntimeMessage(value: unknown): RuntimeMessage | null {
  const envelope = messageEnvelope.parse(value);
  if (!(messageTypes as ReadonlySet<string>).has(envelope.t)) return null;
  return runtimeMessageSchema.parse(value);
}

/** Compare protocol identity only; a newer additive minor remains compatible. */
export function compatibleRuntimeProtocol(peer: { major: number; minor: number }): boolean {
  return peer.major === RUNTIME_PROTOCOL_VERSION.major;
}
