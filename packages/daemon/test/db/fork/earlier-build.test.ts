import { copyFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/db.js';
import { MIGRATIONS } from '../../../src/db/migrations/index.js';
import { FORK_MIGRATIONS } from '../../../src/db/fork/migrations/index.js';
import { LEGACY_BASE, LEGACY_CEILING } from '../../../src/db/fork/counters.js';
import {
  LEGACY_MIGRATIONS,
  UPSTREAM_CEILING,
  apply,
  build,
  counters,
  forkCounter,
  normalisedSchema,
  scratch,
  snapshot,
  upstreamCounter,
} from '../../helpers/db/fork.js';

/**
 * Review finding F2, a known limit (SPEC fork data topic, "Going back to an
 * earlier fork build"): an earlier CLI or update check compares one schema
 * number, so it may hand a file this release left to a fork build from before
 * the fork track. That build reads `user_version` u and runs its old
 * single-counter migrations u + 1 to 67, one transaction each. Its first one,
 * u + 1, is fork entry u - 51.
 *
 * Every pair this release can leave, finished or stopped part way, is built
 * here: upstream counter u from 52 up to upstream's ceiling, fork counter n
 * from 0 (`application_id` 0) up to the fork ceiling. The rule the topic
 * states: when n is above u - 52 the first old migration finds its table or
 * column already there and rolls back, so the file is unchanged and this
 * release opens it again. Otherwise the old build gets past its first
 * migration, runs on or stops part way, and (above 52) leaves a file this
 * release refuses, as newer with a fork counter or as mixed without one.
 */
const scratches: Array<ReturnType<typeof scratch>> = [];
afterEach(() => {
  for (const s of scratches.splice(0)) s.remove();
});

/** One official file per upstream counter, built once and copied for each fork counter. */
const bases = scratch('puddle-fork-earlier-');
const built = new Set<number>();
afterAll(() => bases.remove());

function start(file: string, u: number, n: number): void {
  const base = `${bases.file}.${u}`;
  if (!built.has(u)) {
    build(base, { kind: 'official', version: u });
    built.add(u);
  }
  copyFileSync(base, file);
  const db = new Database(file);
  try {
    apply(
      db,
      FORK_MIGRATIONS.filter((m) => m.version <= n),
      forkCounter,
    );
    db.exec("INSERT INTO repos (path) VALUES ('/kept')");
  } finally {
    db.close();
  }
}

/** A pre-merge fork build's open: each old migration in its own transaction, stopping at the first failure. */
function earlierBuildOn(file: string): { ran: number; failed: string | null } {
  const db = new Database(file);
  try {
    const from = db.pragma('user_version', { simple: true }) as number;
    let ran = 0;
    for (const m of LEGACY_MIGRATIONS.filter((m) => m.version > from)) {
      try {
        apply(db, [m], upstreamCounter);
      } catch (error) {
        return { ran, failed: `${m.version}: ${(error as Error).message}` };
      }
      ran++;
    }
    return { ran, failed: null };
  } finally {
    db.close();
  }
}

function schemaOf(file: string): unknown {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return normalisedSchema(db);
  } finally {
    db.close();
  }
}

const upstreams = MIGRATIONS.filter((m) => m.version >= LEGACY_BASE).map((m) => m.version);
const forks = [0, ...FORK_MIGRATIONS.map((m) => m.version)];
const pairs = upstreams.flatMap((u) => forks.map((n) => [u, n] as const));

describe('an earlier fork build on a file this release left', () => {
  it('covers the official migrations above the base', () => {
    expect(UPSTREAM_CEILING).toBeGreaterThan(LEGACY_BASE);
    expect(upstreams.at(-1)).toBe(UPSTREAM_CEILING);
  });

  it.each(pairs)('(%i, %i)', (u, n) => {
    const s = scratch();
    scratches.push(s);
    start(s.file, u, n);
    const words = counters(s.file);
    const rows = snapshot(s.file);
    const schema = schemaOf(s.file);
    const result = earlierBuildOn(s.file);

    if (n > u - LEGACY_BASE) {
      // Its first migration is a fork entry this file already holds.
      expect(result.ran).toBe(0);
      expect(result.failed).toMatch(/already exists|duplicate column name/);
      expect(counters(s.file)).toEqual(words);
      expect(snapshot(s.file)).toEqual(rows);
      expect(schemaOf(s.file)).toEqual(schema);
      openDatabase(s.file).close();
      return;
    }
    expect(result.ran).toBeGreaterThan(0);
    const after = counters(s.file);
    expect(after.application_id).toBe(words.application_id);
    if (u === LEGACY_BASE) {
      // An official 052 home: the earlier build makes it one of its own files.
      expect(result.failed).toBeNull();
      expect(after.user_version).toBe(LEGACY_CEILING);
      openDatabase(s.file).close();
      return;
    }
    // It ran on or stopped part way, and this release refuses what it left.
    expect(after.user_version).toBeGreaterThan(u);
    expect(() => openDatabase(s.file).close()).toThrow(
      n === 0 ? 'a fork build ran on an official database' : /is not supported by this daemon/,
    );
  });
});
