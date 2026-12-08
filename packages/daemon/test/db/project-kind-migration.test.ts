import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sessionFeedFixture } from '../helpers/huddle/session-feed.js';
import { writeHistoricalDatabase } from '../helpers/db/historical.js';
import { openDatabase } from '../../src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';

it('migrates schema 55 with every project as a code project, then stores a chat project', () => {
  const f = sessionFeedFixture(),
    file = join(f.home, 'old.sqlite');
  try {
    writeHistoricalDatabase(f.db, file, 55);
    const db = openDatabase(file);
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
      const projects = new ProjectStore(db);
      expect(projects.get(f.project.id)).toEqual({ ...f.project, kind: 'code' });
      const repo = new RepoStore(db).create({
        path: join(f.home, 'chat'),
        default_base_branch: '',
        onboarding_notes: null,
        fetch_enabled: false,
      });
      const chat = projects.create(
        { profile_id: f.project.profile_id, repo_id: repo.id, name: 'chat' },
        'chat',
      );
      expect(projects.get(chat.id).kind).toBe('chat');
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
