import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupervisorV2Verb } from '@puddle/shared';
import { hostShutdownServicesResultSchema } from '@puddle/shared';
import type { SupervisorServiceAnswer } from '@puddle/shared/node/platform';

/**
 * Shut down on a native Windows home (fork 74), on any OS. The supervisor, its pipes, the
 * process table, the controller claim and the clock are stand-ins over one scripted state;
 * the marker and the journal are real files in a temporary home. Nothing is started,
 * stopped or killed.
 */

const lock = vi.hoisted(() => ({ held: false }));
vi.mock('../../../src/host/installation/lock.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/installation/lock.js')>()),
  acquireInstallationLockFor: () => {
    if (lock.held) throw new Error('Another installer is running for this Puddle home');
    lock.held = true;
    return {
      descriptor: -1,
      release: () => {
        lock.held = false;
      },
    };
  },
}));

// The supervisor stop that kills by pid after its grace must never be reached from here.
vi.mock('@puddle/shared/node/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node/platform')>()),
  stopWindowsSupervisor: () => {
    throw new Error('Shut down called stopWindowsSupervisor');
  },
}));

import { readWindowsShutdownJournal } from '../../../src/host/shutdown/journal.js';
import {
  inspectShutdownServices,
  stopShutdownServices,
  withdrawShutdownExit,
} from '../../../src/host/shutdown/services.js';

const RELEASE = 'C:\\h\\bin\\versions\\0.4.0~ABC123';
const PROOF = 'a'.repeat(64);

const homes: string[] = [];
// Nothing in Shut down signals a process. A call throws, so nothing could be killed either.
let processKill: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  processKill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw new Error('Shut down called process.kill');
  });
});
afterEach(() => {
  expect(processKill).not.toHaveBeenCalled();
  processKill.mockRestore();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  lock.held = false;
});

type Service = { state: 'stopped' | 'starting' | 'running' | 'stopping' | 'restarting' };

