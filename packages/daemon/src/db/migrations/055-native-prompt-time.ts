/** Transcript observations are a fallback for placements without a recorded prompt. */
export const migration055 = {
  version: 55,
  name: 'native-prompt-time',
  sql: 'ALTER TABLE agent_conversations ADD COLUMN native_last_prompt_at TEXT;',
};
