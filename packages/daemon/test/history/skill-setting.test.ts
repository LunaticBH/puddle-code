import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import type { Db } from '../../src/db/db.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { historySkillEnabled } from '../../src/history/skill-setting.js';

/**
 * The only daemon reader of the profile setting `historySkill` (memory and
 * history M12a). A value that cannot be read counts as off (contract T11).
 */
const open: Db[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function profiles() {
  const db = openDatabase(':memory:');
  open.push(db);
  return { db, store: new ProfileStore(db) };
}

it('reads true for a profile that never stored the key', () => {
  const { store } = profiles();
  const profile = store.create({ name: 'p', branch_prefix: '' });
  expect(historySkillEnabled(store, profile.id)).toBe(true);
});

it('reads a stored false as off and a stored true as on', () => {
  const { store } = profiles();
  const profile = store.create({ name: 'p', branch_prefix: '' });
  store.patchSettings(profile.id, { historySkill: false });
  expect(historySkillEnabled(store, profile.id)).toBe(false);
  store.patchSettings(profile.id, { historySkill: true });
  expect(historySkillEnabled(store, profile.id)).toBe(true);
});

it('reads off for an unknown profile, a stored value that does not parse and a throwing store', () => {
  const { db, store } = profiles();
  expect(historySkillEnabled(store, 'ffffffffff')).toBe(false);
  const profile = store.create({ name: 'p', branch_prefix: '' });
  db.prepare('UPDATE profiles SET settings = ? WHERE id = ?').run(
    JSON.stringify({ historySkill: 'yes' }),
    profile.id,
  );
  expect(historySkillEnabled(store, profile.id)).toBe(false);
  db.prepare('UPDATE profiles SET settings = ? WHERE id = ?').run('{not json', profile.id);
  expect(historySkillEnabled(store, profile.id)).toBe(false);
  const throwing = {
    getSettings(): never {
      throw new Error('database is closed');
    },
  };
  expect(historySkillEnabled(throwing, profile.id)).toBe(false);
  const empty = { getSettings: () => undefined as never };
  expect(historySkillEnabled(empty, profile.id)).toBe(false);
});
