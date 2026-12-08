import { describe, expect, it } from 'vitest';
import { DAEMON_ALREADY_ACTIVE_EXIT } from '@puddle/shared/node/platform';
import { connectorExitIsClean } from '../../../src/supervision/windows/connector.js';
import { daemonExitIsClean } from '../../../src/supervision/windows/daemon.js';
import {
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
    expect(await made.start()).toMatchObject({ outcome: 'refused' });
    expect(made.view().state).toBe('restarting');
    expect(clock.pending()).toEqual([30_000]);
    await clock.advance(30_000);
    expect(children).toHaveLength(0);
    held = false;
    await clock.advance(30_000);
    expect(children).toHaveLength(1);
    expect(made.view().state).toBe('running');
  });

  it('starts nothing once closed', async () => {
    const { made, children } = service();
    await made.start();
    await made.close();
    expect(children[0]!.stops).toBe(1);
    expect(await made.start()).toEqual({ outcome: 'refused', message: 'supervisor stopping' });
  });
});
