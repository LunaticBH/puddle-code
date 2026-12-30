/**
 * Fork migration F13 (was migration 065).
 *
 * Every cancel request of a peer ask (SPEC §3, "peer_cancel_requests"; peer
 * agents X13 review). Fork migration F12 (was 064) kept one cancel request id per ask on its
 * `peer_turns` row, so a second cancel id of the same ask was answered but not
 * recorded, and observing it after a lost reply said `unknown_request` for a
 * request the daemon had handled. Each cancel request now has its own row,
 * keyed like every request id by the calling chat, with the outcome it was
 * answered. The rows of F12 are carried over and its two columns dropped.
 *
 * Ids only, with no foreign key, as `peer_turns`.
 */
export const forkMigration013 = {
  version: 13,
  name: 'peer-cancel-requests',
  sql: `
CREATE TABLE peer_cancel_requests (
  caller_session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  ask_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('cancel_sent', 'already_settled', 'cancelled_unsent')),
  PRIMARY KEY (caller_session_id, request_id)
);
CREATE INDEX peer_cancel_requests_ask ON peer_cancel_requests(ask_id);
INSERT INTO peer_cancel_requests (caller_session_id, request_id, ask_id, outcome)
  SELECT caller_session_id, cancel_request_id, ask_id, cancel_outcome FROM peer_turns
  WHERE cancel_request_id IS NOT NULL AND cancel_outcome IS NOT NULL;
DROP INDEX peer_turns_cancel_request;
ALTER TABLE peer_turns DROP COLUMN cancel_request_id;
ALTER TABLE peer_turns DROP COLUMN cancel_outcome;
`,
};
