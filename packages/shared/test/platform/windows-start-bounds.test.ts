import { describe, expect, it } from 'vitest';
import {
  startWindowsSupervisor,
  WINDOWS_DAEMON_READY_MS,
  WINDOWS_ENTRY_JOB_ANSWER_MS,
  WINDOWS_ENTRY_JOB_MS,
  WINDOWS_ENTRY_JOB_START_MS,
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  WINDOWS_START_STALL_MS,
  WINDOWS_SUPERVISOR_WAIT_MS,
} from '../../src/node/platform.js';
import { WINDOWS_BOOT_QUERY_MS } from '../../src/node/installation/boot.js';
import { WINDOWS_ACL_COMMAND_MS } from '../../src/node/windows-acl.js';
import type { SupervisorAnswer } from '../../src/node/windows-supervision.js';

/**
 * Bounds on starting a programme on Windows (docs/engineering/host/windows-native.md, decision 8).
 * Starting any programme was seen to stall for up to 16.2 s (the ConPTY
 * helper up to 9.0 s) on a Windows 11 machine, so every bound on a start
 * must cover that, and whatever waits for a process must wait longer than
 * that process's own bounds. These pin the relations, so a later change to
 * one number fails here. Stand-ins only: this runs on every OS.
 */

/** The longest starts measured, in ms: PowerShell's first output and the helper's `job` verb. */
const MEASURED_STALL_MS = 16_194;
const MEASURED_HELPER_MS = 9_016;

describe('Windows start-up bounds', () => {
  it('allow every measured stall, with margin', () => {
    expect(WINDOWS_START_STALL_MS).toBeGreaterThanOrEqual(1.5 * MEASURED_STALL_MS);
    expect(WINDOWS_PROCESS_TABLE_START_MS).toBe(WINDOWS_START_STALL_MS);
    expect(WINDOWS_ENTRY_JOB_START_MS).toBeGreaterThanOrEqual(3 * MEASURED_HELPER_MS);
    expect(WINDOWS_ENTRY_JOB_MS).toBe(WINDOWS_ENTRY_JOB_START_MS + WINDOWS_ENTRY_JOB_ANSWER_MS);
  });

  it('let the private home check, the install and an owner’s boot read survive a stalled start', () => {
    // icacls and whoami (the private home check, an install, the task
    // registration) and reg.exe (a runtime owner's boot identity) fail their
    // operation when their bound fires.
    expect(WINDOWS_ACL_COMMAND_MS).toBeGreaterThanOrEqual(WINDOWS_START_STALL_MS);
    expect(WINDOWS_BOOT_QUERY_MS).toBeGreaterThanOrEqual(WINDOWS_START_STALL_MS);
  });

  it('let the launcher wait out a supervisor that takes its whole entry reading', () => {
    // The supervisor listens only once it has its entry reading, and its own
    // start and private home check may stall as well.
    expect(WINDOWS_SUPERVISOR_WAIT_MS).toBeGreaterThan(
      WINDOWS_ENTRY_JOB_MS + WINDOWS_START_STALL_MS,
    );
    expect(WINDOWS_SUPERVISOR_WAIT_MS).toBe(WINDOWS_ENTRY_JOB_MS + 2 * WINDOWS_START_STALL_MS);
  });

  it('let the daemon come up behind a supervisor whose helper and table started slowly', () => {
    // The supervisor's ready step (the helper's start and answer, the table's
    // start and query), then the daemon's own start and its home check.
    const readyStep =
      WINDOWS_ENTRY_JOB_START_MS +
      WINDOWS_ENTRY_JOB_ANSWER_MS +
      WINDOWS_PROCESS_TABLE_START_MS +
      WINDOWS_PROCESS_TABLE_QUERY_MS;
    expect(WINDOWS_DAEMON_READY_MS).toBeGreaterThan(readyStep + 2 * MEASURED_STALL_MS);
  });

  it('waits, by default, for a supervisor slowed by its whole entry reading', async () => {
    let clock = 0;
    // The supervisor's pipe answers only after its process started (one
    // stalled start) and its entry reading gave up: everything but margin.
    const upAt = WINDOWS_START_STALL_MS + WINDOWS_ENTRY_JOB_MS;
    const proven: SupervisorAnswer = {
      kind: 'proven',
      reply: { t: 'supervisor' } as never,
    };
    const created: string[] = [];
    const outcome = await startWindowsSupervisor('C:\\Users\\a\\.puddle', {
      marker: 'detached',
      env: {},
      workingDirectory: 'C:\\Users\\a',
      request: async () => (clock >= upAt ? proven : { kind: 'absent' }),
      createProcess: async (commandLine) => {
        created.push(commandLine);
        return 4242;
      },
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(outcome).toBe('process');
    expect(created).toHaveLength(1);
    expect(clock).toBeGreaterThanOrEqual(upAt);
  });
});
