/**
 * Review finding F9: the classifier tells a legacy fork file from an official
 * one by the fifteen marker tables and columns of the old fork migrations
 * (`LEGACY_MARKERS` in db/fork/tracks.ts). If an official migration ever named
 * one, an official file could read as mixed or a fresh database could fail in
 * the fork track. This reads migration sources as text, so a test can point it
 * at a copy of the folder.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_MARKERS } from '../../../src/db/fork/tracks.js';

const word = (name: string) => new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'i');

/** The statement's target table when it creates or alters one. */
const TARGET =
  /\b(?:CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE)\s+["`[]?(\w+)/i;

/**
 * Every marker an official migration source in `dir` names: a marker table
 * named anywhere, or a marker column named in a statement that creates or
 * alters its table.
 */
export function forkMarkersNamedIn(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)
    .filter((file) => file.endsWith('.ts'))
    .sort()) {
    const text = readFileSync(join(dir, name), 'utf8');
    for (const marker of LEGACY_MARKERS) {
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
