/**
 * Fork migration F14 (was migration 066).
 *
 * The reason of a settled peer ask (SPEC §3, "peer_turns"; peer agents X38,
 * D31): a code from `PEER_ASK_REASONS` saying what Puddle saw when an ask
 * ended `failed`, or `interrupted` by something other than the owner's input.
 * Null for every other status and for every row settled before this
 * migration.
 *
 * Nullable text with no CHECK, so a later daemon may add a code without a
 * migration. The store validates what it writes and reads an unknown value
 * as `other`. A code only, never text of the child or its provider.
 */
export const forkMigration014 = {
  version: 14,
  name: 'peer-turn-reasons',
  sql: `
ALTER TABLE peer_turns ADD COLUMN reason TEXT;
`,
};
