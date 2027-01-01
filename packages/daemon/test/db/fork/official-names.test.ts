import { appendFileSync, cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/db/migrations/index.js';
import { LEGACY_MARKERS } from '../../../src/db/fork/tracks.js';
import { forkMarkersNamedIn, forkSchemaNames } from '../../helpers/db/official-names.js';
import { apply, scratch, upstreamCounter } from '../../helpers/db/fork.js';

/**
 * Review finding F9: no official migration names a fork marker, by text or by
 * the schema it makes. Rerun at every merge, since the classifier relies on it.
 */
const OFFICIAL = fileURLToPath(new URL('../../../src/db/migrations/', import.meta.url));

describe('official migrations and the fork markers', () => {
  it('name none of the fifteen marker tables and columns', () => {
    expect(readdirSync(OFFICIAL).filter((name) => /^\d{3}-/.test(name)).length).toBe(
      MIGRATIONS.length,
    );
    expect(forkMarkersNamedIn(OFFICIAL)).toEqual([]);
  });

  it('make none of them', () => {
    const s = scratch();
    const db = new Database(s.file);
    try {
      apply(db, MIGRATIONS, upstreamCounter);
      const made = LEGACY_MARKERS.filter((marker) =>
        marker.column === undefined
          ? db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(marker.table)
          : db
              .prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?')
              .get(marker.table, marker.column),
      );
      expect(made).toEqual([]);
      // Nor any other table or column the fork track adds (second check, P4).
      const tables = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[],
      );
      const other = forkSchemaNames().filter((name) =>
        name.column === undefined
          ? tables.has(name.table)
          : db
              .prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?')
              .get(name.table, name.column),
      );
      expect(other).toEqual([]);
    } finally {
      db.close();
      s.remove();
    }
  });

  it('cover every table and column the fork track adds, fork entry 16 included', () => {
    const names = forkSchemaNames().map((n) => (n.column ? `${n.table}.${n.column}` : n.table));
    expect(names).toContain('sessions.continue_switch');
    expect(names).toContain('accounts.peer_note');
    // Each legacy marker is covered: its column, or its fork table as a whole.
    for (const marker of LEGACY_MARKERS)
      expect(
        names.includes(marker.table) || names.includes(`${marker.table}.${marker.column}`),
      ).toBe(true);
  });

  it.each([
    ['a marker table', 'CREATE INDEX idx_peer ON peer_links(session_id);'],
    ['a marker column', 'ALTER TABLE projects ADD COLUMN kind TEXT;'],
    [
      'a marker column in a new table',
      'CREATE TABLE huddle_runtime_spawns (completed_stop INTEGER);',
    ],
    // Second check, P4: a column a fork entry after the legacy range adds.
    ['a later fork column', 'ALTER TABLE sessions ADD COLUMN continue_switch TEXT;'],
    // A column a legacy entry adds beside its one marker.
    ['a legacy column beyond its marker', 'ALTER TABLE accounts ADD COLUMN peer_note TEXT;'],
  ])('finds %s added to a copy of the folder', (_label, sql) => {
    const copy = mkdtempSync(join(tmpdir(), 'puddle-official-names-'));
    try {
      cpSync(OFFICIAL, copy, { recursive: true });
      const last = readdirSync(copy)
        .filter((name) => /^\d{3}-/.test(name))
        .sort()
        .at(-1)!;
      appendFileSync(join(copy, last), `\n// ${sql}\n`);
      expect(forkMarkersNamedIn(copy).length).toBeGreaterThan(0);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
