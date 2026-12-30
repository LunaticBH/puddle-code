/**
 * Fork migration F07 (was migration 059).
 *
 * Whether nobody has taken over a chat a huddle spawned (SPEC §3 and §4,
 * "Unattended launch environment"; artifacts and schedules A7). While it is
 * set, every launch of the chat puts the agent's unattended variables into
 * the launch command's env, so a scheduled run, an auto-continue relaunch and
 * a boot auto-resume never open a browser page. The owner's first own input to
 * the chat, or his explicit Resume, clears it for good. Never on the wire.
 */
export const forkMigration007 = {
  version: 7,
  name: 'session-unattended',
  sql: `
ALTER TABLE sessions ADD COLUMN unattended INTEGER NOT NULL DEFAULT 0;
`,
};
