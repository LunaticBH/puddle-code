/**
 * What a project is for (SPEC §11, "Chat projects"; roadmap chat-mode C30).
 * Every existing project is a code project. `chat` marks a plain folder Puddle
 * created for chatting, whose sessions share that folder with no launch text.
 */
export const migration056 = {
  version: 56,
  name: 'project-kind',
  sql: `
ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'code';
`,
};
