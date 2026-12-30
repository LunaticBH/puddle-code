/**
 * Fork migration F02 (was migration 054).
 *
 * Auto-continue claims (SPEC §5, "Auto-continue"), one row per usage limit the
 * coordinator decided on. The row is written before anything acts, so a daemon
 * restart never decides the same limit twice. No foreign key to
 * `runtime_limits`: that table keeps only a bounded tail of cleared rows, and a
 * claim must outlive its limit row for the per-session guards.
 */
export const forkMigration002 = {
  version: 2,
  name: 'auto-continue',
  sql: `
CREATE TABLE auto_continue_attempts (
  runtime_id TEXT NOT NULL,
  limit_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  target_account_id INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN (
    'disabled', 'expired', 'invalid_template', 'guard_interval', 'guard_daily',
    'blocked', 'no_target', 'switching', 'switched', 'failed'
  )),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (runtime_id, limit_id)
);
CREATE INDEX idx_auto_continue_session ON auto_continue_attempts(session_id, decided_at);
`,
};
