/**
 * Fork migration F15 (was migration 067).
 *
 * Peer moves (SPEC §3, "peer_moves"; peer agents X16, roadmap 3.16): one row
 * per move a chat scheduled for itself, run once after its turn ends.
 *
 * - `session_id` is the moved chat. At most one move of a chat is `pending`
 *   at a time (the partial unique index).
 * - `caller_session_id` and `request_id` are the chat that asked and its
 *   request id, unique per caller, so a repeated id finds the first move.
 * - `root_session_id` is the moved chat's root when the move was scheduled.
 *   A continue keeps its placement and writes no `peer_links` row, so its
 *   row here is what counts it against the root's daily starts and moves.
 * - `kind` is `continue` (the same chat, through migration) or `hand_over`
 *   (a new chat through managed creation). `new_session_id` is that chat.
 * - `briefing_ask_id` is the hand-over chat's first exact ask.
 * - `error_code` is a refusal code or the reason a continue was dropped.
 *
 * Every row is kept: a failed move is recorded and never retried.
 */
export const forkMigration015 = {
  version: 15,
  name: 'peer-moves',
  sql: `
CREATE TABLE peer_moves (
  id                 TEXT PRIMARY KEY,
  profile_id         TEXT NOT NULL,
  session_id         TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  caller_session_id  TEXT NOT NULL,
  request_id         TEXT NOT NULL,
  intent_digest      TEXT NOT NULL,
  root_session_id    TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('continue', 'hand_over')),
  target_account_id  INTEGER NOT NULL,
  model              TEXT,
  effort             TEXT,
  note               TEXT NOT NULL,
  take_children      INTEGER NOT NULL DEFAULT 0 CHECK (take_children IN (0, 1)),
  stop_source        INTEGER NOT NULL DEFAULT 0 CHECK (stop_source IN (0, 1)),
  status             TEXT NOT NULL CHECK (status IN ('pending', 'running', 'stopping_source',
                       'done', 'failed', 'dropped', 'cancelled')),
  new_session_id     TEXT,
  briefing_ask_id    TEXT,
  error_code         TEXT,
  created_at         TEXT NOT NULL,
  settled_at         TEXT
);
CREATE UNIQUE INDEX peer_moves_request ON peer_moves(caller_session_id, request_id);
CREATE UNIQUE INDEX peer_moves_one_pending ON peer_moves(session_id) WHERE status = 'pending';
CREATE INDEX peer_moves_root ON peer_moves(root_session_id, created_at);
CREATE INDEX peer_moves_new ON peer_moves(new_session_id) WHERE new_session_id IS NOT NULL;
`,
};
