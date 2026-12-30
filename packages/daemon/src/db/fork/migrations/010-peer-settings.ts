/**
 * Fork migration F10 (was migration 062).
 *
 * The owner settings of peer agents (SPEC §3; peer agents X7). Each account
 * gains `peer_access`, what peers may do with it, and `peer_note`, the
 * owner's note on what it is good for, shown to peers. Each session gains
 * `peer_control`, the chat's own switch: null follows the profile's
 * `peerControl`. Existing Gemini CLI and Antigravity accounts start `off`,
 * because their terms on this use have not been read (roadmap D11, open
 * question 4). Every other account starts `full`. Nothing acts on these yet.
 */
export const forkMigration010 = {
  version: 10,
  name: 'peer-settings',
  sql: `
ALTER TABLE accounts ADD COLUMN peer_access TEXT NOT NULL DEFAULT 'full'
  CHECK (peer_access IN ('full', 'call_only', 'start_only', 'off'));
ALTER TABLE accounts ADD COLUMN peer_note TEXT
  CHECK (peer_note IS NULL OR length(peer_note) BETWEEN 1 AND 280);
UPDATE accounts SET peer_access = 'off' WHERE agent_type IN ('gemini-cli', 'antigravity');
ALTER TABLE sessions ADD COLUMN peer_control INTEGER CHECK (peer_control IN (0, 1));
`,
};
