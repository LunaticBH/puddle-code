import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/db.js';
import { FORK_APPLICATION_BASE } from '../../../src/db/fork/counters.js';
import {
  FORK_CEILING,
  UPSTREAM_CEILING,
  build,
  counters,
  describeStart,
  everyStart,
  freshSchema,
  lostRows,
  normalisedSchema,
  scratch,
  seedEveryTable,
  snapshot,
  type Start,
} from '../../helpers/db/fork.js';

/**
 * Plan 1.4: every starting point the tree can build ends at this build's pair
 * (upstream ceiling, fork ceiling), equal to a fresh database, with one row in
 * every table that existed at the start and every old column of that row kept.
 */
const fresh = freshSchema();
const reports: string[] = [];
afterAll(() => {
  // One line per start, so a run shows which starting points it covered.
  console.log(reports.join('\n'));
});

describe.each(everyStart().map((start) => [describeStart(start), start] as const))(
  'opening %s',
  (_label, start: Start) => {
    it('ends at the build pair, equal to a fresh database, with every row kept', () => {
      const s = scratch();
      try {
        build(s.file, start);
        if (start.kind !== 'missing' && start.kind !== 'empty') {
          const seed = new Database(s.file);
          try {
            seedEveryTable(seed);
          } finally {
            seed.close();
          }
        }
        const before = existsSync(s.file) ? snapshot(s.file) : {};
        const db = openDatabase(s.file);
        try {
          expect(normalisedSchema(db)).toEqual(fresh);
        } finally {
          db.close();
        }
        expect(counters(s.file)).toEqual({
          user_version: UPSTREAM_CEILING,
          application_id: FORK_APPLICATION_BASE + FORK_CEILING,
        });
        const result = lostRows(before, snapshot(s.file));
        expect(result.lost).toEqual([]);
        expect(
          existsSync(`${s.file}.before-fork-track-${'version' in start ? start.version : 0}`),
        ).toBe(start.kind === 'legacy');
        reports.push(
          `${describeStart(start)}: ${Object.keys(before).length} tables, ${result.compared} rows kept` +
            (result.dropped.length ? `, columns later dropped: ${result.dropped.join(', ')}` : ''),
        );
      } finally {
        s.remove();
      }
    });
  },
);
