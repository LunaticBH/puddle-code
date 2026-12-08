import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginExecutionStops } from '../../src/execution-stops.js';

/**
 * The daemon stop's compile and notebook disposal. POSIX disposes of both
 * before it goes on to its PTYs. Windows begins their stops and goes on, then
 * waits for them alongside the PTYs' teardown, within a bound from when they
 * began, since each reads the process table before it ends anything.
 */

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Disposals that finish after `ms`, or when told (null), recording what happened. */
function work(ms: number | null) {
  const events: string[] = [];
  const finishes: Array<() => void> = [];
  const disposal = (name: string) => () =>
    new Promise<void>((resolve) => {
      events.push(`${name} begun`);
      const finish = () => {
        events.push(`${name} done`);
        resolve();
      };
      finishes.push(finish);
      if (ms !== null) setTimeout(finish, ms);
    });
  return {
    events,
    finish: () => finishes.splice(0).forEach((finish) => finish()),
    work: { compilation: disposal('compilation'), notebooks: disposal('notebooks') },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('the daemon stop’s compile and notebook disposal', () => {
  it('keeps POSIX on disposing of notebooks before it goes on, with nothing left to wait for', async () => {
    const { events, work: daemon } = work(100);
    const settled = await beginExecutionStops(daemon, 'linux');
    events.push('went on');
    expect(events).toEqual([
      'compilation begun',
      'notebooks begun',
      'compilation done',
      'notebooks done',
      'went on',
    ]);
    const started = Date.now();
    await settled();
    expect(Date.now() - started).toBeLessThan(50);
  });

  it('goes on at once on Windows, then waits for both stops', async () => {
    const { events, work: daemon } = work(200);
    const settled = await beginExecutionStops(daemon, 'win32');
    events.push('went on');
    await settled();
    expect(events).toEqual([
      'compilation begun',
      'notebooks begun',
      'went on',
      'compilation done',
      'notebooks done',
    ]);
  });

  it('waits on Windows only within its bound from when the stops began', async () => {
    const { events, finish, work: daemon } = work(null);
    const settled = await beginExecutionStops(daemon, 'win32', 300);
    await pause(150);
    const started = Date.now();
    await settled();
    expect(Date.now() - started).toBeLessThan(300);
    expect(events).not.toContain('notebooks done');
    finish();
    // Once the bound has gone by, there is nothing more to wait for.
    const again = Date.now();
    await beginExecutionStops(work(null).work, 'win32', 0).then((wait) => wait());
    expect(Date.now() - again).toBeLessThan(50);
  });

  it('reports a failed stop on Windows rather than raising it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const settled = await beginExecutionStops(
      {
        compilation: () => Promise.reject(new Error('table unreadable')),
        notebooks: () => Promise.resolve(),
      },
      'win32',
    );
    await expect(settled()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('compile and notebook stops failed: table unreadable');
  });
});
