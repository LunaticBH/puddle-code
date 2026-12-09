import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeState, Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';

/**
 * The exact `ps` call a Linux or macOS host receives from the migration
 * preflight. The Windows reader must leave it byte for byte as it is.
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

const { computeMigrationPreflight, readProcessTable } =
  await import('../../../src/sessions/migration/preflight.js');

afterEach(() => {
  calls.length = 0;
});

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
    const preflight = await computeMigrationPreflight(
      { session, owner, state, mcp: [] },
      { platform },
    );
    expect(calls).toEqual([POSIX_PS]);
    expect(preflight).toMatchObject({
      reason: null,
      processes: [{ pid: 101, term: 'agent', command: 'sleep 600', kind: 'process' }],
    });
  });
});
