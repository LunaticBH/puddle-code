import { z } from 'zod';
import { artifactFolderTrustRefusalSchema } from '../artifacts.js';

/**
 * Folder trust before huddle spawns (application 28.89, artifacts and
 * schedules A5). Huddle Start and Apply refuse with 409
 * `huddle_folder_trust_required` when an account a graph spawns on has not
 * accepted the node's worktree and Puddle cannot carry an accepted answer to
 * it. A client may read the refusal's `details` with this schema.
 */
export const HUDDLE_FOLDER_TRUST_FEATURE = { major: 28, minor: 89 } as const;

/**
 * `details` of 409 `huddle_folder_trust_required`: `no_source` when no
 * account of the agent in the profile accepted the folder, `busy` when the
 * account may be in use, so nothing was written, and the account's id.
 * Unknown keys are dropped, so a later version may add a detail.
 */
export const huddleFolderTrustRefusalSchema = z.object({
  reason: artifactFolderTrustRefusalSchema,
  account_id: z.number().int().positive().safe(),
});
export type HuddleFolderTrustRefusal = z.infer<typeof huddleFolderTrustRefusalSchema>;
