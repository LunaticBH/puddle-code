import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import type {
  SupervisorServiceAnswer,
  StartSupervisorOptions,
  SupervisorStart,
} from '@puddle/shared/node/platform';
import { atomicPrivateJson, privateDirectory } from '@puddle/shared/node';

/**
 * The Windows branch of startSelectedDaemon (stage 4 plan, S4-8) on any OS:
 * the claims, removal records, ledger and supervision marker are real files
 * in a temporary home; the install lock, the release's executables, the
 * selector, the supervisor pipe and the supervisor start are stand-ins.
 * Nothing is started. POSIX's dispatch is pinned by posix-invariance.test.ts.
 */

const lock = vi.hoisted(() => ({ held: false, platform: '' as string }));
vi.mock('../../../src/host/installation/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/installation/lock.js')>()),
  acquireInstallationLockFor: (_home: string, platform: string) => {
    if (lock.held) throw new Error('Another installer is running');
    lock.held = true;
    lock.platform = platform;
    return {
      descriptor: -1,
      release: () => {
        lock.held = false;
      },
    };
  },
}));
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node/host-control')>()),
  windowsHostExecutables: (_home: string, release: string) => ({
    release_path: release,
    node_path: win32.join(release, 'bin', 'node.exe'),
    entry_path: win32.join(release, 'daemon', 'host-update.mjs'),
  }),
}));

import { startSelectedDaemon } from '../../../src/host/startup/daemon.js';
import { hostPipeServed, type WindowsStartupSeams } from '../../../src/host/startup/windows.js';
import { acquireHostClaim } from '../../../src/security/claims.js';
import { acceptedCheckpointUpdate } from '../../helpers/update-checkpoint.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  lock.held = false;
});

const RELEASE = 'C:\\h\\bin\\versions\\0.4.0~ABC123';

const stopped = {
  state: 'stopped' as const,
  pid: null,
  created_at_ms: null,
  restarts: 0,
  given_up: false,
};
function supervisorAnswer(
  daemon: Partial<typeof stopped> | 'v1',
  stopping = false,
): SupervisorServiceAnswer {
  if (daemon === 'v1')
    return { kind: 'proven', reply: { t: 'error', proof: 'a'.repeat(64), code: 'unsupported' } };
  return {
    kind: 'proven',
    reply: {
      t: 'supervisor',
      v: 2,
      proof: 'a'.repeat(64),
      pid: 4242,
      created_at_ms: 1,
      stopping,
      contained: false,
      daemon: { ...stopped, ...daemon },
      connector: stopped,
    },
  };
}

function fixture(marker: string | null = 'task') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-windows-start-'));
  homes.push(home);
  if (marker !== null) writeFileSync(join(home, 'supervisor'), marker, { mode: 0o600 });
  const asked: string[] = [];
  const starts: StartSupervisorOptions[] = [];
  const state = {
    selected: RELEASE,
    daemon: supervisorAnswer({}) as SupervisorServiceAnswer,
    start: supervisorAnswer({ state: 'starting' }) as SupervisorServiceAnswer,
    served: false,
    startSupervisor: async (): Promise<SupervisorStart> => 'task',
    /** Runs during the dispatch, to check the exclusion held then. */
    during: () => {},
  };
  const seams: WindowsStartupSeams = {
    selected: () => state.selected,
    supervisor: async (_home, t) => {
      asked.push(t);
      if (t === 'start-daemon') {
        state.during();
        const answer = state.start;
        return answer.kind === 'proven' && answer.reply.t === 'supervisor'
          ? { ...answer, reply: { ...answer.reply, outcome: 'accepted' } }
          : answer;
      }
      return state.daemon;
    },
    hostPipeServed: async () => state.served,
    startSupervisor: async (_home, options) => {
      state.during();
      starts.push(options);
      return state.startSupervisor();
    },
    env: { PUDDLE_TEST: '1' },
  };
  const start = () => startSelectedDaemon(home, RELEASE, { platform: 'win32', windows: seams });
  return { home, asked, starts, state, start };
}

it('sends one start-daemon to a supervisor that reports its daemon stopped', async () => {
  const f = fixture();
  f.state.during = () => {
    // The controller is released for the new daemon; update and installer exclusion remain.
    acquireHostClaim(f.home, 'daemon-controller').release();
    expect(() => acquireHostClaim(f.home, 'host-update-execution')).toThrow();
    expect(lock.held).toBe(true);
  };
  await f.start();
  expect(f.asked).toEqual(['daemon', 'start-daemon']);
  expect(f.starts).toEqual([]);
  expect(lock).toMatchObject({ held: false, platform: 'win32' });
  for (const claim of ['host-update-coordinator', 'host-update-execution', 'daemon-controller'])
    acquireHostClaim(f.home, claim as 'daemon-controller').release();
});

it('starts the supervisor once when none runs and no daemon serves the home', async () => {
  for (const marker of ['task', 'detached']) {
    const f = fixture(marker);
    f.state.daemon = { kind: 'absent' };
    await f.start();
    expect(f.asked).toEqual(['daemon']);
    expect(f.starts).toEqual([{ marker, detached: false, env: { PUDDLE_TEST: '1' } }]);
  }
});

