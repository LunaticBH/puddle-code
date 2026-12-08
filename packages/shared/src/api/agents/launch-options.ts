import { z } from 'zod';

/**
 * A session's model and effort (28.53, roadmap chat-mode C28). Puddle passes them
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

/** The effort levels an agent can be launched with. */
export const AGENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] as const;
export const agentEffortSchema = z.enum(AGENT_EFFORTS);
export type AgentEffort = z.infer<typeof agentEffortSchema>;

/**
 * An adapter's catalogue for the pickers on `GET /api/agents` (28.53). A model
 * outside the list stays allowed: the list names common choices, not every one.
 */
export const agentLaunchOptionsSchema = z.object({
  models: z.array(z.object({ value: agentModelSchema, label: z.string().min(1).max(64) })).max(32),
  efforts: z.array(agentEffortSchema).max(AGENT_EFFORTS.length),
});
export type AgentLaunchOptions = z.infer<typeof agentLaunchOptionsSchema>;