function fixture(marker: string | null = 'task') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-shutdown-win-'));
  homes.push(home);
  if (marker !== null) writeFileSync(join(home, 'supervisor'), `${marker}\n`);
  const state = {
    version: 2 as 1 | 2,
    answer: 'proven' as 'proven' | 'foreign' | 'unavailable',
    alive: true,
    pid: 100,
    created: 1_000 as number | null,
    stopping: false,
    contained: false,
    daemon: { state: 'running', pid: 200, created: 2_000 } as Service & {
      pid: number;
      created: number;
    },
    connector: { state: 'running' } as Service,
    record: { pid: 200, created: 2_000 as number | null } as {
      pid: number;
      created: number | null;
    },
    hostPipe: 'proven' as 'proven' | 'foreign' | 'silent' | 'absent',
    remotePipe: true,
    controllerHeld: true,
    /** Verbs whose reply is lost: `effect` still takes effect, `none` does nothing. */
    lose: new Map<SupervisorV2Verb, 'effect' | 'none'>(),
    refuse: new Set<SupervisorV2Verb>(),
    /** A supervisor that accepts `shutdown` but never exits. */
    lingers: false,
    /** What a `stop-daemon` leaves in place although the supervisor reports it stopped. */
    keep: new Set<'controller' | 'host-pipe'>(),
    sends: [] as SupervisorV2Verb[],
    /** The next selector read after this verb was sent fails once: a transient recheck. */
    failRecheckAfter: null as SupervisorV2Verb | null,
    /** The journal's state of the matching action at the moment of each send. */
    recorded: [] as Array<string | undefined>,
    now: 0,
    attempt: randomUUID(),
  };
  const reply = (outcome?: 'accepted' | 'already' | 'refused') => ({
    t: 'supervisor' as const,
    v: 2 as const,
    proof: PROOF,
    pid: state.pid,
    created_at_ms: state.created,
    stopping: state.stopping,
    contained: state.contained,
    daemon: {
      state: state.daemon.state,
      pid: state.daemon.state === 'stopped' ? null : state.daemon.pid,
      created_at_ms: state.daemon.state === 'stopped' ? null : state.daemon.created,
      restarts: 0,
      given_up: false,
    },
    connector: {
      state: state.connector.state,
      pid: state.connector.state === 'stopped' ? null : 300,
      created_at_ms: state.connector.state === 'stopped' ? null : 3_000,
      restarts: 0,
      given_up: false,
    },
    ...(outcome ? { outcome } : {}),
  });
  const actionOf: Partial<Record<SupervisorV2Verb, string>> = {
    'stop-connector': 'stop-connector',
    'stop-daemon': 'stop-daemon',
    shutdown: 'stop-supervisor',
  };
  const supervisor = vi.fn(
    async (_home: string, t: SupervisorV2Verb): Promise<SupervisorServiceAnswer> => {
      if (!state.alive) return { kind: 'absent' };
      if (state.answer !== 'proven') return { kind: state.answer };
      if (state.version === 1)
        return { kind: 'proven', reply: { t: 'error', proof: PROOF, code: 'unsupported' } };
      if (t === 'daemon') return { kind: 'proven', reply: reply() } as SupervisorServiceAnswer;
      state.sends.push(t);
      const journal = readWindowsShutdownJournal(home, state.attempt);
      state.recorded.push(journal?.actions.find((a) => a.action === actionOf[t])?.state);
      if (state.refuse.has(t))
        return { kind: 'proven', reply: reply('refused') } as SupervisorServiceAnswer;
      const lost = state.lose.get(t);
      if (lost !== 'none') {
        if (t === 'stop-connector') {
          state.connector.state = 'stopped';
          state.remotePipe = false;
        } else if (t === 'stop-daemon') {
          state.daemon.state = 'stopped';
          if (!state.keep.has('host-pipe')) state.hostPipe = 'absent';
          if (!state.keep.has('controller')) state.controllerHeld = false;
        } else if (t === 'shutdown') {
          state.stopping = true;
          if (!state.lingers) state.alive = false;
        }
      }
      if (lost) return { kind: 'unavailable' };
      return { kind: 'proven', reply: reply('accepted') } as SupervisorServiceAnswer;
    },
  );
  const kill = vi.fn((): never => {
    throw new Error('killed');
  });
  const options = {
    platform: 'win32' as const,
    windows: {
      supervisor,
      hostPipe: async () => state.hostPipe,
      pipeServed: async (_home: string, scope: 'host' | 'remote') =>
        scope === 'host' ? state.hostPipe !== 'absent' : state.remotePipe,
      processes: async () =>
        state.alive
          ? [
              {
                pid: state.pid,
                ppid: 1,
                name: 'node.exe',
                command: 'node',
                createdAtMs: state.created,
              },
            ]
          : [],
      alive: (pid: number) => state.alive && pid === state.pid,
      daemonProcess: () =>
        state.record && {
          format: 1 as const,
          pid: state.record.pid,
          created_at_ms: state.record.created,
          generation: '0.4.0~ABC123',
          node_path: `${RELEASE}\\bin\\node.exe`,
          entry_path: `${RELEASE}\\daemon\\puddled.mjs`,
        },
      selected: () => {
        if (state.failRecheckAfter !== null && state.sends.at(-1) === state.failRecheckAfter) {
          state.failRecheckAfter = null;
          throw new Error('The selected release is unavailable');
        }
        return RELEASE;
      },
      controllerReleased: () => !state.controllerHeld,
      bootIdentity: async () => 'boot-1',
      now: () => state.now,
      sleep: async (ms: number) => {
        state.now += ms;
      },
      kill,
    },
  };
  const inspect = () => inspectShutdownServices(home, RELEASE, state.attempt, options);
  const stop = () => stopShutdownServices(home, RELEASE, state.attempt, options);
  const journal = () => readWindowsShutdownJournal(home, state.attempt);
  const recorded = (action: string) => journal()?.actions.find((a) => a.action === action)?.state;
  return { home, state, inspect, stop, journal, recorded, kill, options, supervisor };
}

