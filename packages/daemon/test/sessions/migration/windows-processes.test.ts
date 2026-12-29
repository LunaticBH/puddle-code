import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import {
  WINDOWS_READ_TIMEOUT_MS,
  readWindowsProcessTable,
  windowsProcessRows,
} from '../../../src/sessions/migration/windows-processes.js';

/** The Windows process table of the migration preflight, built from the shared worker's rows. */

const NOW = Date.parse('2026-12-09T12:00:00.000Z');

function windowsProcess(
  pid: number,
  ppid: number,
  name: string,
  commandLine: string | null,
  createdAtMs: number | null,
  executablePath: string | null = null,
): WindowsProcess {
  return {
    pid,
    ppid,
    name,
    command: name.replace(/\.exe$/i, '').toLowerCase(),
    commandLine,
    createdAtMs,
    executablePath,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('windowsProcessRows', () => {
  it('gives each process its parent, matched and shown command, creation time, image path and whole seconds of age', () => {
    const rows = windowsProcessRows(
      [
        windowsProcess(
          10,
          4,
          'node.exe',
          '"C:\\Program Files\\nodejs\\node.exe" C:\\work\\dev.js --watch',
          NOW - 90_500,
          'C:/Program Files/nodejs/node.exe',
        ),
        // Windows withholds a protected process's command line: its image name stands for it.
        windowsProcess(11, 10, 'MsMpEng.exe', null, NOW - 2_000),
        // The idle and system pseudo-processes have no creation time.
        windowsProcess(4, 0, 'System', null, null),
        // A clock a little behind Windows' never gives a negative age.
        windowsProcess(12, 10, 'git.exe', 'git status', NOW + 40),
      ],
      NOW,
    );
    expect([...rows.values()]).toEqual([
      {
        pid: 10,
        parent: 4,
        elapsed: 90,
        command: 'node C:/work/dev.js --watch',
        display: 'node C:\\work\\dev.js --watch',
        createdAtMs: NOW - 90_500,
        executablePath: 'C:/Program Files/nodejs/node.exe',
      },
      {
        pid: 11,
        parent: 10,
        elapsed: 2,
        command: 'msmpeng',
        display: 'msmpeng',
        createdAtMs: NOW - 2_000,
        executablePath: null,
      },
      {
        pid: 4,
        parent: 0,
        elapsed: null,
        command: 'system',
        display: 'system',
        createdAtMs: null,
        executablePath: null,
      },
      {
        pid: 12,
        parent: 10,
        elapsed: 0,
        command: 'git status',
        display: 'git status',
        createdAtMs: NOW + 40,
        executablePath: null,
      },
    ]);
  });

  it('leaves console hosts and the ConPTY helper out, whatever their case', () => {
    const rows = windowsProcessRows(
      [
        windowsProcess(
          20,
          10,
          'conhost.exe',
          '\\??\\C:\\WINDOWS\\system32\\conhost.exe 0xffffffff -ForceV1',
          NOW,
        ),
        windowsProcess(21, 10, 'OpenConsole.exe', 'OpenConsole.exe --headless', NOW),
        windowsProcess(22, 10, 'PUDDLE-CONPTY.EXE', 'puddle-conpty.exe', NOW),
        windowsProcess(23, 10, 'bash.exe', 'bash.exe -c "sleep 600"', NOW),
      ],
      NOW,
    );
    expect([...rows.keys()]).toEqual([23]);
  });
});

describe('readWindowsProcessTable', () => {
  it('asks the shared worker for a snapshot begun after the call', async () => {
    const list = vi.fn(async () => [windowsProcess(30, 1, 'node.exe', 'node a.js', NOW - 5_000)]);
    const rows = await readWindowsProcessTable({ list, now: () => NOW });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ fresh: true });
    expect(rows.get(30)).toMatchObject({ elapsed: 5, command: 'node a.js' });
  });

  it('rejects when the worker fails', async () => {
    const list = vi.fn(async () => {
      throw new Error('The process table worker stopped');
    });
    await expect(readWindowsProcessTable({ list })).rejects.toThrow(/worker stopped/);
  });

  it('rejects when the worker does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const list = vi.fn(() => new Promise<WindowsProcess[]>(() => {}));
    const read = readWindowsProcessTable({ list });
    const outcome = expect(read).rejects.toThrow(/did not answer within 47000 ms/);
    await vi.advanceTimersByTimeAsync(WINDOWS_READ_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    // The worker's start bound, its query bound twice (an earlier query and
    // this one), and a second: the table's own exported bounds.
    expect(WINDOWS_READ_TIMEOUT_MS).toBe(
      WINDOWS_PROCESS_TABLE_START_MS + 2 * WINDOWS_PROCESS_TABLE_QUERY_MS + 1_000,
    );
    expect(WINDOWS_READ_TIMEOUT_MS).toBe(47_000);
  });

  it('does not refuse a read whose worker started slowly behind another query', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // A port scan started the worker, which took its whole start bound and
    // query bound; this fresh read then had its own query.
    const answeredAt = WINDOWS_PROCESS_TABLE_START_MS + 2 * WINDOWS_PROCESS_TABLE_QUERY_MS + 500;
    const list = vi.fn(
      () =>
        new Promise<WindowsProcess[]>((resolve) =>
          setTimeout(
            () => resolve([windowsProcess(30, 1, 'node.exe', 'node a.js', NOW - 5_000)]),
            answeredAt,
          ),
        ),
    );
    const read = readWindowsProcessTable({ list, now: () => NOW });
    await vi.advanceTimersByTimeAsync(answeredAt);
    expect((await read).get(30)).toMatchObject({ elapsed: 5 });
  });

  it("does not refuse a read that waited behind another caller's slow query", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // A port scan's query took 7 s, then this snapshot took a cold worker's 1.9 s.
    const list = vi.fn(
      () =>
        new Promise<WindowsProcess[]>((resolve) =>
          setTimeout(
            () => resolve([windowsProcess(30, 1, 'node.exe', 'node a.js', NOW - 5_000)]),
            8_900,
          ),
        ),
    );
    const read = readWindowsProcessTable({ list, now: () => NOW });
    await vi.advanceTimersByTimeAsync(8_900);
    expect((await read).get(30)).toMatchObject({ elapsed: 5 });
  });

  it('clears its deadline once the worker answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await readWindowsProcessTable({ list: async () => [] });
    expect(vi.getTimerCount()).toBe(0);
  });
});
