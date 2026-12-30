export const migration053 = {
  version: 53,
  name: 'agent-command-flags',
  sql: `
ALTER TABLE accounts ADD COLUMN command_flags TEXT NOT NULL DEFAULT '';
CREATE TABLE agent_command_defaults (
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  agent_type TEXT NOT NULL,
  flags TEXT NOT NULL,
  PRIMARY KEY (profile_id, agent_type)
);
`,
};
