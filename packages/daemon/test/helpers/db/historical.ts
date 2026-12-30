import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { Db } from '../../../src/db/db.js';
import { LEGACY_MIGRATIONS } from './fork.js';

/**
 * Seed an actual historical schema using its columns, not a downgraded user_version on today's tables.
 * Versions above 52 are the old single counter: a legacy fork file whose 53 to 67 are today's fork
 * migrations 1 to 15, which the next open copies and bridges (SPEC §3, "Two migration tracks").
 */
export function writeHistoricalDatabase(source: Db, file: string, version: number): void {
  if (existsSync(file)) throw new Error('Historical fixture destination already exists');
  const target = new Database(file);
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  try {
    target.pragma('foreign_keys = OFF');
    for (const migration of LEGACY_MIGRATIONS.filter((m) => m.version <= version)) {
      target.exec(migration.sql);
      target.pragma(`user_version = ${migration.version}`);
    }
    const tables = target
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    target.pragma('foreign_keys = OFF');
    target.transaction(() => {
      for (const { name } of tables) {
        const columns = (
          target.pragma(`table_info(${quote(name)})`) as Array<{ name: string }>
        ).map((column) => column.name);
        const names = columns.map(quote).join(', ');
        const rows = source.prepare(`SELECT ${names} FROM ${quote(name)}`).all() as Array<
          Record<string, unknown>
        >;
        const insert = target.prepare(
          `INSERT OR REPLACE INTO ${quote(name)} (${names}) VALUES (${columns.map(() => '?').join(', ')})`,
        );
        for (const row of rows) insert.run(...columns.map((column) => row[column]));
      }
      if ((target.pragma('foreign_key_check') as unknown[]).length)
        throw new Error('Historical fixture has invalid references');
    })();
  } finally {
    target.close();
  }
}
