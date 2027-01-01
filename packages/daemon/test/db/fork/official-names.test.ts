import { appendFileSync, cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/db/migrations/index.js';
import { LEGACY_MARKERS } from '../../../src/db/fork/tracks.js';
import { forkMarkersNamedIn } from '../../helpers/db/official-names.js';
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
    } finally {
      db.close();
      s.remove();
    }
  });

  it.each([
    ['a marker table', 'CREATE INDEX idx_peer ON peer_links(session_id);'],
    ['a marker column', 'ALTER TABLE projects ADD COLUMN kind TEXT;'],
    [
      'a marker column in a new table',
      'CREATE TABLE huddle_runtime_spawns (completed_stop INTEGER);',
    ],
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
