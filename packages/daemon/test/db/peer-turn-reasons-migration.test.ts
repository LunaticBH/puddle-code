import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';
// The old single-counter list: 053 to 067 are today's fork migrations 1 to 15.
import { LEGACY_MIGRATIONS as MIGRATIONS } from '../helpers/db/fork.js';
import { PeerTurnStore } from '../../src/db/stores/peer-turns.js';

/**
 * Migration 066 (peer agents X38): a settled peer ask may carry a reason. The
 * column is nullable text with no CHECK, so rows settled under 064 and 065
 * keep a null reason, and the store reads an unknown value as `other`.
 */
const homes: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.open) db.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function upTo(target: Database.Database, version: number, from = 0) {
  for (const migration of MIGRATIONS.filter((m) => m.version > from && m.version <= version)) {
    target.exec(migration.sql);
    target.pragma(`user_version = ${migration.version}`);
  }
}

function ask(target: Database.Database, askId: string, status: string, error: string | null) {
  target
    .prepare(
      `INSERT INTO peer_turns (ask_id, profile_id, caller_session_id, root_session_id, request_id,
      intent_digest, target_session_id, created_at, deadline_at, status, error_code, settled_at)
      VALUES (?, 'profile', 'caller', 'caller', ?, 'digest', 'child', '2026-12-22T10:00:00.000Z',
      '2026-12-22T10:30:00.000Z', ?, ?, '2026-12-22T10:01:00.000Z')`,
    )
    .run(askId, `request-${askId}`, status, error);
}

it('leaves the reason of rows from 064 and 065 null and stores new reasons', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-peer-reasons-')));
  homes.push(home);
  const file = join(home, 'old.sqlite');
  const target = new Database(file);
  upTo(target, 64);
  ask(target, 'old-failed', 'failed', 'turn_failed');
  upTo(target, 65, 64);
  ask(target, 'old-interrupted', 'interrupted', 'interrupted');
  ask(target, 'old-completed', 'completed', null);
  target.close();

  const db = openDatabase(file);
  dbs.push(db);
  expect(MIGRATIONS.find((m) => m.version === 66)?.name).toBe('peer-turn-reasons');
  expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
  const column = (
    db.pragma('table_info(peer_turns)') as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
    }>
  ).find((entry) => entry.name === 'reason');
  expect(column).toEqual(expect.objectContaining({ type: 'TEXT', notnull: 0, dflt_value: null }));
  const store = new PeerTurnStore(db);
  for (const id of ['old-failed', 'old-interrupted', 'old-completed'])
    expect(store.get(id)).toMatchObject({ reason: null });
  expect(store.get('old-failed')).toMatchObject({ status: 'failed', error_code: 'turn_failed' });

  // No CHECK: a value a later daemon wrote is kept, and read as `other`.
  db.prepare("UPDATE peer_turns SET reason = 'later_code' WHERE ask_id = 'old-failed'").run();
  expect(store.get('old-failed')).toMatchObject({ reason: 'other' });
  expect(store.list('caller', false, -1).find((row) => row.ask_id === 'old-failed')).toMatchObject({
    reason: 'other',
  });
});
