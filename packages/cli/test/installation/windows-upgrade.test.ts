import { describe, expect, it } from 'vitest';
import type { HostInspection, SupervisorResponseV2 } from '@puddle/shared';
import type { SupervisorServiceAnswer } from '@puddle/shared/node/platform';
import {
  lowerBound,
  quiescentWindowsUpgrade,
  requireCeiling,
  requireStopped,
  type SchemaReading,
  type UpgradeCandidate,
  type WindowsUpgradeSteps,
} from '../../src/lib/installation/windows/upgrade.js';
import type { HostPipeState } from '../../src/lib/installation/windows/pipes.js';
import { CliError } from '../../src/lib/types.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
/**
 * The quiescent Windows daemon upgrade's decisions (stage 4 plan, S4-12),
 * on every OS with injected steps: nothing here touches a file, a pipe or a
 * process. Each case records the steps taken, so a refusal is checked to
 * come before anything was staged, stopped, selected or started, and an
 * uncertain step is checked never to be repeated.
 */

const proof = 'a'.repeat(64);

function v2(
  options: {
    daemon?: SupervisorResponseV2['daemon']['state'];
    runtimes?: Array<'starting' | 'running' | 'stopping' | 'exited'>;
    outcome?: 'accepted' | 'already' | 'refused';
  } = {},
): SupervisorServiceAnswer {
  const service = {
    state: options.daemon ?? 'running',
    pid: 10,
    created_at_ms: 1,
    restarts: 0,
    given_up: false,
  } as const;
  return {
    kind: 'proven',
    reply: {
      t: 'supervisor',
      v: 2,
      proof,
      pid: 9,
      created_at_ms: 1,
      stopping: false,
      contained: false,
      runtimes: (options.runtimes ?? []).map((state, index) => ({
        runtime_id: `00000000-0000-4000-8000-00000000000${index}`,
        pid: 100 + index,
        created_at_ms: 1,
        state,
      })),
      ...(options.outcome !== undefined ? { outcome: options.outcome } : {}),
      daemon: service,
      connector: { ...service, state: 'stopped', pid: null, created_at_ms: null },
    },
  };
}

function inspection(version: string, liveSessions = 0): HostInspection {
  return {
    t: 'inspection',
    port: 7434,
    version: versionFixture({ version }),
    liveSessions,
  } as HostInspection;
}

interface Script {
  pipe?: HostPipeState[];
  inspect?: Array<HostInspection | null>;
  runtimes?: SupervisorServiceAnswer[];
  daemon?: SupervisorServiceAnswer[];
  stop?: SupervisorServiceAnswer;
  ceiling?: number | null;
  runningCeiling?: number | null;
  /** FORK_CAPABILITIES.json pairs; absent for pre-merge releases. */
  forkCeiling?: { upstream: number; fork: number } | null;
  runningForkCeiling?: { upstream: number; fork: number } | null;
  schema?: { running?: SchemaReading; stopped?: SchemaReading };
  proven?: boolean[];
  absent?: boolean;
  generationAfterStop?: string;
  stageFails?: boolean;
  startFails?: boolean;
  /** The selection throws part way, after the runtime junction moved. */
  selectFails?: boolean;
  /** The lock is taken, then a fence recheck under it refuses. */
  lockFails?: boolean;
}

