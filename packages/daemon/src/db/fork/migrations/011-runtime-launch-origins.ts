/**
 * Fork migration F11 (was migration 063).
 *
 * Where a runtime's launch or resume was requested (SPEC §3; peer agents X10,
 * roadmap 3.3 rule 9 and 3.21). One row per runtime whose latest launch or
 * resume came through a remote lease, beside its binding and never in its
 * launch record. A runtime without a row was launched from this computer or
 * over SSH. A peer grant gives such a runtime no `caller` scope.
 */
export const forkMigration011 = {
  version: 11,
  name: 'runtime-launch-origins',
  sql: `
CREATE TABLE runtime_launch_origins (
  runtime_id TEXT PRIMARY KEY REFERENCES runtime_bindings(runtime_id) ON DELETE CASCADE,
  origin TEXT NOT NULL CHECK (origin = 'remote'),
  recorded_at TEXT NOT NULL
);
`,
};
