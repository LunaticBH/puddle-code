import { z } from 'zod';

/**
 * Skip permissions on huddle spawns (application 28.100, artifacts and
 * schedules A6). A node parameter with the `permissions` editor asks that the
 * agents it spawns skip permission questions. Start and Apply refuse with 409
 * `huddle_skip_unavailable` when the launch rule would refuse it for the
 * node's account. A client may read the refusal's `details` with this schema.
 */
export const HUDDLE_SKIP_PERMISSIONS_FEATURE = { major: 28, minor: 100 } as const;

/**
 * Why skipping is not allowed: `adapter` when the agent cannot skip, `profile`
 * when the profile setting is off, `account` when the account's own opt-in is
 * off, and `no_account` when the node binds no account to check.
 */
export const huddleSkipRefusalReasonSchema = z.enum([
  'adapter',
  'profile',
  'account',
  'no_account',
]);
export type HuddleSkipRefusalReason = z.infer<typeof huddleSkipRefusalReasonSchema>;

/**
 * `details` of 409 `huddle_skip_unavailable`. `account_id` names the node's
 * account and is absent for `no_account`. Unknown keys are dropped, so a later
 * version may add a detail.
 */
export const huddleSkipRefusalSchema = z.object({
  reason: huddleSkipRefusalReasonSchema,
  account_id: z.number().int().positive().safe().optional(),
});
export type HuddleSkipRefusal = z.infer<typeof huddleSkipRefusalSchema>;