function fake(script: Script = {}) {
  const taken: string[] = [];
  const pipe = [...(script.pipe ?? ['proven'])];
  const inspect = [...(script.inspect ?? [inspection('1.0.0'), inspection('2.0.0')])];
  const runtimes = [...(script.runtimes ?? [v2(), v2({ daemon: 'stopped' })])];
  const daemon = [...(script.daemon ?? [v2(), v2({ daemon: 'stopped' })])];
  const proven = [...(script.proven ?? [true])];
  let installedCalls = 0;
  let locked = false;
  const candidate: UpgradeCandidate = {
    version: '2.0.0',
    daemon: { name: '2.0.0~b' },
    runtime: { name: '2.0.0~b', release: '2.0.0' },
    ceiling: script.ceiling === undefined ? 40 : script.ceiling,
    forkCeiling: script.forkCeiling ?? null,
  };
  const steps: WindowsUpgradeSteps = {
    installed() {
      installedCalls++;
      taken.push('installed');
      return {
        version: '1.0.0',
        generation:
          installedCalls > 1 && script.generationAfterStop !== undefined
            ? script.generationAfterStop
            : '1.0.0~a',
      };
    },
    hostPipe: async () => (taken.push('pipe'), pipe.shift() ?? 'proven'),
    inspect: async () => (taken.push('inspect'), inspect.shift() ?? null),
    supervisor: async (t) => {
      taken.push(t);
      if (t === 'runtimes') return runtimes.shift() ?? { kind: 'unavailable' };
      if (t === 'daemon') return daemon.shift() ?? { kind: 'unavailable' };
      return script.stop ?? v2({ outcome: 'accepted', daemon: 'stopped' });
    },
    lock: () => {
      taken.push('lock');
      locked = true;
      if (script.lockFails) throw new CliError('upgrade_failed', 'a host update record appeared');
    },
    unlock: () => {
      if (locked) taken.push('unlock');
      locked = false;
    },
    stage: async () => {
      taken.push('stage');
      if (script.stageFails) throw new CliError('not_installed', 'staging failed');
      return candidate;
    },
    discard: () => void taken.push('discard'),
    schema: (state) => {
      taken.push(`schema:${state}`);
      return script.schema?.[state] ?? { known: true, version: 40 };
    },
    runningCeiling: () => (script.runningCeiling === undefined ? 40 : script.runningCeiling),
    runningForkCeiling: () => script.runningForkCeiling ?? null,
    select: () => {
      if (!locked) throw new Error('selected without the lock');
      taken.push('select');
      if (script.selectFails) throw new Error('EPERM: rename bin\\current.new');
    },
    start: async () => {
      taken.push('start');
      if (script.startFails) throw new Error('lost reply');
    },
    waitProven: async () => (taken.push('waitProven'), proven.shift() ?? false),
    waitAbsent: async () => (taken.push('waitAbsent'), script.absent ?? true),
  };
  return { steps, taken };
}

async function refusal(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(CliError);
  return error as CliError;
}

const request = { version: '2.0.0', readyMs: 10, stopMs: 10 };

