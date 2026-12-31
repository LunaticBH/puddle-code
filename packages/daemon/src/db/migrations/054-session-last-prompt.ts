/** Last observed submission; older placements have no recorded prompt time. */
export const migration054 = {
  version: 54,
  name: 'session-last-prompt',
  sql: 'ALTER TABLE sessions ADD COLUMN last_prompt_at TEXT;',
};
