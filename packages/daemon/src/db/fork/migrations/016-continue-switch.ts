/**
 * Fork migration F16 (account switching K26.4). The first fork entry with no
 * single-counter number: the legacy range ends at F15 (migration 067).
 *
 * A switch in flight: a bounded JSON record (`sessions/migration/switch-record.ts`)
 * written in the same transaction as the switch's stop request, or where a
 * switch without an owner commits, together with the continue message in
 * `continue_pending`. The launch that consumes or drops that message clears
 * it, and so does archiving. The boot pass settles what a restart left
 * (K26.6). Never part of the session's wire shape.
 */
export const forkMigration016 = {
  version: 16,
  name: 'continue-switch',
  sql: `
ALTER TABLE sessions ADD COLUMN continue_switch TEXT;
`,
};
