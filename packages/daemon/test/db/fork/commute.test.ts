import { readdirSync, readFileSync, statSync } from 'node:fs';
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
  normalisedSchema,
  scratch,
  upstreamCounter,
} from '../../helpers/db/fork.js';

/**
 * Plan 1.8: the two tracks commute. Base 001 to 052, then upstream's track
 * then the fork track on one file, and the fork track then upstream's track on
 * another, give the same normalised schema. Column order may differ, so no
 * code may depend on it.
 */
function both(upstream: readonly Migration[], fork: readonly Migration[]) {
  const base = MIGRATIONS.filter((m) => m.version <= LEGACY_BASE);
  const run = (order: 'upstream-first' | 'fork-first') => {
    const s = scratch();
    const db = new Database(s.file);
    try {
      apply(db, base, upstreamCounter);
      if (order === 'upstream-first') {
        apply(db, upstream, upstreamCounter);
        apply(db, fork, forkCounter);
      } else {
        apply(db, fork, forkCounter);
        apply(db, upstream, upstreamCounter);
      }
      return normalisedSchema(db);
    } finally {
      db.close();
      s.remove();
    }
  };
  return { upstreamFirst: run('upstream-first'), forkFirst: run('fork-first') };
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

describe('the two tracks', () => {
  it('commute', () => {
    const { upstreamFirst, forkFirst } = both(upstreamAbove, FORK_MIGRATIONS);
    expect(forkFirst).toEqual(upstreamFirst);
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
