/**
 * Fork migration F08 (was migration 060).
 *
 * Whether a huddle spawn's stop request is the cleanup of a finished run
 * (artifacts and schedules A8, `stop-completed`). Such a stop does not
 * withdraw a stored second decision (K13): once the chat has exited, the
 * second decision may still relaunch it at the reset. Any other stop request,
 * the owner's or a failed run's, keeps hiding the limit as before.
 */
export const forkMigration008 = {
  version: 8,
  name: 'huddle-completed-stop',
  sql: `
ALTER TABLE huddle_runtime_spawns ADD COLUMN completed_stop INTEGER NOT NULL DEFAULT 0
  CHECK (completed_stop IN (0, 1));
`,
};