it('refuses a running daemon, a stopping, silent, foreign or version 1 supervisor', async () => {
  const cases: Array<[SupervisorServiceAnswer, boolean, RegExp]> = [
    [supervisorAnswer({ state: 'running', pid: 7 }), false, /not positively stopped/],
    [supervisorAnswer({ state: 'starting' }), false, /not positively stopped/],
    [supervisorAnswer({}, true), false, /not positively stopped/],
    [{ kind: 'absent' }, true, /not positively stopped/],
    [{ kind: 'unavailable' }, false, /supervisor is unavailable/],
    [{ kind: 'foreign' }, false, /supervisor is foreign/],
    [supervisorAnswer('v1'), false, /does not support starting its daemon/],
  ];
  for (const [answer, served, error] of cases) {
    const f = fixture();
    f.state.daemon = answer;
    f.state.served = served;
    await expect(f.start()).rejects.toThrow(error);
    expect(f.asked).toEqual(['daemon']);
    expect(f.starts).toEqual([]);
  }
});

it('never repeats an uncertain start', async () => {
  for (const answer of [{ kind: 'unavailable' } as const, supervisorAnswer('v1')]) {
    const f = fixture();
    f.state.start = answer;
    await expect(f.start()).rejects.toThrow('not retried');
    expect(f.asked).toEqual(['daemon', 'start-daemon']);
  }
  const f = fixture();
  f.state.daemon = { kind: 'absent' };
  f.state.startSupervisor = async () => {
    throw new Error('the scheduled task ran, but its supervisor did not answer in time');
  };
  await expect(f.start()).rejects.toThrow('did not answer in time');
  expect(f.starts).toHaveLength(1);
});

it('checks the removal fence, the selector, the ledger and the marker before asking anything', async () => {
  const removal = fixture();
  privateDirectory(join(removal.home, 'installation', 'removal'));
  atomicPrivateJson(join(removal.home, 'installation', 'removal', 'services.json'), {});
  await expect(removal.start()).rejects.toThrow();
  expect(removal.asked).toEqual([]);

  const changed = fixture();
  changed.state.selected = 'C:\\h\\bin\\versions\\0.4.0~OTHER1';
  await expect(changed.start()).rejects.toThrow('Selected daemon changed before startup');
  expect(changed.asked).toEqual([]);

  const dispatched = fixture();
  acceptedCheckpointUpdate(dispatched.home);
  await expect(dispatched.start()).rejects.toThrow('requires explicit recovery');
  expect(dispatched.asked).toEqual([]);

  for (const marker of [null, 'systemd', 'nohup']) {
    const unmarked = fixture(marker);
    await expect(unmarked.start()).rejects.toThrow();
    expect(unmarked.asked).toEqual([]);
  }

  const busy = fixture();
  lock.held = true;
  await expect(busy.start()).rejects.toThrow('Another installer');
  expect(busy.asked).toEqual([]);
  lock.held = false;
  const claimed = fixture();
  const claim = acquireHostClaim(claimed.home, 'daemon-controller');
  try {
    await expect(claimed.start()).rejects.toThrow();
    expect(claimed.asked).toEqual([]);
  } finally {
    claim.release();
  }
});

it('reads the selector again after asking the supervisor', async () => {
  const f = fixture();
  const original = f.state.selected;
  let reads = 0;
  Object.defineProperty(f.state, 'selected', {
    get: () => (++reads > 1 ? 'C:\\h\\bin\\versions\\0.4.0~NEWER1' : original),
  });
  await expect(f.start()).rejects.toThrow('Selected daemon changed before startup');
  expect(f.asked).toEqual(['daemon']);
});

it('refuses when a supervisor appears between the observation and the start', async () => {
  const f = fixture();
  f.state.daemon = { kind: 'absent' };
  f.state.startSupervisor = async () => 'running';
  await expect(f.start()).rejects.toThrow(
    'A supervisor appeared during startup; inspect and retry',
  );
  // Its daemon is never started a second way.
  expect(f.asked).toEqual(['daemon']);
  expect(f.starts).toHaveLength(1);
  expect(lock.held).toBe(false);
});

describe('the host pipe probe', () => {
  function socket() {
    const fake = new EventEmitter() as Socket & { destroyed: boolean };
    fake.destroyed = false;
    fake.destroy = (() => {
      fake.destroyed = true;
      return fake;
    }) as Socket['destroy'];
    return fake;
  }

  it('reads only ENOENT as absent', async () => {
    for (const [event, served] of [
      [() => Object.assign(new Error('missing'), { code: 'ENOENT' }), false],
      [() => Object.assign(new Error('busy'), { code: 'EBUSY' }), true],
      [() => Object.assign(new Error('denied'), { code: 'EACCES' }), true],
    ] as const) {
      const fake = socket();
      const probe = hostPipeServed(join(tmpdir(), 'puddle-probe-unused'), {
        connect: () => fake,
        timeoutMs: 60_000,
      });
      fake.emit('error', event());
      expect(await probe).toBe(served);
      expect(fake.destroyed).toBe(true);
    }
    const fake = socket();
    const probe = hostPipeServed(join(tmpdir(), 'puddle-probe-unused'), {
      connect: () => fake,
      timeoutMs: 60_000,
    });
    fake.emit('connect');
    expect(await probe).toBe(true);
  });

  it('counts a probe that never settles as served, never as absent', async () => {
    vi.useFakeTimers();
    try {
      // A pipe whose instances are all busy: libuv keeps waiting, nothing is emitted.
      const fake = socket();
      const probe = hostPipeServed(join(tmpdir(), 'puddle-probe-unused'), {
        connect: () => fake,
        timeoutMs: 3000,
      });
      await vi.advanceTimersByTimeAsync(3000);
      expect(await probe).toBe(true);
      expect(fake.destroyed).toBe(true);
      // A late error after the timeout changes nothing.
      fake.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' }));
    } finally {
      vi.useRealTimers();
    }
  });
});