describe('the quiescent Windows daemon upgrade', () => {
  it('stages, stops, rechecks, selects under the lock and starts once', async () => {
    const { steps, taken } = fake();
    await expect(quiescentWindowsUpgrade(steps, request)).resolves.toEqual({
      outcome: 'upgraded',
      from: '1.0.0',
      to: '2.0.0',
      generation: '2.0.0~b',
    });
    expect(taken).toEqual([
      'installed',
      'pipe',
      'inspect',
      'runtimes',
      'daemon',
      'lock',
      'stage',
      'schema:running',
      'stop-daemon',
      'waitAbsent',
      'daemon',
      'installed',
      'runtimes',
      'schema:stopped',
      'select',
      'unlock',
      'start',
      'waitProven',
      'inspect',
    ]);
  });

  it('does nothing when the release is already selected', async () => {
    const { steps, taken } = fake();
    await expect(
      quiescentWindowsUpgrade(steps, { ...request, version: '1.0.0' }),
    ).resolves.toMatchObject({ outcome: 'current' });
    expect(taken).toEqual(['installed']);
  });

  it.each([
    [3, 0, 'this Windows host has 3 live session(s) and 0 running runtime(s)'],
    [0, 2, 'this Windows host has 0 live session(s) and 2 running runtime(s)'],
  ])('refuses %i live sessions and %i owners before anything is written', async (live, owners) => {
    const { steps, taken } = fake({
      inspect: [inspection('1.0.0', live)],
      runtimes: [v2({ runtimes: [...Array<'running'>(owners).fill('running'), 'exited'] })],
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.code).toBe('upgrade_failed');
    expect(error.message).toContain(`${live} live session(s) and ${owners} running runtime(s)`);
    expect(taken).not.toContain('lock');
    expect(taken).not.toContain('stop-daemon');
  });

  it('counts starting and stopping owners as in use, and exited ones as not', async () => {
    const { steps } = fake({
      runtimes: [v2({ runtimes: ['starting', 'stopping', 'exited'] })],
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('2 running runtime(s)');
  });

  it.each(['absent', 'foreign', 'unavailable'] as const)(
    'refuses a supervisor whose runtimes answer is %s',
    async (kind) => {
      const { steps, taken } = fake({ runtimes: [{ kind }] });
      const error = await refusal(quiescentWindowsUpgrade(steps, request));
      expect(error.code).toBe('daemon_unreachable');
      expect(taken).not.toContain('lock');
    },
  );

  it('refuses a version 1 supervisor, which parents no daemon', async () => {
    const { steps, taken } = fake({
      daemon: [{ kind: 'proven', reply: { t: 'error', proof, code: 'unsupported' } }],
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('does not support daemon supervision');
    expect(taken).not.toContain('lock');
  });

  it.each(['foreign', 'silent'] as const)('refuses a %s host pipe', async (state) => {
    const { steps, taken } = fake({ pipe: [state] });
    await refusal(quiescentWindowsUpgrade(steps, request));
    expect(taken).toEqual(['installed', 'pipe']);
  });

  it('starts a stopped daemon once to inspect it, and never again when it does not come up', async () => {
    const { steps, taken } = fake({ pipe: ['absent'], proven: [false], startFails: true });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.code).toBe('daemon_start_timeout');
    expect(taken.filter((step) => step === 'start')).toHaveLength(1);
    expect(taken).not.toContain('lock');
  });

  it('refuses when the inspection cannot be had', async () => {
    const { steps } = fake({ inspect: [null] });
    expect((await refusal(quiescentWindowsUpgrade(steps, request))).code).toBe(
      'daemon_unreachable',
    );
  });

  it.each([
    ['a candidate below the running release', { ceiling: 39 }],
    ['a candidate with no stated ceiling', { ceiling: null }],
    [
      'a database newer than both',
      { schema: { running: { known: true, version: 41 } as SchemaReading } },
    ],
  ])('refuses %s before the stop, discarding the stage', async (_name, script) => {
    const { steps, taken } = fake(script as Script);
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.code).toBe('upgrade_failed');
    expect(taken).toContain('discard');
    expect(taken).not.toContain('stop-daemon');
    expect(taken).not.toContain('start');
    expect(taken.at(-1)).toBe('unlock');
  });

  it('refuses a schema that turns out newer once stopped, and starts the unchanged daemon again', async () => {
    const { steps, taken } = fake({
      schema: { stopped: { known: true, version: 41 } },
      proven: [true],
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('database schema 40');
    expect(error.hint).toContain('was started again, unchanged');
    expect(taken).not.toContain('select');
    expect(taken.filter((step) => step === 'start')).toHaveLength(1);
    // The lock is released before the start: --start-daemon takes it itself.
    expect(taken.indexOf('unlock')).toBeLessThan(taken.indexOf('start'));
  });

  it('refuses a schema it cannot read once stopped', async () => {
    const { steps, taken } = fake({
      schema: { stopped: { known: false, reason: 'its write-ahead log is unreadable' } },
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('could not be read');
    expect(taken).not.toContain('select');
  });

  it('refuses owners that started during the upgrade, and starts the unchanged daemon again', async () => {
    const { steps, taken } = fake({ runtimes: [v2(), v2({ runtimes: ['running'] })] });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('1 runtime(s) started on this Windows host');
    expect(taken).not.toContain('select');
    expect(taken.filter((step) => step === 'start')).toHaveLength(1);
  });

  it('refuses a selection that changed while it waited', async () => {
    const { steps, taken } = fake({ generationAfterStop: '1.0.0~z' });
    await refusal(quiescentWindowsUpgrade(steps, request));
    expect(taken).not.toContain('select');
  });

  it.each([
    ['refused', v2({ outcome: 'refused' })],
    ['unavailable', { kind: 'unavailable' } as SupervisorServiceAnswer],
    ['foreign', { kind: 'foreign' } as SupervisorServiceAnswer],
  ])('never takes a %s stop as quiescence, and never repeats it', async (_name, stop) => {
    const { steps, taken } = fake({ stop });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).not.toContain('started again');
    expect(error.hint).toContain('the stop is not repeated');
    expect(taken.filter((step) => step === 'stop-daemon')).toHaveLength(1);
    expect(taken).not.toContain('select');
    expect(taken).not.toContain('start');
    expect(taken).toContain('discard');
  });

  it('accepts a stop answered already (the daemon was not running)', async () => {
    const { steps, taken } = fake({ stop: v2({ outcome: 'already', daemon: 'stopped' }) });
    await expect(quiescentWindowsUpgrade(steps, request)).resolves.toMatchObject({
      outcome: 'upgraded',
    });
    expect(taken).toContain('select');
  });

  it('treats a host pipe still served after the stop as uncertain', async () => {
    const { steps, taken } = fake({ absent: false });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('still served');
    expect(taken).not.toContain('select');
  });

  it('never repeats an uncertain start of the new release, and never rolls back', async () => {
    const { steps, taken } = fake({ proven: [false], startFails: true });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.code).toBe('daemon_start_timeout');
    expect(error.hint).toContain('bin\\versions\\1.0.0~a');
    expect(taken.filter((step) => step === 'start')).toHaveLength(1);
    expect(taken.filter((step) => step === 'select')).toHaveLength(1);
    expect(taken).not.toContain('discard');
  });

  it('refuses a host that answers another release after the start', async () => {
    const { steps } = fake({ inspect: [inspection('1.0.0'), inspection('1.0.0')] });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('the host answers puddled 1.0.0');
  });

  it('releases the lock when a fence recheck under it refuses', async () => {
    const { steps, taken } = fake({ lockFails: true });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('a host update record appeared');
    expect(taken.slice(-2)).toEqual(['lock', 'unlock']);
    expect(taken).not.toContain('stage');
  });

  it('keeps every generation and starts nothing when the selection fails part way', async () => {
    const { steps, taken } = fake({ selectFails: true });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.code).toBe('upgrade_failed');
    expect(error.message).toContain('which release is selected is uncertain');
    expect(error.hint).toContain('1.0.0~a, 2.0.0~b');
    expect(error.hint).toContain('bin\\current and bin\\runtime-current');
    expect(error.hint).not.toContain('started again');
    expect(taken).not.toContain('discard');
    expect(taken).not.toContain('start');
    expect(taken.filter((step) => step === 'select')).toHaveLength(1);
    expect(taken.at(-1)).toBe('unlock');
  });

  it('discards nothing it did not stage when staging fails', async () => {
    const { steps, taken } = fake({ stageFails: true });
    await refusal(quiescentWindowsUpgrade(steps, request));
    expect(taken).not.toContain('discard');
    expect(taken).not.toContain('stop-daemon');
    expect(taken.at(-1)).toBe('unlock');
  });
});

describe('quiescence decisions', () => {
  it('reads a stop outcome', () => {
    expect(() => requireStopped(v2({ outcome: 'accepted' }))).not.toThrow();
    expect(() => requireStopped(v2({ outcome: 'already' }))).not.toThrow();
    expect(() => requireStopped(v2({ outcome: 'refused' }))).toThrow(/still runs/);
    expect(() => requireStopped(v2())).toThrow(/not answered with an outcome/);
  });

  it('bounds a running database schema from below', () => {
    expect(lowerBound({ known: true, version: 3 }, 5)).toEqual({ known: true, version: 5 });
    expect(lowerBound({ known: true, version: 7 }, 5)).toEqual({ known: true, version: 7 });
    expect(lowerBound({ known: false, reason: 'x' }, 5)).toEqual({ known: true, version: 5 });
    expect(lowerBound({ known: false, reason: 'x' }, null)).toEqual({
      known: false,
      reason: 'x',
    });
  });

  it('compares the candidate ceiling with the schema', () => {
    const candidate = { version: '2.0.0', daemon: { name: 'x~y' }, runtime: null, ceiling: 40 };
    expect(() => requireCeiling(candidate, { known: true, version: 40 })).not.toThrow();
    expect(() => requireCeiling(candidate, { known: true, version: 41 })).toThrow(
      /database schema 40/,
    );
  });
});

/**
 * Both migration counters (docs/roadmap/upstream-merge.md 1.5 and 1.6). A
 * single counter of 53 to 67 is a legacy fork file. A release without
 * FORK_CAPABILITIES.json is a pre-merge build, which takes only a database
 * it reads by one number.
 */
describe('database pairs', () => {
  const merged = { upstream: 52, fork: 15 };
  const legacy: SchemaReading = { known: true, version: 67 };
  const bridged: SchemaReading = { known: true, version: 52, fork: 15 };

  it('moves a pre-merge host with a legacy file to a merged release', async () => {
    const { steps, taken } = fake({
      ceiling: 67,
      forkCeiling: merged,
      runningCeiling: 67,
      schema: { running: legacy, stopped: legacy },
    });
    expect((await quiescentWindowsUpgrade(steps, request)).outcome).toBe('upgraded');
    expect(taken).toContain('select');
  });

  it('refuses a pre-merge candidate on a database already on the fork track, before the stop', async () => {
    const { steps, taken } = fake({
      ceiling: 67,
      runningCeiling: 67,
      runningForkCeiling: merged,
      schema: { running: bridged, stopped: bridged },
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('does not know the fork database track');
    expect(error.hint).toContain('FORK_CAPABILITIES.json');
    expect(taken).not.toContain('stop-daemon');
    expect(taken).toContain('discard');
  });

  it('refuses a candidate whose fork ceiling is below the running release, before the stop', async () => {
    const { steps, taken } = fake({
      ceiling: 67,
      forkCeiling: { upstream: 52, fork: 14 },
      runningCeiling: 67,
      runningForkCeiling: merged,
      schema: { running: bridged, stopped: bridged },
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('supports database schema (52, 14)');
    expect(error.message).toContain('schema (52, 15)');
    expect(taken).not.toContain('stop-daemon');
  });

  it('bounds a running database schema from below on both counters', () => {
    // The legacy header keeps its single reading until the file is bridged (F5).
    expect(lowerBound(legacy, 67, merged)).toEqual({ ...bridged, single: 67 });
    expect(lowerBound({ known: true, version: 52, fork: 3 }, 67, merged)).toEqual(bridged);
    expect(lowerBound({ known: true, version: 56, fork: 15 }, 67, merged)).toEqual({
      known: true,
      version: 56,
      fork: 15,
    });
    expect(lowerBound({ known: false, reason: 'x' }, 67, merged)).toEqual(bridged);
    // Two single counters stay one number: a pre-merge release and its file.
    expect(lowerBound({ known: true, version: 60 }, 67, null)).toEqual({
      known: true,
      version: 67,
    });
  });

  it('compares a candidate pair with a legacy or bridged schema', () => {
    const candidate = {
      version: '2.0.0',
      daemon: { name: 'x~y' },
      runtime: null,
      ceiling: 67,
      forkCeiling: merged,
    };
    expect(() => requireCeiling(candidate, legacy)).not.toThrow();
    expect(() => requireCeiling(candidate, bridged)).not.toThrow();
    expect(() => requireCeiling(candidate, { known: true, version: 52, fork: 16 })).toThrow(
      /schema \(52, 16\)/,
    );
    expect(() => requireCeiling(candidate, { known: true, version: 53, fork: 15 })).toThrow(
      /database schema \(52, 15\)/,
    );
    // A pre-merge candidate reads a legacy file by its number, never a bridged one.
    const premerge = { ...candidate, forkCeiling: null };
    expect(() => requireCeiling(premerge, legacy)).not.toThrow();
    expect(() => requireCeiling({ ...premerge, ceiling: 60 }, legacy)).toThrow(
      /supports database schema 60, but this host's database is at schema 67/,
    );
    expect(() => requireCeiling(premerge, bridged)).toThrow(
      /does not know the fork database track/,
    );
  });
});

/**
 * Review finding F1: a single counter of 53 up to the newest official
 * migration this release carries, with application_id 0, may be an official
 * database or a legacy fork file, and the header cannot tell them apart. Only
 * a candidate that knows the fork track, and fits both readings, may take it.
 */
describe('an ambiguous single counter', () => {
  const premerge = { version: '2.0.0', daemon: { name: 'x~y' }, runtime: null, ceiling: 67 };
  const official56: SchemaReading = { known: true, version: 56 };

  it('refuses a candidate without fork metadata, saying why', () => {
    for (const version of [53, 54, 55, 56]) {
      let error: unknown;
      try {
        requireCeiling(premerge, { known: true, version });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).message).toContain('could be an official database');
      expect((error as CliError).hint).toContain('FORK_CAPABILITIES.json');
    }
  });

  it('admits a pair candidate only when it fits both readings', () => {
    const pair = (upstream: number, fork: number) => ({
      ...premerge,
      forkCeiling: { upstream, fork },
    });
    expect(() => requireCeiling(pair(56, 15), official56)).not.toThrow();
    // The first merged build: it opens a legacy 56, not an official one.
    expect(() => requireCeiling(pair(52, 15), official56)).toThrow(/schema \(56, 4\)/);
    expect(() => requireCeiling(pair(56, 3), official56)).toThrow(/schema \(56, 4\)/);
  });

  it('refuses it before the stop through the whole upgrade', async () => {
    const { steps, taken } = fake({
      ceiling: 67,
      runningCeiling: 67,
      schema: { running: official56, stopped: official56 },
    });
    const error = await refusal(quiescentWindowsUpgrade(steps, request));
    expect(error.message).toContain('could be an official database');
    expect(taken).not.toContain('stop-daemon');
  });

  it('still reads a counter above the official ones as a legacy fork file', () => {
    expect(() => requireCeiling(premerge, { known: true, version: 57 })).not.toThrow();
    expect(() => requireCeiling(premerge, { known: true, version: 67 })).not.toThrow();
  });
});

/**
 * Review finding F5: while the header is still a legacy single counter the
 * running merged release has not bridged it, so the lower bound keeps that
 * single reading and a rollback to a build that opens it unchanged goes on.
 * The exact reading after the stop is checked again.
 */
describe('a lower bound over a legacy header', () => {
  const premerge = { version: '2.0.0', daemon: { name: 'x~y' }, runtime: null, ceiling: 67 };
  const legacy60: SchemaReading = { known: true, version: 60 };
  const merged = { upstream: 56, fork: 15 };

  it('keeps the single reading of the header', () => {
    expect(() => requireCeiling(premerge, lowerBound(legacy60, 67, merged))).not.toThrow();
    expect(() =>
      requireCeiling({ ...premerge, ceiling: 59 }, lowerBound(legacy60, 67, merged)),
    ).toThrow(/database schema 59/);
    // A pair candidate still compares the running release's pair.
    expect(() =>
      requireCeiling(
        { ...premerge, forkCeiling: { upstream: 56, fork: 14 } },
        lowerBound(legacy60, 67, merged),
      ),
    ).toThrow(/schema \(56, 15\)/);
  });

  it('rolls back to a pre-merge release while the file is still legacy', async () => {
    const { steps, taken } = fake({
      ceiling: 67,
      runningCeiling: 67,
      runningForkCeiling: merged,
      schema: { running: legacy60, stopped: legacy60 },
    });
    expect((await quiescentWindowsUpgrade(steps, request)).outcome).toBe('upgraded');
    expect(taken).toContain('select');
  });

  // The check of the hardening: a header at 52 or below is a single counter
  // too, left for example by a merged open that failed inside upstream 053.
  it('keeps the single reading of a header at 52 or below', () => {
    for (const version of [40, 52]) {
      const header: SchemaReading = { known: true, version };
      expect(lowerBound(header, 67, merged)).toEqual({
        known: true,
        version: 56,
        fork: 15,
        single: version,
      });
      expect(() => requireCeiling(premerge, lowerBound(header, 67, merged))).not.toThrow();
      expect(() =>
        requireCeiling({ ...premerge, ceiling: version - 1 }, lowerBound(header, 67, merged)),
      ).toThrow(new RegExp(`database schema ${version - 1}`));
    }
  });

  it('rolls back to a pre-merge release from a header at 52', async () => {
    const header: SchemaReading = { known: true, version: 52 };
    const { steps, taken } = fake({
      ceiling: 67,
      runningCeiling: 67,
      runningForkCeiling: merged,
      schema: { running: header, stopped: header },
    });
    expect((await quiescentWindowsUpgrade(steps, request)).outcome).toBe('upgraded');
    expect(taken).toContain('select');
  });
});
