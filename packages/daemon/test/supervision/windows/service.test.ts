import { describe, expect, it } from 'vitest';
import {
  DAEMON_ALREADY_ACTIVE_EXIT,
  SUPERVISOR_SERVICE_MUTATION_MS,
  supervisorServiceTimeoutMs,
} from '@puddle/shared/node/platform';
import { connectorExitIsClean } from '../../../src/supervision/windows/connector.js';
import { daemonExitIsClean } from '../../../src/supervision/windows/daemon.js';
import {
  SERVICE_TIMING,
  ServiceRefusal,
  SupervisedService,
  type ServiceClock,
  type SupervisedChild,
} from '../../../src/supervision/windows/service.js';

/**
 * The daemon and connector services of the resident Windows supervisor
 * (stage 4 plan, S4-7) with stand-in children and an injected clock: the
 * backoff, the give-up, the exits that are never restarted, the graceful
 * stop with its grace and the handle, and the connector's marker rule. No
 * process is started, so this runs on every OS.
 */

/** A clock whose timers run only when the test moves it. */
class FakeClock implements ServiceClock {
  at = 1_000_000;
  private timers: Array<{ at: number; callback: () => void; id: number }> = [];
  private next = 1;
  now = () => this.at;
  setTimeout = (callback: () => void, ms: number) => {
    const id = this.next++;
    this.timers.push({ at: this.at + ms, callback, id });
    return id;
  };
  clearTimeout = (handle: unknown) => {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  };
  /** The delays of the pending timers, from now. */
  pending(): number[] {
    return this.timers.map((timer) => timer.at - this.at).sort((a, b) => a - b);
  }
  /** Moves the clock, running each timer that comes due, and lets promises settle. */
  async advance(ms: number): Promise<void> {
    const until = this.at + ms;
    for (;;) {
      await settle();
      const due = this.timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.at = due.at;
      due.callback();
    }
    this.at = until;
    await settle();
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

interface StandIn extends SupervisedChild {
  exit(code: number | null): void;
  stops: number;
  kills: number;
}

function standIn(pid: number, options: { stopsOnRequest?: boolean; diesOnKill?: boolean } = {}) {
  let resolve!: (code: number | null) => void;
  const exited = new Promise<number | null>((done) => (resolve = done));
  const child: StandIn = {
    pid,
    createdAtMs: pid * 10,
    exited,
    stops: 0,
    kills: 0,
    exit: (code) => resolve(code),
    requestStop: async () => {
      child.stops++;
      if (options.stopsOnRequest ?? true) resolve(0);
    },
    kill: async () => {
      child.kills++;
      if (options.diesOnKill ?? true) resolve(null);
    },
  };
  return child;
}

function service(
  options: {
    clean?: (code: number | null) => string | null;
    wanted?: () => boolean;
    blocked?: () => Promise<{ reason: string; retryMs: number } | null>;
    spawn?: () => Promise<SupervisedChild>;
    child?: (pid: number) => StandIn;
    adopt?: () => Promise<SupervisedChild | null>;
    yielded?: (code: number | null) => boolean;
  } = {},
) {
  const clock = new FakeClock();
  const log: string[] = [];
  const children: StandIn[] = [];
  let pid = 100;
  const made = new SupervisedService({
    name: 'puddled',
    log: (line) => log.push(line),
    clock,
    clean: options.clean ?? daemonExitIsClean,
    ...(options.wanted ? { wanted: options.wanted } : {}),
    ...(options.blocked ? { blocked: options.blocked } : {}),
    ...(options.adopt ? { adopt: options.adopt } : {}),
    ...(options.yielded ? { yielded: options.yielded } : {}),
    spawn:
      options.spawn ??
      (async () => {
        const child = (options.child ?? standIn)(pid++);
        children.push(child);
        return child;
      }),
  });
  return { made, clock, log, children };
}

describe('the supervised service', () => {
  it('starts once and reports the child', async () => {
    const { made, children } = service();
    expect(made.view()).toEqual({
      state: 'stopped',
      pid: null,
      created_at_ms: null,
      restarts: 0,
      given_up: false,
    });
    expect(await made.start()).toEqual({ outcome: 'accepted' });
    expect(await made.start()).toEqual({ outcome: 'already' });
    expect(children).toHaveLength(1);
    expect(made.view()).toEqual({
      state: 'running',
      pid: 100,
      created_at_ms: 1000,
      restarts: 0,
      given_up: false,
    });
  });

  it('restarts an abnormal exit with a doubling backoff capped at 60 s', async () => {
    const { made, clock, children } = service();
    await made.start();
    const delays: number[] = [];
    for (let failure = 0; failure < 8; failure++) {
      children.at(-1)!.exit(1);
      await clock.advance(0);
      expect(made.view().state).toBe('restarting');
      delays.push(clock.pending()[0]!);
      await clock.advance(clock.pending()[0]!);
      expect(made.view().state).toBe('running');
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    expect(made.view().restarts).toBe(8);
    expect(children).toHaveLength(9);
  });

  it('gives up after ten failures in ten minutes, until it is started again', async () => {
    const { made, clock, children, log } = service();
    await made.start();
    for (let failure = 0; failure < 10; failure++) {
      children.at(-1)!.exit(3);
      await clock.advance(0);
      if (failure < 9) await clock.advance(clock.pending()[0]!);
    }
    expect(made.view()).toMatchObject({ state: 'stopped', pid: null, given_up: true, restarts: 9 });
    expect(clock.pending()).toEqual([]);
    expect(log.at(-1)).toMatch(/failed 10 times in 10 minutes: giving up/);
    // An explicit start clears the give-up and the count.
    expect(await made.start()).toEqual({ outcome: 'accepted' });
    expect(made.view()).toMatchObject({ state: 'running', given_up: false, restarts: 0 });
  });

  it('counts only the failures of the last ten minutes', async () => {
    const { made, clock, children } = service();
    await made.start();
    for (let failure = 0; failure < 12; failure++) {
      children.at(-1)!.exit(1);
      await clock.advance(0);
      // Each restart runs a while before failing again: at most three failures in a window.
      await clock.advance(clock.pending()[0]!);
      await clock.advance(4 * 60_000);
    }
    expect(made.view()).toMatchObject({ state: 'running', given_up: false, restarts: 12 });
  });

  it('never restarts a requested stop (0) or a daemon that found its home served (75)', async () => {
    for (const code of [0, DAEMON_ALREADY_ACTIVE_EXIT]) {
      const { made, clock, children, log } = service();
      await made.start();
      children[0]!.exit(code);
      await clock.advance(120_000);
      expect(children).toHaveLength(1);
      expect(made.view()).toMatchObject({ state: 'stopped', pid: null, given_up: false });
      expect(log.at(-1)).toMatch(code === 0 ? /asked to stop/ : /another puddled serves/);
    }
    expect(daemonExitIsClean(1)).toBeNull();
    expect(daemonExitIsClean(null)).toBeNull();
    expect(connectorExitIsClean(0)).toMatch(/cleanly/);
    expect(connectorExitIsClean(DAEMON_ALREADY_ACTIVE_EXIT)).toBeNull();
  });

  it('stops gracefully within the grace, and is not restarted', async () => {
    const { made, clock, children } = service();
    await made.start();
    expect(await made.stop()).toEqual({ outcome: 'accepted' });
    expect(children[0]).toMatchObject({ stops: 1, kills: 0 });
    await clock.advance(120_000);
    expect(children).toHaveLength(1);
    expect(made.view().state).toBe('stopped');
    expect(await made.stop()).toEqual({ outcome: 'already' });
  });

  it('ends a process by its handle after the 20 s grace', async () => {
    const { made, clock, children, log } = service({
      child: (pid) => standIn(pid, { stopsOnRequest: false }),
    });
    await made.start();
    const stopping = made.stop();
    await clock.advance(0);
    expect(made.view().state).toBe('stopping');
    await clock.advance(19_999);
    expect(children[0]!.kills).toBe(0);
    await clock.advance(1);
    expect(await stopping).toEqual({ outcome: 'accepted' });
    expect(children[0]).toMatchObject({ stops: 1, kills: 1 });
    expect(log.some((line) => /did not stop in time: ending it/.test(line))).toBe(true);
    expect(made.view()).toMatchObject({ state: 'stopped', pid: null });
  });

  it('takes a failed stop request for no exit, and ends the process after the grace', async () => {
    const { made, clock, children } = service({
      child: (pid) => {
        const child = standIn(pid, { stopsOnRequest: false });
        child.requestStop = async () => {
          child.stops++;
          throw new Error('host pipe gone');
        };
        return child;
      },
    });
    await made.start();
    const stopping = made.stop();
    await clock.advance(19_999);
    expect(children[0]!.kills).toBe(0);
    await clock.advance(1);
    expect(await stopping).toEqual({ outcome: 'accepted' });
    expect(children[0]).toMatchObject({ stops: 1, kills: 1 });
  });

  it('cancels a pending restart on stop', async () => {
    const { made, clock, children } = service();
    await made.start();
    children[0]!.exit(1);
    await clock.advance(0);
    expect(made.view().state).toBe('restarting');
    expect(await made.stop()).toEqual({ outcome: 'accepted' });
    await clock.advance(120_000);
    expect(children).toHaveLength(1);
    expect(made.view().state).toBe('stopped');
  });

  it('refuses a start before anything is spawned, retrying only a transient refusal', async () => {
    let refusal: ServiceRefusal | null = new ServiceRefusal('bin\\current selects no release');
    const { made, clock, children } = service({
      spawn: async () => {
        if (refusal) throw refusal;
        const child = standIn(200);
        children.push(child);
        return child;
      },
    });
    expect(await made.start()).toEqual({
      outcome: 'refused',
      message: 'bin\\current selects no release',
    });
    expect(made.view().state).toBe('stopped');
    // A running daemon that crashes and then meets a busy selector waits out a backoff.
    refusal = null;
    await made.start();
    refusal = new ServiceRefusal('selector busy', true);
    children[0]!.exit(1);
    await clock.advance(1000);
    expect(made.view().state).toBe('restarting');
    refusal = null;
    await clock.advance(clock.pending()[0]!);
    expect(made.view()).toMatchObject({ state: 'running', restarts: 2 });
    // A permanent refusal on a restart leaves it stopped.
    refusal = new ServiceRefusal('no release');
    children.at(-1)!.exit(1);
    await clock.advance(120_000);
    expect(made.view().state).toBe('stopped');
    expect(clock.pending()).toEqual([]);
  });

  it('runs the connector only while its marker exists', async () => {
    let marker = false;
    const { made, clock, children, log } = service({
      clean: connectorExitIsClean,
      wanted: () => marker,
    });
    expect(await made.start()).toEqual({
      outcome: 'refused',
      message: 'puddled is not supervised in this home',
    });
    expect(children).toHaveLength(0);
    marker = true;
    expect(await made.start()).toEqual({ outcome: 'accepted' });
    // A crash after the marker went: not restarted.
    marker = false;
    children[0]!.exit(1);
    await clock.advance(120_000);
    expect(children).toHaveLength(1);
    expect(made.view().state).toBe('stopped');
    expect(log.at(-1)).toMatch(/no longer supervised/);
  });

  it('waits beside another connector and looks again later', async () => {
    let held = true;
    const { made, clock, children } = service({
      clean: connectorExitIsClean,
      blocked: async () => (held ? { reason: 'another connector serves', retryMs: 30_000 } : null),
    });
    // An explicit start that must wait is accepted and says so, never `refused` and then started.
    expect(await made.start()).toEqual({
      outcome: 'accepted',
      message: 'waiting: another connector serves; looking again in 30 s',
    });
    expect(made.view().state).toBe('restarting');
    expect(clock.pending()).toEqual([30_000]);
    await clock.advance(30_000);
    expect(children).toHaveLength(0);
    held = false;
    await clock.advance(30_000);
    expect(children).toHaveLength(1);
    // Waiting for the other manager is not a restart.
    expect(made.view()).toMatchObject({ state: 'running', restarts: 0 });
  });

  it('waits, and never throws, when the probe for another manager fails', async () => {
    let fails = true;
    const { made, clock, children, log } = service({
      clean: connectorExitIsClean,
      blocked: async () => {
        if (fails) throw new Error('ipc-key unreadable');
        return null;
      },
    });
    expect(await made.start()).toMatchObject({ outcome: 'accepted', message: /^waiting: / });
    expect(log.at(-1)).toMatch(/could not look for another manager \(ipc-key unreadable\)/);
    expect(children).toHaveLength(0);
    fails = false;
    await clock.advance(30_000);
    expect(children).toHaveLength(1);
  });

  it('retries a selector met half-way through a change on a restart, and refuses it on a start', async () => {
    const halfway = () => new ServiceRefusal('bin\\current selects no release', false, true);
    let refusal: ServiceRefusal | null = halfway();
    const { made, clock, children } = service({
      spawn: async () => {
        if (refusal) throw refusal;
        const child = standIn(300 + children.length);
        children.push(child);
        return child;
      },
    });
    // An explicit start is answered at once, and nothing retries it.
    expect(await made.start()).toMatchObject({ outcome: 'refused' });
    expect(clock.pending()).toEqual([]);
    expect(made.view().state).toBe('stopped');
    // A crash that meets the selector half-way through an installer's change waits out a backoff.
    refusal = null;
    await made.start();
    refusal = halfway();
    children[0]!.exit(1);
    await clock.advance(1000);
    expect(made.view().state).toBe('restarting');
    expect(clock.pending()).toEqual([2000]);
    refusal = null;
    await clock.advance(2000);
    expect(made.view()).toMatchObject({ state: 'running', restarts: 2 });
  });

  it('adopts a process of the service that already runs instead of starting one', async () => {
    const running = standIn(700);
    let offered: SupervisedChild | null = running;
    const { made, clock, children, log } = service({
      adopt: async () => {
        const found = offered;
        offered = null;
        return found;
      },
    });
    expect(await made.start()).toEqual({ outcome: 'accepted' });
    expect(children).toHaveLength(0);
    expect(made.view()).toMatchObject({ state: 'running', pid: 700, created_at_ms: 7000 });
    expect(log.at(-1)).toMatch(/adopted puddled \(pid 700\), which was already running/);
    // Its exit status cannot be read: it counts as a crash and is restarted.
    running.exit(null);
    await clock.advance(1000);
    expect(children).toHaveLength(1);
    expect(made.view()).toMatchObject({ state: 'running', pid: 100, restarts: 1 });
  });

  it('after an exit 75, parents the process serving in its place, and starts nothing', async () => {
    const serving = standIn(800);
    let offered: SupervisedChild | null = null;
    const { made, clock, children, log } = service({
      adopt: async () => offered,
      yielded: (code) => code === DAEMON_ALREADY_ACTIVE_EXIT,
    });
    await made.start();
    offered = serving;
    children[0]!.exit(DAEMON_ALREADY_ACTIVE_EXIT);
    await clock.advance(0);
    expect(children).toHaveLength(1);
    expect(made.view()).toMatchObject({ state: 'running', pid: 800, restarts: 0 });
    expect(log.at(-1)).toMatch(/adopted puddled \(pid 800\)/);
    // It is this service's now: a stop stops it.
    expect(await made.stop()).toEqual({ outcome: 'accepted' });
    expect(serving.stops).toBe(1);
    expect(made.view()).toMatchObject({ state: 'stopped', pid: null });
  });

  it('after an exit 75 with nothing it can parent, stays stopped and says so', async () => {
    const { made, clock, children, log } = service({
      adopt: async () => null,
      yielded: (code) => code === DAEMON_ALREADY_ACTIVE_EXIT,
    });
    await made.start();
    children[0]!.exit(DAEMON_ALREADY_ACTIVE_EXIT);
    await clock.advance(120_000);
    expect(children).toHaveLength(1);
    expect(made.view()).toMatchObject({ state: 'stopped', pid: null });
    expect(log.at(-1)).toMatch(/another puddled serves this home, and it is not one/);
  });

  it('adopts nothing after an exit 75 once a stop was asked for', async () => {
    let offered: SupervisedChild | null = null;
    const { made, clock, children } = service({
      adopt: async () => offered,
      yielded: (code) => code === DAEMON_ALREADY_ACTIVE_EXIT,
      child: (pid) => standIn(pid, { stopsOnRequest: false }),
    });
    await made.start();
    const stopping = made.stop();
    await clock.advance(0);
    offered = standIn(900);
    // Exits 75 during the stop: the stop settles it, and nothing is adopted.
    children[0]!.exit(DAEMON_ALREADY_ACTIVE_EXIT);
    expect(await stopping).toEqual({ outcome: 'accepted' });
    await clock.advance(120_000);
    expect(made.view()).toMatchObject({ state: 'stopped', pid: null });
  });

  it('never reports stopped a process that still runs after being ended', async () => {
    const { made, clock, children, log } = service({
      child: (pid) => standIn(pid, { stopsOnRequest: false, diesOnKill: false }),
    });
    await made.start();
    const stopping = made.stop();
    await clock.advance(SERVICE_TIMING.stopGraceMs + SERVICE_TIMING.killWaitMs);
    expect(await stopping).toEqual({
      outcome: 'refused',
      message: 'puddled (pid 100) still runs after being ended',
    });
    expect(made.view()).toMatchObject({ state: 'running', pid: 100 });
    expect(log.at(-1)).toMatch(/still runs after being ended/);
    // A start finds it running and wants it again; its later crash is restarted.
    expect(await made.start()).toEqual({ outcome: 'already' });
    expect(children).toHaveLength(1);
    children[0]!.exit(1);
    await clock.advance(1000);
    expect(children).toHaveLength(2);
  });

  it('gives version 2 clients longer than a stop can take by default', () => {
    const longest = SERVICE_TIMING.stopGraceMs + SERVICE_TIMING.killWaitMs;
    for (const verb of [
      'stop-daemon',
      'stop-connector',
      'start-daemon',
      'start-connector',
      'shutdown',
    ] as const)
      expect(supervisorServiceTimeoutMs(verb)).toBe(SUPERVISOR_SERVICE_MUTATION_MS);
    // A stop's grace and handle, plus a queued start's own launch, fit well inside it,
    // and it stays below the supervisor's own 120 s bound on an answer.
    expect(SUPERVISOR_SERVICE_MUTATION_MS).toBeGreaterThanOrEqual(longest + 30_000);
    expect(SUPERVISOR_SERVICE_MUTATION_MS).toBeLessThan(120_000);
    expect(supervisorServiceTimeoutMs('daemon')).toBe(5000);
  });

  it('starts nothing once closed', async () => {
    const { made, children } = service();
    await made.start();
    await made.close();
    expect(children[0]!.stops).toBe(1);
    expect(await made.start()).toEqual({ outcome: 'refused', message: 'supervisor stopping' });
  });
});
