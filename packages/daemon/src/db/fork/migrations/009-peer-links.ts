/**
 * Fork migration F09 (was migration 061).
 *
 * Provenance of chats another chat started or continued (SPEC §3,
 * "peer_links"; peer agents X8). One row per child, continuation or adopted
 * chat, written in the session insert transaction, so a child never exists
 * without it. A chat with no row is its own root at depth 0.
 *
 * The root and depth of a row never change: a trigger refuses any update of
 * the placement, profile, root, depth, kind or time. The only foreign key is
 * the row's own session, cascading only when that session row is deleted
 * (account or profile removal of archived chats, as fork migrations F01, F02 and
 * F06 (were 053, 054 and 058) do). No run, spawn or runtime table points here or is pointed at, so
 * nothing a run does deletes a row. `caller_session_id` and
 * `root_session_id` are plain ids, kept after those chats go.
 */
export const forkMigration009 = {
  version: 9,
  name: 'peer-links',
  sql: `
CREATE TABLE peer_links (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  caller_session_id TEXT,
  root_session_id TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('child', 'move', 'adopted')),
  pattern TEXT NOT NULL CHECK (pattern IN ('consult', 'delegate', 'review', 'move', 'adopted')),
  access TEXT NOT NULL CHECK (access IN ('read', 'write')),
  lifetime TEXT NOT NULL CHECK (lifetime IN ('caller', 'independent', 'one_shot')),
  request_id TEXT,
  intent_digest TEXT,
  created_at TEXT NOT NULL,
  stop_requested_at TEXT,
  stop_attempted INTEGER NOT NULL DEFAULT 0 CHECK (stop_attempted IN (0, 1)),
  owner_took_over_at TEXT,
  report TEXT,
  report_at TEXT,
  CHECK ((caller_session_id IS NULL) = (depth = 0)),
  CHECK (kind = 'move' OR caller_session_id IS NOT NULL),
  CHECK (caller_session_id IS NULL OR caller_session_id != session_id),
  CHECK (root_session_id != session_id),
  UNIQUE (caller_session_id, request_id)
);
CREATE INDEX peer_links_caller ON peer_links(caller_session_id);
CREATE INDEX peer_links_root ON peer_links(root_session_id, created_at);
CREATE INDEX peer_links_profile ON peer_links(profile_id);
CREATE TRIGGER peer_links_position_immutable
BEFORE UPDATE OF session_id, profile_id, root_session_id, depth, kind, created_at ON peer_links
BEGIN
  SELECT RAISE(ABORT, 'peer_links position is immutable');
END;
`,
};
