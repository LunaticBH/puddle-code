import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InheritedJob } from '../../../src/pty/conpty-jobs.js';
import type { SupervisorDeps } from '../../../src/supervision/windows/supervisor.js';

/**
 * The supervisor's composition (main.ts) takes the job it was started in
 * before anything it composes may start a child (docs/engineering/host/windows-native.md, decision 8,
 * pty/entry-job.ts). A process that has started an ordinary child can read
 * as in a job of its own afterwards, so a later reading would refuse every
 * session on a healthy host. Every collaborator is a stand-in that records
 * when it is used: this runs on every OS and starts no process.
 */
const state = vi.hoisted(() => ({
  order: [] as string[],
  reads: 0,
  answer: undefined as undefined | ((job: InheritedJob | null) => void),
  unknown: undefined as undefined | ((why: 'not-started' | 'not-answered' | 'not-shown') => void),
  logs: [] as string[],
  deps: undefined as undefined | SupervisorDeps,
}));

vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  mkdirSync: () => void state.order.push('mkdir logs'),
  closeSync: () => {},
  appendFileSync: (_file: string, line: string) => void state.logs.push(line),
}));

vi.mock('@puddle/shared/node', async (original) => ({
  ...(await original<typeof import('@puddle/shared/node')>()),
  listenPrivate: () => {
    state.order.push('listen');
    return new Promise(() => {});
  },
}));

vi.mock('@puddle/shared/node/platform', async (original) => ({
  ...(await original<typeof import('@puddle/shared/node/platform')>()),
  openRotated: () => {
    state.order.push('open log');
    return 0;
  },
}));

vi.mock('../../../src/pty/conpty-jobs.js', async (original) => ({
  ...(await original<typeof import('../../../src/pty/conpty-jobs.js')>()),
  inheritedJob: (options: { unknown?: typeof state.unknown }) => {
    state.unknown = options.unknown;
    state.reads += 1;
    state.order.push('read job');
    return new Promise<InheritedJob | null>((resolve) => (state.answer = resolve));
  },
  sharedConptyJobs: () => {
    state.order.push('shared helper');
    return { created: async () => (state.order.push('created'), 1) };
  },
}));

vi.mock('../../../src/supervision/windows/owners.js', () => ({
  WindowsOwners: class {
    constructor() {
      state.order.push('owners');
    }
  },
}));

vi.mock('../../../src/supervision/windows/service.js', () => ({
  SupervisedService: class {
    constructor() {
      state.order.push('service');
    }
  },
}));

vi.mock('../../../src/supervision/windows/daemon.js', () => ({
  daemonExitIsClean: () => true,
  windowsDaemonAdopter: () => async () => null,
  windowsDaemonSpawner: () => {
    state.order.push('daemon spawner');
    return async () => null;
  },
}));

vi.mock('../../../src/supervision/windows/connector.js', () => ({
  CONNECTOR_RECHECK_MS: 1,
  connectorExitIsClean: () => true,
  connectorManagerPresent: async () => false,
  connectorWanted: () => false,
  windowsConnectorSpawner: () => {
    state.order.push('connector spawner');
    return async () => null;
  },
}));

vi.mock('../../../src/supervision/windows/supervisor.js', () => ({
  WindowsSupervisor: class {
    constructor(deps: SupervisorDeps) {
      state.order.push('supervisor');
      state.deps = deps;
    }
    async run() {
      state.order.push('run');
      return 0;
    }
    async shutdown() {}
  },
}));

const { runWindowsSupervisor } = await import('../../../src/supervision/windows/main.js');

const home = 'C:\\Users\\someone\\.puddle';

beforeEach(() => {
  // The signal and uncaught-exception handlers main.ts installs stay out of the test runner.
  vi.spyOn(process, 'on').mockImplementation(() => process);
});
afterEach(() => vi.restoreAllMocks());

describe('runWindowsSupervisor', () => {
  it('settles the entry reading before it composes anything that may start a child', async () => {
    const running = runWindowsSupervisor({ home });
    // Let every microtask run: nothing else may start while the reading is pending.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.order).toEqual(['read job']);

    state.answer!({ inJob: false, killOnClose: false, breakawayAllowed: false });
    expect(await running).toBe(0);
    expect(state.order[0]).toBe('read job');
    expect(state.order.indexOf('shared helper')).toBeGreaterThan(0);
    expect(state.order).not.toContain('listen');
    expect(state.order).not.toContain('created');

    // `contained` answers that one reading and never reads again, even now
    // the helper is composed: a supervisor outside every job is not contained.
    await expect(state.deps!.contained()).resolves.toBe(false);
    await expect(state.deps!.contained()).resolves.toBe(false);
    expect(state.reads).toBe(1);
    expect(state.logs.join('')).not.toContain('is unknown');
  });

  it('counts a helper that never answered as contained, and logs why', async () => {
    // A fresh process: its own entry reading.
    vi.resetModules();
    Object.assign(state, { order: [], reads: 0, logs: [], deps: undefined });
    const fresh = await import('../../../src/supervision/windows/main.js');
    const running = fresh.runWindowsSupervisor({ home });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.order).toEqual(['read job']);
    // The reader gives up: the helper did not start within its bound.
    state.unknown!('not-started');
    state.answer!(null);
    expect(await running).toBe(0);
    await expect(state.deps!.contained()).resolves.toBe(true);
    expect(state.reads).toBe(1);
    expect(state.logs.join('')).toContain(
      'the job this supervisor was started in is unknown: the job helper did not start within 30000 ms',
    );
  });
});
