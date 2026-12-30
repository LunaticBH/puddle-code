import Database from 'better-sqlite3';
import { requireOwnedDatabase } from '../paths.js';
import { schemaOfState, type DatabaseSchema } from './compare.js';
import { classifyDatabase } from './tracks.js';

/**
 * Both counters of a database file, read on a read-only connection that never
 * migrates, bridges or copies (docs/roadmap/upstream-merge.md 1.5 and 1.6). A
 * file this build would refuse throws the same `DatabaseRefused` message.
 */
export function readDatabaseFileSchema(file: string): DatabaseSchema {
  requireOwnedDatabase(file);
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
  try {
    db.exec('BEGIN');
    return schemaOfState(classifyDatabase(db));
  } finally {
    db.close();
  }
}
