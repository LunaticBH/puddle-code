/**
 * Fork migration F12 (was migration 064).
 *
 * Exact peer asks (SPEC §3, "peer_turns"; peer agents X13, roadmap 3.12). One
 * row per ask, written when the ask is accepted. Its runtime, turn, segment
 * and expected ref are filled inside the runtime turn admission transaction,
 * before the one send, so a turn number is never reused: the row joins the
 * turn union of `runtime-results/admission.ts`.
 *
 * Ids only: no prompt, reply or report is stored here. The reply stays in the
 * bounded private runtime results. `cancellation_attempted` is consumed before
 * the one cancel is sent and never cleared, so a cancel is never sent twice.
 * `child_busy` records that the child was seen working after the send, so a
 * later `waiting_input` reads as a wait on the owner, not the idle prompt the
 * ask found. `owner_waited` records that the child probably waited on its owner during
 * this ask, so a keystroke then settles `owner_answered`, not a takeover.
 *
 * Like `peer_links`, the session and runtime ids are plain ids with no foreign
 * key: an ask's turn identity must outlive the chats and runtimes it names.
 */
export const forkMigration012 = {
  version: 12,
  name: 'peer-turns',
  sql: `
CREATE TABLE peer_turns (
  ask_id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  caller_session_id TEXT NOT NULL,
  root_session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  intent_digest TEXT NOT NULL,
  target_session_id TEXT NOT NULL,
  runtime_id TEXT,
  turn INTEGER CHECK (turn IS NULL OR turn > 0),
  segment_id TEXT,
  expected_ref TEXT,
  created_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'awaiting_ready', 'running', 'waiting_owner', 'completed', 'failed', 'cancelled',
    'interrupted', 'owner_answered', 'owner_took_over', 'deadline', 'limited',
    'child_not_ready', 'not_sent', 'unknown')),
  child_busy INTEGER NOT NULL DEFAULT 0 CHECK (child_busy IN (0, 1)),
  owner_waited INTEGER NOT NULL DEFAULT 0 CHECK (owner_waited IN (0, 1)),
  cancellation_attempted INTEGER NOT NULL DEFAULT 0 CHECK (cancellation_attempted IN (0, 1)),
  cancel_request_id TEXT,
  cancel_outcome TEXT CHECK (cancel_outcome IS NULL OR cancel_outcome IN (
    'cancel_sent', 'already_settled', 'cancelled_unsent')),
  error_code TEXT,
  reply_bytes INTEGER CHECK (reply_bytes IS NULL OR reply_bytes >= 0),
  settled_at TEXT,
  CHECK ((runtime_id IS NULL) = (turn IS NULL)),
  CHECK (caller_session_id != target_session_id),
  UNIQUE (caller_session_id, request_id),
  UNIQUE (runtime_id, turn)
);
CREATE UNIQUE INDEX peer_turns_cancel_request ON peer_turns(caller_session_id, cancel_request_id)
  WHERE cancel_request_id IS NOT NULL;
CREATE INDEX peer_turns_caller ON peer_turns(caller_session_id, created_at);
CREATE INDEX peer_turns_root ON peer_turns(root_session_id, created_at);
CREATE INDEX peer_turns_open ON peer_turns(target_session_id)
  WHERE status IN ('awaiting_ready', 'running', 'waiting_owner');
`,
};
