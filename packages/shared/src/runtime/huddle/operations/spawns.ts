import { z } from 'zod';
import { agentEffortSchema, agentModelSchema } from '../../../api/agents/launch-options.js';
import { agentModeSchema } from '../../../api/agents/sessions.js';
import { huddleAgentTargetSchema, huddleTurnScopeSchema } from './agents.js';
import { huddleRevisionSchema } from '../../../api/huddle/events.js';

/** Resolved host resources, not worker-selected defaults or a public create request. */
export const huddleSpawnRequestSchema = z.strictObject({
  projectId: huddleTurnScopeSchema.shape.owner.shape.project_id,
  worktree: z.string().min(1).max(4096),
  accountId: z.number().int().positive().safe(),
  agent: z.string().min(1).max(100),
  mode: agentModeSchema,
  title: z.string().min(1).max(200),
  /**
   * Present only when true, so a request that does not skip keeps the exact
   * shape, intent and receipt of earlier owners (spawnOptions 1).
   */
  skipPermissions: z.literal(true).optional(),
  /**
   * Present only when set (spawnOptions 2, peer agents X6), never null, so a
   * request without a choice keeps the shape, intent and receipt above.
   */
  model: agentModelSchema.optional(),
  effort: agentEffortSchema.optional(),
});
export type HuddleSpawnRequest = z.infer<typeof huddleSpawnRequestSchema>;
export const huddleSpawnScopeSchema = huddleTurnScopeSchema.omit({ target: true });
export type HuddleSpawnScope = z.infer<typeof huddleSpawnScopeSchema>;

/** A retained readiness result is historical evidence, not fresh turn admission. */
export const huddleSpawnOutcomeSchema = z.strictObject({
  agent: huddleAgentTargetSchema,
  receipt: huddleRevisionSchema,
});
export type HuddleSpawnOutcome = z.infer<typeof huddleSpawnOutcomeSchema>;
