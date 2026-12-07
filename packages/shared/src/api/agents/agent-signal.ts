import { z } from 'zod';

/**
 * POST /agent-signal (SPEC §4/§6) — the agent-hook status side-channel.
 * Deliberately OUTSIDE /api: the caller is a hook process the agent spawned on
 * the daemon's own host (e.g. Claude Code's Stop/Notification hooks), which
 * has no bearer token. It authenticates with the per-session `nonce` the
 * daemon injected into the agent PTY's environment at spawn — single-purpose,
 * unguessable, dead once the session's PTY exits. Every process the agent
 * starts inherits that environment, its tool commands included, so the nonce
 * shows a signal comes from the agent's process tree, never that a hook sent
 * it. `state` maps to the session status: `working` → running,
 * `waiting_input` → waiting_input.
 */
const statusSignalSchema = z.object({
  nonce: z.string().min(16),
  state: z.enum(['working', 'waiting_input']),
});

/** Exact top-level native lifecycle transition reported by an adapter hook. */
export const agentLifecycleSignalSchema = z.object({
  nonce: z.string().min(16),
  event: z.enum(['session_start', 'session_end']),
  /** Agent-native conversation id. Required for a start; optional on a best-effort end hook. */
  agent_session_ref: z.string().min(1).optional(),
  cwd: z.string().min(1),
  source: z.enum(['startup', 'resume', 'clear', 'fork', 'compact', 'exit', 'other']),
  parent_agent_session_ref: z.string().min(1).optional(),
  native_title: z.string().optional(),
  native_created_at: z.iso.datetime({ offset: true }).optional(),
  native_updated_at: z.iso.datetime({ offset: true }).optional(),
});

/** A bounded top-level turn observed by an adapter's native hook/plugin. */
export const agentTurnSignalSchema = z.object({
  nonce: z.string().min(16).max(200),
  event: z.enum(['turn_start', 'turn_complete', 'turn_failed']),
  agent_session_ref: z.string().min(1).max(200),
  turn_id: z.string().min(1).max(200),
  prompt_hash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  reply: z
    .string()
    .max(256 * 1024)
    .refine((value) => new TextEncoder().encode(value).length <= 256 * 1024)
    .optional(),
  error: z.string().max(4096).optional(),
});
export type AgentTurnSignal = z.infer<typeof agentTurnSignalSchema>;

/** Bounds of a prompt hook signal, in UTF-8 bytes unless named otherwise. */
export const AGENT_PROMPT_LIMITS = {
  /** All `preview_*` fields together. */
  previewBytes: 2048,
  toolBytes: 128,
  commandBytes: 1024,
  pathsBytes: 1024,
  lengthsBytes: 256,
  targetBytes: 512,
  keysBytes: 512,
  /** Characters (code points), as the dialog would show them. */
  fingerprintChars: 120,
} as const;

const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;
const boundedText = (bytes: number) =>
  z
    .string()
    .max(bytes)
    .refine((value) => utf8Bytes(value) <= bytes);

/** The digest of the sorted-key tool input, as the transcript's `tool_call.input_sha256`. */
export const agentPromptInputDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

/** The start of the command or first path, to check against the dialog on screen. */
export const agentPromptFingerprintSchema = z
  .string()
  .max(AGENT_PROMPT_LIMITS.fingerprintChars * 2)
  .refine((value) => Array.from(value).length <= AGENT_PROMPT_LIMITS.fingerprintChars);

const previewFields = {
  preview_tool: boundedText(AGENT_PROMPT_LIMITS.toolBytes).optional(),
  preview_command: boundedText(AGENT_PROMPT_LIMITS.commandBytes).optional(),
  /** Paths joined with newlines. */
  preview_paths: boundedText(AGENT_PROMPT_LIMITS.pathsBytes).optional(),
  /** How many paths did not fit, as decimal digits. */
  preview_paths_rest: z
    .string()
    .regex(/^[0-9]{1,9}$/)
    .optional(),
  /** One byte length per shown path, joined with newlines. */
  preview_bytes: boundedText(AGENT_PROMPT_LIMITS.lengthsBytes).optional(),
  /** A URL, search query or pattern. */
  preview_target: boundedText(AGENT_PROMPT_LIMITS.targetBytes).optional(),
  /** Top-level input key names joined with commas. */
  preview_keys: boundedText(AGENT_PROMPT_LIMITS.keysBytes).optional(),
};

const previewWithin = (values: Record<string, unknown>) =>
  Object.values(values).reduce<number>(
    (sum, value) => sum + (value === undefined ? 0 : utf8Bytes(String(value))),
    0,
  ) <= AGENT_PROMPT_LIMITS.previewBytes;

/**
 * The same preview as an open prompt signal carries, without the `preview_`
 * prefix, for owner state (roadmap chat-mode C22). At most 2 KiB together.
 */
export const agentPromptPreviewSchema = z
  .object({
    tool: previewFields.preview_tool,
    command: previewFields.preview_command,
    paths: previewFields.preview_paths,
    paths_rest: previewFields.preview_paths_rest,
    bytes: previewFields.preview_bytes,
    target: previewFields.preview_target,
    keys: previewFields.preview_keys,
  })
  .refine((preview) => previewWithin(preview));
export type AgentPromptPreview = z.infer<typeof agentPromptPreviewSchema>;

/**
 * A permission request reported by an adapter's non-blocking prompt hook (roadmap
 * chat-mode 3.10). It never decides anything: the agent's own dialog stays the
 * authority. One flat object, because the owner's signal parser refuses nesting
 * and arrays. `prompt_open` describes the request with a bounded preview (paths
 * and byte lengths for edits, never content), `prompt_close` names the call that
 * ended, and `prompt_notice` says a permission dialog is waiting without naming it.
 * `input_sha256` is the sorted-key digest of the tool input, matching the
 * transcript's `tool_call.input_sha256`. `subagent` marks an open or close of a
 * subagent's own call. Such an open carries the call identity and no preview or
 * fingerprint, and it can never become an answerable prompt.
 */
export const agentPromptSignalSchema = z
  .object({
    nonce: z.string().min(16).max(200),
    event: z.enum(['prompt_open', 'prompt_close', 'prompt_notice']),
    agent_session_ref: z.string().min(1).max(200),
    tool_name: z.string().min(1).max(AGENT_PROMPT_LIMITS.toolBytes).optional(),
    input_sha256: agentPromptInputDigestSchema.optional(),
    input_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    reason: z.enum(['done', 'failed', 'denied']).optional(),
    subagent: z.literal(true).optional(),
    ...previewFields,
    fingerprint: agentPromptFingerprintSchema.optional(),
  })
  .refine((signal) =>
    previewWithin(
      Object.fromEntries(Object.entries(signal).filter(([key]) => key.startsWith('preview_'))),
    ),
  );
export type AgentPromptSignal = z.infer<typeof agentPromptSignalSchema>;

export const agentSignalRequestSchema = z.union([
  statusSignalSchema,
  agentLifecycleSignalSchema,
  agentTurnSignalSchema,
  agentPromptSignalSchema,
]);
export type AgentSignalRequest = z.infer<typeof agentSignalRequestSchema>;

export function isAgentPromptSignal(signal: AgentSignalRequest): signal is AgentPromptSignal {
  return (
    'event' in signal &&
    (signal.event === 'prompt_open' ||
      signal.event === 'prompt_close' ||
      signal.event === 'prompt_notice')
  );
}
