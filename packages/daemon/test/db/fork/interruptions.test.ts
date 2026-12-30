import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { build as bundle } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase, type OpenStep } from '../../../src/db/db.js';
import {
  FORK_APPLICATION_BASE,
  LEGACY_BASE,
  LEGACY_CEILING,
} from '../../../src/db/fork/counters.js';
import {
  FORK_CEILING,
  UPSTREAM_CEILING,
  build,
  childEnvironment,
  counters,
  freshSchema,
  lostRows,
  normalisedSchema,
  scratch,
  seedEveryTable,
  snapshot,
  type Start,
} from '../../helpers/db/fork.js';
import { HISTORY_BUILD_ALIAS } from '../../helpers/history-worker.js';

/**
 * Plan 1.4: an open stopped after any commit, or failed inside any
 * transaction, leaves a file the next open finishes, equal to a fresh database
 * and with no row lost. The same holds for a process killed inside the bridge,
 * just after its commit, or while it copies the file.
 */
const fresh = freshSchema();
const STARTS: Start[] = [
  { kind: 'official', version: LEGACY_BASE },
  { kind: 'legacy', version: LEGACY_BASE + 1 },
  { kind: 'legacy', version: LEGACY_BASE + 8 },
  { kind: 'legacy', version: LEGACY_CEILING },
];
const label = (start: Start) =>
  start.kind === 'official'
    ? `official ${start.version}`
    : `ours ${'version' in start ? start.version : ''}`;

class Stop extends Error {}

function seeded(start: Start) {
  const s = scratch();
  build(s.file, start);
  const db = new Database(s.file);
  try {
    seedEveryTable(db);
  } finally {
    db.close();
  }
  return { ...s, before: snapshot(s.file) };
}

/** The steps a full open takes from this start, in order. */
function stepsFrom(start: Start): OpenStep[] {
  const s = seeded(start);
  const steps: OpenStep[] = [];
  try {
    openDatabase(s.file, { steps: { after: (step) => void steps.push(step) } }).close();
    return steps;
  } finally {
    s.remove();
  }
}

/** The header words once `steps` have committed, starting from `start`. */
function countersAfter(start: Start, steps: OpenStep[]) {
  let user_version = start.kind === 'official' || start.kind === 'legacy' ? start.version : 0;
  let application_id = 0;
  for (const step of steps) {
    if (step.track === 'bridge') {
      user_version = LEGACY_BASE;
      application_id = FORK_APPLICATION_BASE + (step.version - LEGACY_BASE);
    } else if (step.track === 'upstream') user_version = step.version;
    else application_id = FORK_APPLICATION_BASE + step.version;
  }
  return { user_version, application_id };
}

function expectFinished(s: ReturnType<typeof seeded>) {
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
  expect(lostRows(s.before, snapshot(s.file)).lost).toEqual([]);
}

const counts: string[] = [];
// Each loop opens the start once per transaction. A loaded Linux host took 35 s
// alone and over 60 s beside the other fork files once upstream's 053 added a step.
const LOOP_TIMEOUT = 180_000;
afterAll(() => console.log(counts.join('\n')));

describe.each(STARTS.map((start) => [label(start), start] as const))('from %s', (name, start) => {
  const steps = stepsFrom(start);

  it('finishes after a stop following every commit', { timeout: LOOP_TIMEOUT }, () => {
    expect(steps.length).toBeGreaterThan(0);
    for (let k = 1; k <= steps.length; k++) {
      const s = seeded(start);
      try {
        let seen = 0;
        expect(() =>
          openDatabase(s.file, {
            steps: {
              after: () => {
                if (++seen === k) throw new Stop(`stop after commit ${k}`);
              },
            },
          }),
        ).toThrow(Stop);
        expect(counters(s.file)).toEqual(countersAfter(start, steps.slice(0, k)));
        expectFinished(s);
      } finally {
        s.remove();
      }
    }
    counts.push(`${name}: ${steps.length} stop points after a commit, none lost`);
  });

  it('finishes after a throw inside every transaction', { timeout: LOOP_TIMEOUT }, () => {
    for (let k = 1; k <= steps.length; k++) {
      const s = seeded(start);
      try {
        let seen = 0;
        expect(() =>
          openDatabase(s.file, {
            steps: {
              inside: () => {
                if (++seen === k) throw new Stop(`throw inside transaction ${k}`);
              },
            },
          }),
        ).toThrow(Stop);
        expect(counters(s.file)).toEqual(countersAfter(start, steps.slice(0, k - 1)));
        expectFinished(s);
      } finally {
        s.remove();
      }
    }
    counts.push(`${name}: ${steps.length} transactions failed from inside, none lost`);
  });
});

describe('a killed process', () => {
  const daemon = fileURLToPath(new URL('../../../', import.meta.url));
  let dir: string | undefined;
  let entry = '';
  beforeAll(async () => {
    // Under the daemon's node_modules, so better-sqlite3 resolves as beside a release bundle.
    dir = mkdtempSync(join(daemon, 'node_modules/.fork-kill-test-'));
    entry = join(dir, 'fork-kill.mjs');
    await bundle({
      entryPoints: [join(daemon, 'test/helpers/db/fork-kill-entry.ts')],
      outfile: entry,
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      external: ['better-sqlite3'],
      alias: HISTORY_BUILD_ALIAS,
      banner: {
        js: "import { createRequire as __puddleCreateRequire } from 'node:module';\nconst require = __puddleCreateRequire(import.meta.url);",
      },
      logLevel: 'warning',
    });
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it.each(
    [LEGACY_BASE + 1, LEGACY_BASE + 8, LEGACY_CEILING].flatMap((version) =>
      (['inside-bridge', 'after-bridge', 'copying'] as const).map((at) => [version, at] as const),
    ),
  )('ours at %i, killed %s, opens again with nothing lost', (version, at) => {
    const s = seeded({ kind: 'legacy', version });
    try {
      const child = spawnSync(process.execPath, [entry, s.file, at], {
        windowsHide: true,
        env: childEnvironment(),
        encoding: 'utf8',
        timeout: 60_000,
      });
      // Killed at its point: a finished open exits 3, and a thrown error prints its stack.
      expect(child.error).toBeUndefined();
      expect(child.stderr).not.toMatch(/Error|still running/);
      expect(child.status).not.toBe(0);
      expect(child.status).not.toBe(3);
      const copy = `${s.file}.before-fork-track-${version}`;
      expect(counters(s.file)).toEqual(
        at === 'after-bridge'
          ? {
              user_version: LEGACY_BASE,
              application_id: FORK_APPLICATION_BASE + version - LEGACY_BASE,
            }
          : { user_version: version, application_id: 0 },
      );
      expect(existsSync(copy)).toBe(at !== 'copying');
      expectFinished(s);
      expect(existsSync(copy)).toBe(true);
      expect(existsSync(`${copy}.partial`)).toBe(false);
    } finally {
      s.remove();
    }
  });
});
