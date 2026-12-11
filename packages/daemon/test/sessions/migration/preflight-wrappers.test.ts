import { describe, expect, it } from 'vitest';
import { migrationPreflightSchema, type RuntimeState, type Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import {
  computeMigrationPreflight,
  MigrationPreflights,
  type ProcessRow,
} from '../../../src/sessions/migration/preflight.js';

/**
 * K15: the "Continue on <account>?" dialog listed Claude Code's Bash wrapper,
 * the forks it made of itself and the real command as three rows that read
 * alike. The agent's own predicate names the wrapper rows. A wrapper whose
 * command is listed below it is left out, and a chain of wrappers alone shows
 * once. The fingerprint still binds every row, and nothing new is read.
 */

const SESSION = '11111111-1111-4111-8111-111111111111';
const RUNTIME = '22222222-2222-4222-8222-222222222222';
const SEGMENT = '33333333-3333-4333-8333-333333333333';
const GENERATION = '44444444-4444-4444-8444-444444444444';

const WRAP = (n: number) =>
  `/bin/bash -c -l source /home/dev/.claude/shell-snapshots/snapshot-bash-1765-ab.sh && eval 'job ${n}'`;
const wrapper = (command: string) => command.startsWith('/bin/bash -c -l source ');

const session = {
  id: SESSION,
  kind: 'agent',
  status: 'running',
  account_id: 1,
  agent_type: 'claude-code',
  agent_session_ref: 'ref',
  worktree_path: '/work/tree',
} as Session;
const owner = {
  runtime_id: RUNTIME,
  incarnation: 'incarnation',
  launch_id: 'launch',
  active_session_id: SESSION,
  active_segment_id: SEGMENT,
} as RuntimeBinding;
// Presentation consumes these fields; complete state validation belongs to runtime IPC.
const state = {
  state: 'running',
  identity: { runtime_id: RUNTIME },
  binding: { session_id: SESSION, segment_id: SEGMENT },
  terminals: [{ term: 'agent', generation: GENERATION, pid: 100, exit_code: null }],
} as unknown as RuntimeState;

const rows: ProcessRow[] = [
  { pid: 1, parent: 0, elapsed: 9999, command: '/sbin/init' },
  { pid: 100, parent: 1, elapsed: 900, command: 'claude --resume ref' },
  // The observed shape: the wrapper, a fork of it, then the command.
  { pid: 110, parent: 100, elapsed: 40, command: WRAP(1) },
  { pid: 111, parent: 110, elapsed: 40, command: WRAP(1) },
  { pid: 112, parent: 111, elapsed: 40, command: 'node -e setTimeout(()=>{},40000)' },
  // A wrapper whose command has not started yet, with one fork of itself.
  { pid: 120, parent: 100, elapsed: 0, command: WRAP(2) },
  { pid: 121, parent: 120, elapsed: 0, command: WRAP(2) },
  // A wrapper below an ordinary process is that process's own child.
  { pid: 130, parent: 100, elapsed: 700, command: 'npm run dev' },
  { pid: 131, parent: 130, elapsed: 700, command: WRAP(3) },
];
const table = new Map(rows.map((row) => [row.pid, row]));

async function compute(withWrapper: boolean) {
  const value = await computeMigrationPreflight(
    { session, owner, state, mcp: [], ...(withWrapper ? { wrapper } : {}) },
    { platform: 'linux', readProcesses: async () => table },
  );
  return migrationPreflightSchema.parse(value);
}

describe('agent shell wrappers in the migration preflight (K15)', () => {
  it('lists each command once: wrappers with a command below them and forks of a wrapper go', async () => {
    const preflight = await compute(true);
    expect(preflight.processes?.map((entry) => entry.pid)).toEqual([112, 120, 130, 131]);
    expect(preflight.omitted).toBe(0);
  });

  it('lists every row as before without the agent predicate', async () => {
    const preflight = await compute(false);
    expect(preflight.processes?.map((entry) => entry.pid)).toEqual([
      110, 111, 112, 120, 121, 130, 131,
    ]);
  });

  it('keeps the fingerprint: the stop review still binds every row', async () => {
    expect((await compute(true)).fingerprint).toBe((await compute(false)).fingerprint);
  });

  it("takes the predicate from the session's adapter", async () => {
    let asked = 0;
    const preflights = new MigrationPreflights(
      {
        sessions: { get: () => session },
        accounts: { get: () => ({ id: 1 }) },
        adapters: {
          get: () => ({
            shellWrapper: (command: string) => {
              asked += 1;
              return wrapper(command);
            },
          }),
        },
        runtimes: { ownerOf: () => owner },
        runtimeControls: { inspect: async () => state },
      } as unknown as ConstructorParameters<typeof MigrationPreflights>[0],
      { platform: 'linux', readProcesses: async () => table },
    );
    const preflight = await preflights.review(SESSION, state);
    expect(preflight.processes?.map((entry) => entry.pid)).toEqual([112, 120, 130, 131]);
    expect(asked).toBeGreaterThan(0);
  });
});
