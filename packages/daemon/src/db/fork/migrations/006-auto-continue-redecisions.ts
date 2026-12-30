/**
 * Fork migration F06 (was migration 058).
 *
 * A second decision at a reset (SPEC §5, "Auto-continue"; continuity fix F17,
 * K13). When automatic continue refuses a limit only because no account has
 * capacity, it keeps one row here for that exact limit: the placement, the
 * native conversation and model it was decided for, the newest session event
 * at that time and the earliest known reset. At that time the limit is decided
 * once more. The row is consumed before anything acts, so a restart never
 * decides it a third time, and cancelled when the owner uses the session.
 * `pending` rows are bounded by the store. Settled rows are pruned after two days.
 *
 * `ran` on a claim records whether its switch got past its own refusals (the
 * source stopped or the switch began), so only switches that ran count toward
 * the 30 minute guard. Null on rows written before this migration, which count
 * as before.
 */
export const forkMigration006 = {
  version: 6,
  name: 'auto-continue-redecisions',
  sql: `
CREATE TABLE auto_continue_redecisions (
  runtime_id TEXT NOT NULL,
  limit_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,
  segment_id TEXT NOT NULL,
  conversation_id INTEGER,
  agent_session_ref TEXT,
  agent_model TEXT,
  limit_model TEXT,
  event_mark INTEGER NOT NULL,
  reset_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  stored_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'consumed', 'cancelled', 'refused')),
  action TEXT CHECK (action IN ('source', 'switch')),
  reason TEXT,
  settled_at TEXT,
  PRIMARY KEY (runtime_id, limit_id)
);
CREATE INDEX idx_auto_continue_redecisions_due
  ON auto_continue_redecisions(due_at) WHERE state = 'pending';
CREATE INDEX idx_auto_continue_redecisions_session
  ON auto_continue_redecisions(session_id) WHERE state = 'pending';
ALTER TABLE auto_continue_attempts ADD COLUMN ran INTEGER;
`,
};
