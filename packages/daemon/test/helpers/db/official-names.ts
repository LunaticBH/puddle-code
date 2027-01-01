/**
 * Review finding F9: the classifier tells a legacy fork file from an official
 * one by the fifteen marker tables and columns of the old fork migrations
 * (`LEGACY_MARKERS` in db/fork/tracks.ts). If an official migration ever named
 * one, an official file could read as mixed or a fresh database could fail in
 * the fork track. This reads migration sources as text, so a test can point it
 * at a copy of the folder.
 *
 * Second check, P4: an official migration that made any other table or column
 * the fork track adds (such as fork entry 16's `sessions.continue_switch`)
 * would make that fork entry fail on every open. So the guard also covers
 * every table and column the fork track's own schema adds, read from a
 * scratch database, which needs no list kept by hand as fork entries grow.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { FORK_MIGRATIONS } from '../../../src/db/fork/migrations/index.js';
import { LEGACY_MARKERS } from '../../../src/db/fork/tracks.js';
import { MIGRATIONS, type Migration } from '../../../src/db/migrations/index.js';
import { apply, forkCounter, scratch, upstreamCounter } from './fork.js';

const word = (name: string) => new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'i');

/** The statement's target table when it creates or alters one. */
const TARGET =
  /\b(?:CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE)\s+["`[]?(\w+)/i;

/** A table, or one column of a table that exists without the fork track. */
export interface ForkName {
  table: string;
  column?: string;
}

function schema(upstream: Migration[], fork?: Migration[]): Map<string, Set<string>> {
  const s = scratch('puddle-fork-names-');
  const db = new Database(s.file);
  try {
    apply(db, upstream, upstreamCounter);
    if (fork) apply(db, fork, forkCounter);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all() as string[];
    return new Map(
      tables.map((table) => [
        table,
        new Set(db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table) as string[]),
      ]),
    );
  } finally {
    db.close();
    s.remove();
  }
}

let cached: ForkName[] | null = null;

/**
 * Every table the fork track creates, and every column it adds to a table
 * that upstream's migrations alone make. Columns of the fork's own tables go
 * with their table.
 */
export function forkSchemaNames(): ForkName[] {
  if (cached) return cached;
  const upstream = schema(MIGRATIONS);
  const merged = schema(MIGRATIONS, FORK_MIGRATIONS);
  const names: ForkName[] = [];
  for (const [table, columns] of merged) {
    const before = upstream.get(table);
    if (!before) {
      names.push({ table });
      continue;
    }
    for (const column of columns) if (!before.has(column)) names.push({ table, column });
  }
  cached = names;
  return names;
}

/**
 * Every fork name an official migration source in `dir` names: the legacy
 * markers and every table and column the fork track adds (`forkSchemaNames`).
 * A table is found when named anywhere, a column when named in a statement
 * that creates or alters its table.
 */
export function forkMarkersNamedIn(dir: string): string[] {
  const guarded = new Map<string, ForkName>();
  for (const name of [...LEGACY_MARKERS, ...forkSchemaNames()])
    guarded.set(`${name.table}.${name.column ?? ''}`, { table: name.table, column: name.column });
  const found: string[] = [];
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith('.ts'))
    .sort()) {
    const text = readFileSync(join(dir, name), 'utf8');
    for (const marker of guarded.values()) {
      if (marker.column === undefined) {
        if (word(marker.table).test(text)) found.push(`${name}: ${marker.table}`);
        continue;
      }
      for (const statement of text.split(';')) {
        const target = TARGET.exec(statement);
        if (
          target?.[1]?.toLowerCase() === marker.table &&
          word(marker.column).test(statement.slice(target.index + target[0].length))
        )
          found.push(`${name}: ${marker.table}.${marker.column}`);
      }
    }
  }
  return found;
}
