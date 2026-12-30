import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeState, Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import type { FastProcessTable } from '../../../src/sessions/migration/fast-processes.js';

/**
 * The exact `ps` call a Linux or macOS host receives from the migration
 * preflight. The Windows reader must leave it byte for byte as it is, and
 * Windows must read the fast process table instead of running `ps`, and
 * the shared WMI query only when the fast table cannot be trusted.
 */

const calls: Array<{ file: string; args: readonly string[]; options: unknown }> = [];

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: vi.fn(
      (
        file: string,
        args: readonly string[],
        options: unknown,
        callback: (error: Error | null, stdout: string) => void,
      ) => {
        calls.push({ file, args, options });
        callback(null, '  100     1       01:05 sh -i\n  101   100       00:30 sleep 600\n');
      },
    ),
  };
});

const listWindowsProcesses = vi.fn(async (_options?: { fresh?: boolean }) => [
  {
    pid: 100,
    ppid: 4,
    name: 'node.exe',
    command: 'node',
    commandLine: 'node.exe',
    createdAtMs: Date.now() - 60_000,
  },
  {
    pid: 101,
    ppid: 100,
    name: 'ping.exe',
    command: 'ping',
    commandLine: 'ping.exe -t localhost',
    createdAtMs: Date.now() - 30_000,
  },
]);

vi.mock('@puddle/shared/node/platform', async (original) => ({
  ...(await original<typeof import('@puddle/shared/node/platform')>()),
  listWindowsProcesses,
}));

/** The order in which the Windows reader asked its sources. */
const asked: string[] = [];

// The daemon's own ConPTY helper, standing in: this file's pids are made up,
// and must never be looked up on the real host.
const readSharedTerminalConsoles = vi.fn(async (roots: readonly number[]) => {
  asked.push('consoles');
  return new Map(roots.map((root) => [root, []]));
});

// Its fast table, standing in the same way: the WMI rows above, whole.
const readSharedFastProcesses = vi.fn(async (): Promise<FastProcessTable | null> => {
  asked.push('fast');
  return { processes: await listWindowsProcesses(), unread: 0 };
});
const prepareSharedFastProcesses = vi.fn(() => {
  asked.push('prepare');
});

vi.mock('../../../src/sessions/migration/fast-processes.js', async (original) => ({
  ...(await original<typeof import('../../../src/sessions/migration/fast-processes.js')>()),
  readSharedFastProcesses,
  prepareSharedFastProcesses,
}));

vi.mock('../../../src/sessions/migration/windows-consoles.js', async (original) => ({
  ...(await original<typeof import('../../../src/sessions/migration/windows-consoles.js')>()),
  readSharedTerminalConsoles,
}));

const { computeMigrationPreflight, readProcessTable } =
  await import('../../../src/sessions/migration/preflight.js');

afterEach(() => {
  calls.length = 0;
  asked.length = 0;
  listWindowsProcesses.mockClear();
  readSharedTerminalConsoles.mockClear();
  readSharedFastProcesses.mockClear();
  prepareSharedFastProcesses.mockClear();
});

function input() {
  const session = {
    id: 'session',
    kind: 'agent',
    status: 'waiting_input',
    account_id: 1,
    agent_session_ref: 'ref',
    worktree_path: '/work',
  } as Session;
  const owner = {
    runtime_id: 'runtime',
    incarnation: 'incarnation',
    launch_id: 'launch',
    active_session_id: 'session',
    active_segment_id: 'segment',
  } as RuntimeBinding;
  const state = {
    state: 'running',
    identity: { runtime_id: 'runtime' },
    binding: { session_id: 'session', segment_id: 'segment' },
    terminals: [{ term: 'agent', generation: 'g', pid: 100, exit_code: null }],
  } as unknown as RuntimeState;
  return { session, owner, state, mcp: [] };
}

const POSIX_PS = {
  file: 'ps',
  args: ['-ww', '-axo', 'pid=,ppid=,etime=,args='],
  options: { encoding: 'utf8', timeout: 2000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
};

describe('the POSIX process table of the migration preflight', () => {
  it('runs one bounded ps call with unchanged arguments', async () => {
    const table = await readProcessTable();
    expect(calls).toEqual([POSIX_PS]);
    expect(table.get(101)).toEqual({ pid: 101, parent: 100, elapsed: 30, command: 'sleep 600' });
  });

  it.each(['linux', 'darwin'] as const)('is the default reader on %s', async (platform) => {
    const preflight = await computeMigrationPreflight(input(), { platform });
    expect(calls).toEqual([POSIX_PS]);
    expect(listWindowsProcesses).not.toHaveBeenCalled();
    // No console and no fast table is read off Windows.
    expect(readSharedTerminalConsoles).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    expect(preflight).toMatchObject({
      reason: null,
      processes: [{ pid: 101, term: 'agent', command: 'sleep 600', kind: 'process' }],
    });
  });
});

describe('the default reader on win32', () => {
  it('reads each live terminal’s console, then the fast table, and runs neither ps nor the WMI query', async () => {
    const before = Date.now();
    const preflight = await computeMigrationPreflight(input(), { platform: 'win32' });
    expect(readSharedTerminalConsoles).toHaveBeenCalledTimes(1);
    const [roots, notAfterMs] = readSharedTerminalConsoles.mock.calls[0]! as unknown as [
      number[],
      number,
    ];
    expect(roots).toEqual([100]);
    expect(notAfterMs).toBeGreaterThanOrEqual(before);
    expect(calls).toEqual([]);
    // The fast table's own stand-in reads the rows above once; the WMI query is never asked.
    expect(asked).toEqual(['prepare', 'consoles', 'fast']);
    expect(listWindowsProcesses).toHaveBeenCalledTimes(1);
    expect(listWindowsProcesses).toHaveBeenCalledWith();
    expect(preflight).toMatchObject({
      reason: null,
      processes: [{ pid: 101, term: 'agent', command: 'ping -t localhost', kind: 'process' }],
    });
  });

  it('reads one fresh snapshot of the WMI query when the fast table cannot be read', async () => {
    readSharedFastProcesses.mockImplementationOnce(async () => {
      asked.push('fast');
      return null;
    });
    const preflight = await computeMigrationPreflight(input(), { platform: 'win32' });
    expect(asked).toEqual(['prepare', 'consoles', 'fast']);
    expect(calls).toEqual([]);
    expect(listWindowsProcesses).toHaveBeenCalledTimes(1);
    expect(listWindowsProcesses).toHaveBeenCalledWith({ fresh: true });
    expect(preflight).toMatchObject({
      reason: null,
      processes: [{ pid: 101, term: 'agent', command: 'ping -t localhost', kind: 'process' }],
    });
  });

  it('asks no console when the table is given, so a made-up pid is never looked up', async () => {
    await computeMigrationPreflight(input(), {
      platform: 'win32',
      readProcesses: async () => new Map(),
    });
    expect(readSharedTerminalConsoles).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });
});
