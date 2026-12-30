/**
 * Fork migration F01 (was migration 053).
 *
 * Usage limits the runtime owners reported, one row per condition. At most one
 * row per owner is open (`cleared_at` null). A bounded tail of cleared rows stays
 * so a later coordinator can claim a condition by (runtime_id, limit_id).
 */
export const forkMigration001 = {
  version: 1,
  name: 'runtime-limits',
  sql: `
CREATE TABLE runtime_limits (
  runtime_id TEXT NOT NULL REFERENCES runtime_bindings(runtime_id) ON DELETE CASCADE,
  limit_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  segment_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('screen', 'status_row', 'hook')),
  observed_at TEXT NOT NULL,
  cleared_at TEXT,
  PRIMARY KEY (runtime_id, limit_id)
);
CREATE INDEX idx_runtime_limits_open ON runtime_limits(runtime_id) WHERE cleared_at IS NULL;
CREATE INDEX idx_runtime_limits_session ON runtime_limits(session_id);
`,
};
