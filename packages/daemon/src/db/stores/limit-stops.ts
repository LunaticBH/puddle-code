/**
 * Which stop requests hide a usage limit (SPEC §5, "Limit detection").
 *
 * A stop request means the chat was ended on purpose, so its limit no longer
 * shows and its stored second decision (K13) no longer holds. One stop is
 * different: the cleanup of a finished huddle run under `stop-completed`
 * (artifacts and schedules A8, migration 060). Nobody chose to end that chat,
 * the run did, so a second decision stored for its limit still relaunches it
 * at the reset, and the limit keeps showing what that decision promised.
 *
 * `runtime` is the SQL expression of the owner's runtime id.
 */
export const stopHidesLimit = (runtime: string) => `(
  EXISTS (SELECT 1 FROM runtime_stop_requests q WHERE q.runtime_id = ${runtime})
  AND NOT EXISTS (SELECT 1 FROM huddle_runtime_spawns h
    WHERE h.runtime_id = ${runtime} AND h.completed_stop = 1))`;

/**
 * Whether a finished run's cleanup has been asked to stop this runtime (A8).
 * The chat's own stop then also ends its extra shells, which is not the
 * owner's use of the session.
 */
export const completedStop = (runtime: string) =>
  `EXISTS (SELECT 1 FROM huddle_runtime_spawns h
    WHERE h.runtime_id = ${runtime} AND h.completed_stop = 1)`;

/** Any huddle cleanup stop asked for this runtime, before its stop request exists. */
export const spawnStopRequested = (runtime: string) =>
  `EXISTS (SELECT 1 FROM huddle_runtime_spawns h
    WHERE h.runtime_id = ${runtime} AND h.stop_requested = 1)`;

/**
 * Whether a binding's limit still counts: the owner is prepared, running or
 * exited, or a reboot took it (account switching K26.2, K26.9, K26.10). The
 * reconciler's reboot mark (`reboot_resume_boot_id`) is the only proof that
 * the agent's own processes ended, so an owner lost any other way does not
 * count. A boot resume consumes the mark, and its launch selects a new owner.
 * `binding` is the SQL alias of the `runtime_bindings` row.
 */
export const limitOwnerCounts = (binding: string) => `(
  ${binding}.state IN ('prepared', 'running', 'exited')
  OR (${binding}.state = 'interrupted' AND ${binding}.reboot_resume_boot_id IS NOT NULL))`;

/**
 * Whether the session's stopped state comes from a reboot the owner did not
 * survive: an `interrupted` session counts only with the mark (K26.2).
 */
export const interruptedByReboot = (session: string, binding: string) =>
  `(${session}.status != 'interrupted' OR ${binding}.reboot_resume_boot_id IS NOT NULL)`;
