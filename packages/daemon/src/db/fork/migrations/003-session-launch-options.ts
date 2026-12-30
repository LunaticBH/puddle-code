/**
 * Fork migration F03 (was migration 055).
 *
 * A session's model and effort (SPEC §5, "Model and effort"; roadmap chat-mode
 * C28). Null means the agent's own default. The daemon passes both as launch
 * arguments on every launch and resume, so they never change an account.
 */
export const forkMigration003 = {
  version: 3,
  name: 'session-launch-options',
  sql: `
ALTER TABLE sessions ADD COLUMN agent_model TEXT;
ALTER TABLE sessions ADD COLUMN agent_effort TEXT;
`,
};
