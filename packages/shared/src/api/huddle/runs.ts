import { z } from 'zod';
import { sessionId } from '../common.js';

/**
 * The latest run read (application 28.103, artifacts and schedules A11).
 * `GET /api/huddle/:profile/sessions/:sid/runs` names the newest chat the
 * huddle placement's owners spawned, by the chat's creation time, skipping
 * archived chats. The host answers from its own spawn mappings, so the read
 * needs no owner, no history paging and no ledger copy. Local/SSH only.
 */
export const HUDDLE_RUNS_FEATURE = { major: 28, minor: 103 } as const;

export const huddleRunsSchema = z.strictObject({
  latest: z.strictObject({ session_id: sessionId }).nullable(),
});
export type HuddleRuns = z.infer<typeof huddleRunsSchema>;