describe('--inspect-shutdown on a native Windows home', () => {
  it('reviews a supervised daemon and connector and lists what a stop would send', async () => {
    const f = fixture();
    const result = hostShutdownServicesResultSchema.parse(await f.inspect());
    expect(result).toMatchObject({
      refusal: null,
      supervisor: 'windows_task',
      journal: 'absent',
      connector: 'running',
      daemon: 'running',
      actions: [
        { name: 'stop-connector', state: 'planned' },
        { name: 'stop-daemon', state: 'planned' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
    });
    expect(f.state.sends).toEqual([]);
    expect(f.supervisor).toHaveBeenCalledTimes(1);
    expect(f.journal()).toBeNull();
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('reports a detached supervisor', async () => {
    const f = fixture('detached');
    expect(await f.inspect()).toMatchObject({ refusal: null, supervisor: 'windows_detached' });
  });

  it('keeps a connector another process serves: running, with no stop', async () => {
    const f = fixture();
    f.state.connector.state = 'stopped';
    f.state.remotePipe = true;
    expect(await f.inspect()).toMatchObject({
      connector: 'running',
      actions: [
        { name: 'stop-daemon', state: 'planned' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
    });
  });

  it('reports an absent connector when nothing serves the remote pipe', async () => {
    const f = fixture();
    f.state.connector.state = 'stopped';
    f.state.remotePipe = false;
    expect(await f.inspect()).toMatchObject({ connector: 'absent', refusal: null });
  });

  it.each<[string, (f: ReturnType<typeof fixture>) => void, string]>([
    ['a marker that is neither task nor detached', () => {}, 'unsupported_supervision'],
    ['a contract 1 supervisor', (f) => (f.state.version = 1), 'unsupported_supervision'],
    ['no supervisor', (f) => (f.state.alive = false), 'unsupported_supervision'],
    ['a stopping supervisor', (f) => (f.state.stopping = true), 'unsupported_supervision'],
    ['a contained supervisor', (f) => (f.state.contained = true), 'unsupported_supervision'],
    ['a foreign supervisor pipe', (f) => (f.state.answer = 'foreign'), 'service_unknown'],
    ['an unavailable supervisor', (f) => (f.state.answer = 'unavailable'), 'service_unknown'],
    ['no supervisor creation time', (f) => (f.state.created = null), 'service_unknown'],
    ['a daemon pid mismatch', (f) => (f.state.record.pid = 201), 'service_unknown'],
    ['a daemon creation mismatch', (f) => (f.state.record.created = 2_050), 'service_unknown'],
    ['no daemon creation record', (f) => (f.state.record.created = null), 'service_unknown'],
    ['a stopped daemon', (f) => (f.state.daemon.state = 'stopped'), 'service_unknown'],
    ['a foreign host pipe', (f) => (f.state.hostPipe = 'foreign'), 'service_unknown'],
    ['a silent host pipe', (f) => (f.state.hostPipe = 'silent'), 'service_unknown'],
    ['a restarting connector', (f) => (f.state.connector.state = 'restarting'), 'service_unknown'],
  ])('refuses %s, sending nothing', async (name, change, refusal) => {
    const f = fixture(name.startsWith('a marker') ? 'systemd' : 'task');
    change(f);
    expect(await f.inspect()).toMatchObject({ refusal, journal: 'absent', actions: [] });
    expect(await f.stop()).toMatchObject({ refusal, journal: 'absent' });
    expect(f.state.sends).toEqual([]);
    expect(f.journal()).toBeNull();
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('refuses a missing marker', async () => {
    const f = fixture(null);
    expect(await f.inspect()).toMatchObject({
      refusal: 'unsupported_supervision',
      supervisor: 'unknown',
    });
  });

  it('answers busy while another installer holds the lock', async () => {
    const f = fixture();
    lock.held = true;
    expect(await f.inspect()).toMatchObject({ refusal: 'busy' });
    expect(await f.stop()).toMatchObject({ refusal: 'busy' });
    expect(f.state.sends).toEqual([]);
  });
});

describe('--stop-services on a native Windows home', () => {
  it('stops the connector, the daemon and the supervisor, each sent once after its record', async () => {
    const f = fixture();
    const result = hostShutdownServicesResultSchema.parse(await f.stop());
    expect(result).toMatchObject({
      refusal: null,
      journal: 'present',
      connector: 'stopped',
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'finished' },
      ],
    });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
    // The journal said started before every send.
    expect(f.state.recorded).toEqual(['started', 'started', 'started']);
    expect(f.journal()).toMatchObject({
      format: 2,
      boot_id: 'boot-1',
      connector_initial: 'running',
      connector: null,
      daemon: null,
      windows: {
        marker: 'task',
        supervisor: { pid: 100, created_at_ms: 1_000 },
        daemon: { pid: 200, created_at_ms: 2_000 },
        connector_supervised: true,
      },
    });
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('leaves a kept connector running and never sends it a stop', async () => {
    const f = fixture();
    f.state.connector.state = 'stopped';
    f.state.remotePipe = true;
    expect(await f.stop()).toMatchObject({ connector: 'running', daemon: 'stopped' });
    expect(f.state.sends).toEqual(['stop-daemon', 'shutdown']);
    expect(f.journal()?.windows.connector_supervised).toBe(false);
    expect(f.journal()?.connector_initial).toBe('running');
  });

  it('proves a daemon stop whose reply was lost by observation, without a second send', async () => {
    const f = fixture();
    f.state.lose.set('stop-daemon', 'effect');
    expect(await f.stop()).toMatchObject({ daemon: 'stopped' });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
  });

  it('gives an unconfirmed daemon after a lost reply and 15 s, and never sends the supervisor', async () => {
    const f = fixture();
    f.state.lose.set('stop-daemon', 'none');
    expect(await f.stop()).toMatchObject({ connector: 'stopped', daemon: 'unconfirmed' });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
    expect(f.recorded('stop-daemon')).toBe('started');
    expect(f.recorded('stop-supervisor')).toBe('planned');
    expect(f.state.now).toBeGreaterThanOrEqual(15_000);
    expect(f.state.now).toBeLessThan(16_000);
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('keeps the daemon running when the connector stop is unconfirmed', async () => {
    const f = fixture();
    f.state.lose.set('stop-connector', 'none');
    expect(await f.stop()).toMatchObject({ connector: 'unconfirmed', daemon: 'running' });
    expect(f.state.sends).toEqual(['stop-connector']);
    expect(f.recorded('stop-daemon')).toBe('planned');
  });

  it('reports a refused daemon stop as unconfirmed and sends nothing more', async () => {
    const f = fixture();
    f.state.refuse.add('stop-daemon');
    expect(await f.stop()).toMatchObject({ daemon: 'unconfirmed' });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
  });

  it('stops the daemon but leaves a supervisor that does not exit after a lost reply', async () => {
    const f = fixture();
    f.state.lose.set('shutdown', 'effect');
    f.state.lingers = true;
    expect(await f.stop()).toMatchObject({
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'started' },
      ],
    });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
    expect(f.state.now).toBeGreaterThanOrEqual(60_000);
    expect(f.state.now).toBeLessThan(61_000);
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('never repeats a started action from a reopened journal', async () => {
    const f = fixture();
    f.state.lose.set('shutdown', 'effect');
    f.state.lingers = true;
    await f.stop();
    const sends = [...f.state.sends];
    f.state.lingers = false;
    expect(await f.stop()).toMatchObject({
      refusal: 'attempt_exists',
      journal: 'present',
      daemon: 'stopped',
    });
    expect(await f.inspect()).toMatchObject({ refusal: 'attempt_exists', daemon: 'stopped' });
    expect(await withdrawShutdownExit(f.home, RELEASE, f.state.attempt, f.options)).toMatchObject({
      refusal: 'attempt_exists',
      daemon: 'stopped',
    });
    expect(f.state.sends).toEqual(sends);
    expect(f.recorded('stop-supervisor')).toBe('started');
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('records a stop as never sent when another supervisor serves the home before it', async () => {
    const f = fixture();
    const original = f.supervisor.getMockImplementation()!;
    let asked = 0;
    f.supervisor.mockImplementation(async (home, t) => {
      // The review's question sees the reviewed supervisor, the next one another.
      if (t === 'daemon' && ++asked === 2) f.state.pid = 101;
      return original(home, t);
    });
    expect(await f.stop()).toMatchObject({ connector: 'running', daemon: 'running' });
    expect(f.state.sends).toEqual([]);
    expect(f.recorded('stop-connector')).toBe('skipped');
  });

  it.each<['controller' | 'host-pipe', string]>([
    ['controller', 'the daemon-controller claim is still held'],
    ['host-pipe', 'the host pipe is still served'],
  ])('never proves a daemon stopped while %s is in place (%s)', async (kept) => {
    const f = fixture();
    f.state.keep.add(kept);
    expect(await f.stop()).toMatchObject({ connector: 'stopped', daemon: 'unconfirmed' });
    expect(f.state.daemon.state).toBe('stopped');
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
    expect(f.recorded('stop-daemon')).toBe('started');
    expect(f.recorded('stop-supervisor')).toBe('planned');
    expect(f.state.now).toBeGreaterThanOrEqual(15_000);
    expect(f.state.now).toBeLessThan(16_000);
    expect(f.kill).not.toHaveBeenCalled();
  });

  it.each<['unavailable' | 'foreign']>([['unavailable'], ['foreign']])(
    'leaves stop-supervisor planned, never skipped, when the supervisor is %s before its send',
    async (answer) => {
      const f = fixture();
      const original = f.supervisor.getMockImplementation()!;
      let asked = 0;
      f.supervisor.mockImplementation(async (home, t) => {
        // The proof after stop-daemon sees the supervisor, the stop-supervisor check does not.
        if (t === 'daemon' && f.state.sends.includes('stop-daemon') && ++asked === 2)
          f.state.answer = answer;
        return original(home, t);
      });
      const result = hostShutdownServicesResultSchema.parse(await f.stop());
      expect(result).toMatchObject({
        refusal: null,
        daemon: 'stopped',
        actions: [
          { name: 'stop-connector', state: 'finished' },
          { name: 'stop-daemon', state: 'finished' },
          // Anything but finished: the supervisor is not proven gone, and was never asked.
          { name: 'stop-supervisor', state: 'planned' },
        ],
      });
      expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
      expect(f.state.alive).toBe(true);
      expect(f.kill).not.toHaveBeenCalled();
    },
  );

  it('keeps a proven daemon stop when the recheck after its proof fails, and sends nothing more', async () => {
    const f = fixture();
    f.state.failRecheckAfter = 'stop-daemon';
    const result = hostShutdownServicesResultSchema.parse(await f.stop());
    expect(result).toMatchObject({
      refusal: null,
      journal: 'present',
      connector: 'stopped',
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        // The journal could not record finished: its writer's own recheck failed.
        { name: 'stop-daemon', state: 'started' },
        // Short of finished, as for a supervisor that did not exit. It was never asked.
        { name: 'stop-supervisor', state: 'planned' },
      ],
    });
    expect(f.state.failRecheckAfter).toBeNull();
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
    expect(f.recorded('stop-daemon')).toBe('started');
    expect(f.state.alive).toBe(true);
    // Observation of the same journal proves the same stop afresh.
    expect(await f.inspect()).toMatchObject({ refusal: 'attempt_exists', daemon: 'stopped' });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('keeps a proven connector stop when the recheck after its proof fails, and sends nothing more', async () => {
    const f = fixture();
    f.state.failRecheckAfter = 'stop-connector';
    expect(await f.stop()).toMatchObject({
      refusal: null,
      connector: 'stopped',
      daemon: 'running',
      actions: [
        { name: 'stop-connector', state: 'started' },
        { name: 'stop-daemon', state: 'planned' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
    });
    expect(f.state.sends).toEqual(['stop-connector']);
    expect(await f.inspect()).toMatchObject({ connector: 'stopped', daemon: 'running' });
    expect(f.state.sends).toEqual(['stop-connector']);
    expect(f.kill).not.toHaveBeenCalled();
  });

  it('reports a proven supervisor exit finished when the recheck after its proof fails', async () => {
    const f = fixture();
    f.state.failRecheckAfter = 'shutdown';
    const result = hostShutdownServicesResultSchema.parse(await f.stop());
    expect(result).toMatchObject({
      refusal: null,
      journal: 'present',
      connector: 'stopped',
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        // Proven gone: never reported as a supervisor left running.
        { name: 'stop-supervisor', state: 'finished' },
      ],
    });
    expect(f.state.failRecheckAfter).toBeNull();
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
    // The journal could not record finished, and nothing outside its writer writes it.
    expect(f.recorded('stop-supervisor')).toBe('started');
    // Observation of the same journal proves the same exit afresh.
    expect(await f.inspect()).toMatchObject({
      refusal: 'attempt_exists',
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'finished' },
      ],
    });
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
    expect(f.kill).not.toHaveBeenCalled();
  });
});

describe('observing a recorded Windows attempt', () => {
  /** A stop whose supervisor accepted `shutdown` but had not exited within the 60 s. */
  async function lingering() {
    const f = fixture();
    f.state.lose.set('shutdown', 'effect');
    f.state.lingers = true;
    await f.stop();
    expect(f.recorded('stop-supervisor')).toBe('started');
    return f;
  }

  it('reports a started supervisor stop finished once its exit is proven, writing nothing', async () => {
    const f = await lingering();
    // The supervisor exits after the helper gave up waiting.
    f.state.alive = false;
    const journalText = JSON.stringify(f.journal());
    expect(await f.inspect()).toMatchObject({
      refusal: 'attempt_exists',
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'finished' },
      ],
    });
    // Read-only: the journal still records what was done, not what was observed.
    expect(JSON.stringify(f.journal())).toBe(journalText);
    expect(f.recorded('stop-supervisor')).toBe('started');
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon', 'shutdown']);
  });

  it('keeps a started supervisor stop while the supervisor still answers', async () => {
    const f = await lingering();
    expect(await f.inspect()).toMatchObject({
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'started' },
      ],
    });
  });

  it('proves nothing about the supervisor without the exclusion', async () => {
    const f = await lingering();
    f.state.alive = false;
    lock.held = true;
    expect(await f.inspect()).toMatchObject({
      daemon: 'unconfirmed',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'started' },
      ],
    });
  });

  it('reports a planned supervisor stop finished when the daemon and the supervisor are both proven gone', async () => {
    const f = fixture();
    f.state.failRecheckAfter = 'stop-daemon';
    await f.stop();
    expect(f.recorded('stop-supervisor')).toBe('planned');
    // Never asked, it went away by itself: gone all the same.
    f.state.alive = false;
    expect(await f.inspect()).toMatchObject({
      daemon: 'stopped',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'stop-supervisor', state: 'finished' },
      ],
    });
    expect(f.recorded('stop-supervisor')).toBe('planned');
    expect(f.state.sends).toEqual(['stop-connector', 'stop-daemon']);
  });

  it('keeps a planned supervisor stop planned while the daemon is not proven stopped', async () => {
    const f = fixture();
    f.state.lose.set('stop-daemon', 'effect');
    f.state.keep.add('controller');
    await f.stop();
    expect(f.recorded('stop-daemon')).toBe('started');
    // The supervisor and both pipes have gone, but the controller claim is still held.
    f.state.alive = false;
    expect(await f.inspect()).toMatchObject({
      daemon: 'unconfirmed',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
    });
  });
});

describe('Shut down on Windows ends nothing itself', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../../src/host');
  const sources = [
    ...readdirSync(join(root, 'shutdown'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => join(entry.parentPath, entry.name)),
    join(root, 'supervision/windows/stop.ts'),
  ];

  it.each(sources.map((path) => [path.slice(root.length + 1)]))(
    '%s has no kill, no stopWindowsSupervisor and no stop-runtime',
    (relative) => {
      const text = readFileSync(join(root, relative), 'utf8');
      expect(text).not.toMatch(
        /process\.kill|\.kill\(|stopWindowsSupervisor|stop-runtime|taskkill|Stop-Process|TerminateProcess/,
      );
    },
  );
});
