/**
 * Fork migration F05 (was migration 057).
 *
 * The continue message a failed switch kept for the session's next Resume
 * (SPEC §5, "A switch that does not start"). Null when nothing is kept. Never
 * part of the session's wire shape: the daemon reads it only at a launch.
 */
export const forkMigration005 = {
  version: 5,
  name: 'continue-pending',
  sql: `
ALTER TABLE sessions ADD COLUMN continue_pending TEXT;
`,
};
