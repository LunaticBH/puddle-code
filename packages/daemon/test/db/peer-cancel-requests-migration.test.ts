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
 * Migration 065 (peer agents X13 review): each cancel request of a peer ask
 * gets its own `peer_cancel_requests` row. The one cancel request 064 kept on
 * a `peer_turns` row is carried over with its outcome, and the two columns
 * are dropped, so a recorded cancel still observes what it did.
 */
const homes: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.open) db.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function ask(target: Database.Database, askId: string, cancel: [string, string] | null) {
  target
    .prepare(
      `INSERT INTO peer_turns (ask_id, profile_id, caller_session_id, root_session_id, request_id,
      intent_digest, target_session_id, created_at, deadline_at, status, cancel_request_id,
      cancel_outcome)
      VALUES (?, 'profile', 'caller', 'caller', ?, 'digest', 'child', '2026-12-22T10:00:00.000Z',
      '2026-12-22T10:30:00.000Z', 'cancelled', ?, ?)`,
    )
    .run(askId, `request-${askId}`, cancel?.[0] ?? null, cancel?.[1] ?? null);
}

it('carries the cancel request of each 064 row over and drops its columns', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-peer-cancels-')));
  homes.push(home);
  const file = join(home, 'old.sqlite');
  const target = new Database(file);
  for (const migration of MIGRATIONS.filter((m) => m.version <= 64)) {
    target.exec(migration.sql);
    target.pragma(`user_version = ${migration.version}`);
  }
  ask(target, 'one', ['stop-one', 'cancel_sent']);
  ask(target, 'two', ['stop-two', 'cancelled_unsent']);
  ask(target, 'three', null);
  target.close();

  const db = openDatabase(file);
  dbs.push(db);
  expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
  const store = new PeerTurnStore(db);
  expect(store.byCancelRequest('caller', 'stop-one')).toEqual({
    ask_id: 'one',
    outcome: 'cancel_sent',
  });
  expect(store.byCancelRequest('caller', 'stop-two')).toEqual({
    ask_id: 'two',
    outcome: 'cancelled_unsent',
  });
  expect(db.prepare('SELECT COUNT(*) AS n FROM peer_cancel_requests').get()).toEqual({ n: 2 });
  const columns = (db.pragma('table_info(peer_turns)') as Array<{ name: string }>).map(
    (column) => column.name,
  );
  expect(columns).not.toContain('cancel_request_id');
  expect(columns).not.toContain('cancel_outcome');
  // A second cancel id of the same ask now has a row of its own.
  expect(store.recordCancel('caller', 'one', 'stop-one-again', 'already_settled')).toBe(true);
  expect(store.recordCancel('caller', 'one', 'stop-one', 'already_settled')).toBe(false);
  expect(store.get('three')).toMatchObject({ status: 'cancelled' });
});
