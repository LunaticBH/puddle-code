import { z } from 'zod';

/**
 * A session's model and effort (fork 63, roadmap chat-mode C28). Puddle passes them
 * to the agent as launch arguments on every launch and resume, so they never
 * change an account's own settings. Null means the agent's own default.
 */

/**
 * A model name or alias, such as `sonnet` or `opus[1m]`. Letters, digits, dots,
 * underscores, brackets and hyphens, starting with a letter or digit, so a value
 * can never be read as another option and never holds a space or a line break.
 */
export const agentModelSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,99}$/, 'Not a model name');
export type AgentModel = z.infer<typeof agentModelSchema>;

/**
 * The effort levels an agent can be launched with: the ones `claude --help`
 * lists for `--effort` (Claude Code 2.1.303), then `ultra` and `persistent`
 * (fork 113, peer agents X4), which `codex debug models` lists for some Codex
 * models on codex-cli 0.177.4 and a test workspace accepted. A level that only
 * a typed `/effort` offers is not a launch argument and is not here. Each
 * adapter's catalogue names the levels it takes, so no agent takes every one.
 */
export const AGENT_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const;
/** The application minor `ultra` and `persistent` arrived in (peer agents X4). */
export const CODEX_EFFORTS_FEATURE = { fork: 113 } as const;
export const agentEffortSchema = z.enum(AGENT_EFFORTS);
export type AgentEffort = z.infer<typeof agentEffortSchema>;

const agentEffortListSchema = z.array(agentEffortSchema).max(AGENT_EFFORTS.length);

/**
 * An adapter's catalogue for the pickers on `GET /api/agents` (fork 63). A model
 * outside the list stays allowed: the list names common choices, not every one.
 * A model may carry its own `efforts` (fork 104, peer agents X2) where the agent's
 * levels differ per model. Without one the model takes the adapter's `efforts`.
 */
export const agentLaunchOptionsSchema = z.object({
  models: z
    .array(
      z.object({
        value: agentModelSchema,
        label: z.string().min(1).max(64),
        efforts: agentEffortListSchema.optional(),
      }),
    )
    .max(32),
  efforts: agentEffortListSchema,
});
export type AgentLaunchOptions = z.infer<typeof agentLaunchOptionsSchema>;

/**
 * The efforts an agent takes with `model` (fork 104, peer agents X2): a listed
 * model's own list, else the adapter's. A model the catalogue does not list,
 * and the agent's own default model (null), take the union of every listed
 * level in the shared order, since which one the agent runs is not known here.
 * A catalogue without per-model lists keeps the adapter's list as it is.
 */
export function effortsFor(catalogue: AgentLaunchOptions, model: AgentModel | null): AgentEffort[] {
  const entry = model === null ? undefined : catalogue.models.find((m) => m.value === model);
  if (entry) return [...(entry.efforts ?? catalogue.efforts)];
  if (!catalogue.models.some((m) => m.efforts)) return [...catalogue.efforts];
  const listed = new Set<AgentEffort>(catalogue.efforts);
  for (const m of catalogue.models) for (const effort of m.efforts ?? []) listed.add(effort);
  return AGENT_EFFORTS.filter((effort) => listed.has(effort));
}

/**
 * `PUT /api/sessions/:id/agent-settings` (fork 64, roadmap chat-mode C29): the
 * session's whole choice. Both keys are required, so a body never leaves one
 * value unchanged by omission. Null clears it to the agent's own default.
 */
export const agentSettingsRequestSchema = z
  .object({ model: agentModelSchema.nullable(), effort: agentEffortSchema.nullable() })
  .strict();
export type AgentSettingsRequest = z.infer<typeof agentSettingsRequestSchema>;

/**
 * Whether a choice can be stored: `available`, `agent_unsupported` (a terminal,
 * or an agent without a catalogue) or `runtime_outdated` (the selected runtime
 * release would drop it, so only clearing is accepted).
 */
export const AGENT_SETTINGS_CHOICES = [
  'available',
  'agent_unsupported',
  'runtime_outdated',
] as const;

/** `GET` and `PUT /api/sessions/:id/agent-settings` (fork 64): the stored choice. */
export const agentSettingsSchema = z
  .object({
    model: agentModelSchema.nullable(),
    effort: agentEffortSchema.nullable(),
    choose: z.enum(AGENT_SETTINGS_CHOICES),
    /** The agent's catalogue for the pickers, absent for an agent without one. */
    launch_options: agentLaunchOptionsSchema.optional(),
  })
  .strict();
export type AgentSettings = z.infer<typeof agentSettingsSchema>;
