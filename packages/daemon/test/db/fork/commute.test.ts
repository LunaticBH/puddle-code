import { copyFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, type Migration } from '../../../src/db/migrations/index.js';
import { FORK_MIGRATIONS } from '../../../src/db/fork/migrations/index.js';
import { LEGACY_BASE } from '../../../src/db/fork/counters.js';
import {
  apply,
  forkCounter,
  lostRows,
  normalisedSchema,
  scratch,
  seedEveryTable,
  snapshotOf,
  upstreamCounter,
  type Rows,
} from '../../helpers/db/fork.js';

/**
 * Plan 1.8: the two tracks commute. Base 001 to 052, then upstream's track
 * then the fork track on one file, and the fork track then upstream's track on
 * another, give the same normalised schema. Column order may differ, so no
 * code may depend on it. With `seeded`, one row is written in every table
 * at the base, once, and both orders start from copies of that file: every
 * seeded row survives both, and both end with the same rows (review finding
 * F10). `seeded` receives the seeded rows, then the rows after each order.
 */
function both(upstream: readonly Migration[], fork: readonly Migration[], seeded?: Rows[]) {
  const base = scratch();
  try {
    const db = new Database(base.file);
    try {
      apply(
        db,
        MIGRATIONS.filter((m) => m.version <= LEGACY_BASE),
        upstreamCounter,
      );
      if (seeded) {
        seedEveryTable(db);
        seeded.push(snapshotOf(db));
      }
    } finally {
      db.close();
    }
    const run = (order: 'upstream-first' | 'fork-first') => {
      const s = scratch();
      copyFileSync(base.file, s.file);
      const db = new Database(s.file);
      try {
        if (order === 'upstream-first') {
          apply(db, upstream, upstreamCounter);
          apply(db, fork, forkCounter);
        } else {
          apply(db, fork, forkCounter);
          apply(db, upstream, upstreamCounter);
        }
        if (seeded) seeded.push(snapshotOf(db));
        return normalisedSchema(db);
      } finally {
        db.close();
        s.remove();
      }
    };
    return { upstreamFirst: run('upstream-first'), forkFirst: run('fork-first') };
  } finally {
    base.remove();
  }
}

const upstreamAbove = MIGRATIONS.filter((m) => m.version > LEGACY_BASE);

/** Columns of `sessions` that upstream's track alone gives. */
function upstreamSessionColumns(): string[] {
  const s = scratch();
  const db = new Database(s.file);
  try {
    apply(db, MIGRATIONS, upstreamCounter);
    return (db.pragma('table_info(sessions)') as Array<{ name: string }>).map((c) => c.name);
  } finally {
    db.close();
    s.remove();
  }
}

/** Each table's rows as sorted text, with each row's columns in name order. */
function rowSet(rows: Rows): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(rows).map(([table, list]) => [
      table,
      list
        .map((row) =>
          JSON.stringify(
            Object.keys(row)
              .sort()
              .map((key) => {
                const value = row[key];
                return [key, Buffer.isBuffer(value) ? `blob:${value.toString('hex')}` : value];
              }),
          ),
        )
        .sort(),
    ]),
  );
}

describe('the two tracks', () => {
  it('have upstream migrations above the base to commute with', () => {
    expect(upstreamAbove.map((m) => m.version)).toEqual(
      MIGRATIONS.filter((m) => m.version > LEGACY_BASE).map((m) => m.version),
    );
    expect(upstreamAbove.length).toBeGreaterThan(0);
  });

  it('commute', () => {
    const { upstreamFirst, forkFirst } = both(upstreamAbove, FORK_MIGRATIONS);
    expect(forkFirst).toEqual(upstreamFirst);
  });

  it('keep every seeded row in both orders and end with the same rows', () => {
    const seen: Rows[] = [];
    const { upstreamFirst, forkFirst } = both(upstreamAbove, FORK_MIGRATIONS, seen);
    expect(forkFirst).toEqual(upstreamFirst);
    const [seed, afterUpstreamFirst, afterForkFirst] = seen;
    const kept = lostRows(seed!, afterUpstreamFirst!);
    expect(kept.lost).toEqual([]);
    expect(kept.compared).toBe(Object.values(seed!).reduce((n, rows) => n + rows.length, 0));
    expect(kept.compared).toBeGreaterThan(30);
    expect(lostRows(seed!, afterForkFirst!).lost).toEqual([]);
    expect(rowSet(afterForkFirst!)).toEqual(rowSet(afterUpstreamFirst!));
  });

  it('fail the data check when an upstream backfill reads what the fork track adds', () => {
    const backfill: Migration = {
      version: (MIGRATIONS.at(-1)?.version ?? LEGACY_BASE) + 1,
      name: 'synthetic-order-backfill',
      sql: "UPDATE repos SET path = path || (SELECT count(*) FROM pragma_table_info('sessions'));",
    };
    const seen: Rows[] = [];
    both([...upstreamAbove, backfill], FORK_MIGRATIONS, seen);
    expect(rowSet(seen[2]!)).not.toEqual(rowSet(seen[1]!));
  });

  it('fail the check when an upstream migration rebuilds sessions with its own columns', () => {
    const columns = upstreamSessionColumns().join(', ');
    const rebuild: Migration = {
      version: (MIGRATIONS.at(-1)?.version ?? LEGACY_BASE) + 1,
      name: 'synthetic-sessions-rebuild',
      // Legacy rename semantics skip the check of triggers naming the dropped table.
      sql: `
PRAGMA legacy_alter_table = ON;
CREATE TABLE sessions_rebuilt AS SELECT ${columns} FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_rebuilt RENAME TO sessions;
PRAGMA legacy_alter_table = OFF;
`,
    };
    const { upstreamFirst, forkFirst } = both([...upstreamAbove, rebuild], FORK_MIGRATIONS);
    expect(forkFirst).not.toEqual(upstreamFirst);
  });
});

/** Tables either track alters with ALTER TABLE, above the shared base. */
function alteredTables(): Set<string> {
  const altered = new Set<string>();
  for (const m of [...upstreamAbove, ...FORK_MIGRATIONS])
    for (const match of m.sql.matchAll(/ALTER\s+TABLE\s+"?(\w+)"?/gi)) altered.add(match[1]!);
  return altered;
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

describe('code that copies rows', () => {
  it('never inserts by position into a table either track alters', () => {
    const src = fileURLToPath(new URL('../../../src/', import.meta.url));
    const altered = alteredTables();
    expect(altered.size).toBeGreaterThan(0);
    const found: string[] = [];
    for (const file of sources(src)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(
        /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+"?(\w+)"?\s*(VALUES|SELECT)\b/gi,
      ))
        if (altered.has(match[1]!)) found.push(`${relative(src, file)}: ${match[0]}`);
      for (const match of text.matchAll(/SELECT\s+\*\s+FROM\s+"?(\w+)"?/gi))
        if (
          altered.has(match[1]!) &&
          /INSERT/i.test(text.slice(Math.max(0, match.index! - 200), match.index))
        )
          found.push(`${relative(src, file)}: ${match[0]}`);
    }
    expect(found).toEqual([]);
  });
});
