/**
 * The continue message a failed switch kept for the session's next Resume
 * (SPEC §5, "A switch that does not start"). Null when nothing is kept. Never
 * part of the session's wire shape: the daemon reads it only at a launch.
 */
export const migration057 = {
  version: 57,
  name: 'continue-pending',
  sql: `
ALTER TABLE sessions ADD COLUMN continue_pending TEXT;
`,
};
