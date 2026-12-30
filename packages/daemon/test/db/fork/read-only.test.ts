import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectStartupHuddles } from '../../../src/host/startup/huddles.js';
import { readDatabaseFileSchema } from '../../../src/db/fork/inspect.js';
import { legacySchema } from '../../../src/db/fork/compare.js';
import {
  FORK_APPLICATION_BASE,
  LEGACY_BASE,
  LEGACY_CEILING,
} from '../../../src/db/fork/counters.js';
import { FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import {
  UPSTREAM_CEILING,
  build,
  fileState,
  scratch,
  writeWithFrames,
} from '../../helpers/db/fork.js';

/**
 * Read-only readers on a legacy fork file (docs/roadmap/upstream-merge.md 1.5):
 * startup huddle inspection and the shared file reader classify both counters
 * on a read-only connection. A legacy 67 must not read as an upstream schema
 * newer than this build, and nothing may copy, bridge or migrate it. The
 * header words are left in the write-ahead log by a child that never closes
 * its connection, so the readers must find them there.
 */
const dirs: Array<() => void> = [];
afterEach(() => {
  for (const remove of dirs.splice(0)) remove();
});

function legacyWithFrames(version = LEGACY_CEILING) {
  const s = scratch('puddle-fork-readonly-');
  dirs.push(s.remove);
  // A merged file at (52, fork ceiling) has the schema of a legacy 67 file,
  // since the bridge changes only the two header words. Writing them back makes
  // one. Upstream entries above 52 (053 on) were never in a legacy file.
  build(s.file, { kind: 'merged', upstream: LEGACY_BASE, fork: FORK_SCHEMA_VERSION });
  writeWithFrames(s.file, `PRAGMA application_id = 0; PRAGMA user_version = ${version};`);
  return s;
}

describe('read-only readers on a legacy file', () => {
  it('has the legacy header only in the log', () => {
    const s = legacyWithFrames();
    expect(fileState(s.file).wal?.length).toBeGreaterThan(0);
  });

  it('reads the pair of a legacy file without changing it', () => {
    const s = legacyWithFrames();
    const before = fileState(s.file);
    const names = readdirSync(s.dir).filter((name) => !name.endsWith('-shm'));
    expect(readDatabaseFileSchema(s.file)).toEqual(legacySchema(LEGACY_CEILING));
    expect(fileState(s.file)).toEqual(before);
    expect(readdirSync(s.dir).filter((name) => !name.endsWith('-shm'))).toEqual(names);
  });

  it('lets startup huddle inspection through a legacy file with no huddle owners', async () => {
    const s = legacyWithFrames();
    const before = fileState(s.file);
    // No huddle rows: the selected release's metadata is never read.
    await expect(inspectStartupHuddles(s.dir, join(s.dir, 'no-release'))).resolves.toBeUndefined();
    expect(fileState(s.file)).toEqual(before);
    expect(readdirSync(s.dir).some((name) => name.includes('before-fork-track'))).toBe(false);
  });

  it('refuses a fork counter newer than this build in startup huddle inspection', async () => {
    const s = scratch('puddle-fork-readonly-');
    dirs.push(s.remove);
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_SCHEMA_VERSION });
    writeWithFrames(
      s.file,
      `PRAGMA application_id = ${FORK_APPLICATION_BASE + FORK_SCHEMA_VERSION + 1};`,
    );
    const before = fileState(s.file);
    await expect(inspectStartupHuddles(s.dir, join(s.dir, 'no-release'))).rejects.toThrow(
      'Selected helper cannot inspect this application database',
    );
    expect(() => readDatabaseFileSchema(s.file)).toThrow('fork schema');
    expect(fileState(s.file)).toEqual(before);
  });
});
