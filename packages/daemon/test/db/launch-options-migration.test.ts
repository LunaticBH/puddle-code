import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sessionFeedFixture } from '../helpers/huddle/session-feed.js';
import { writeHistoricalDatabase } from '../helpers/db/historical.js';
import { openDatabase } from '../../src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';
import { SessionStore } from '../../src/db/stores/sessions.js';

it('migrates schema 54 with no stored model or effort, then keeps and clears a choice', () => {
  const f = sessionFeedFixture(),
    file = join(f.home, 'old.sqlite');
  try {
    writeHistoricalDatabase(f.db, file, 54);
    const db = openDatabase(file);
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
      const sessions = new SessionStore(db);
      const before = sessions.get(f.session.id);
      expect(before).toEqual(f.sessions.get(f.session.id));
      expect(before).not.toHaveProperty('agent_model');
      expect(before).not.toHaveProperty('agent_effort');
      sessions.setLaunchOptions(f.session.id, { model: 'sonnet', effort: 'high' });
      expect(sessions.get(f.session.id)).toMatchObject({
        agent_model: 'sonnet',
        agent_effort: 'high',
      });
      sessions.setLaunchOptions(f.session.id, { model: null, effort: null });
      expect(sessions.get(f.session.id)).toEqual(before);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
