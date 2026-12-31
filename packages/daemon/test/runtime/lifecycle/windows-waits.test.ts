import { describe, expect, it } from 'vitest';
import {
  WINDOWS_ENTRY_JOB_MS,
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  WINDOWS_START_STALL_MS,
} from '@puddle/shared/node/platform';
import {
  RUNTIME_READY_WAIT_MS,
  runtimeReadyWaitMs,
  WINDOWS_RUNTIME_START_ANSWER_MS,
} from '../../../src/runtime/lifecycle/windows.js';
import { SUPERVISOR_ANSWER_MS } from '../../../src/supervision/windows/supervisor.js';

/**
 * What the daemon waits for around an owner's start on Windows, against the
 * owner's and the supervisor's own bounds (docs/engineering/host/windows-native.md, decision 8).
 * Starting a programme there was seen to stall for up to 16.2 s. Numbers
 * only: this runs on every OS.
 */
describe('Windows runtime start waits', () => {
  it('keep the 15 s readiness wait off Windows', () => {
    expect(RUNTIME_READY_WAIT_MS).toBe(15_000);
    expect(runtimeReadyWaitMs('linux')).toBe(15_000);
    expect(runtimeReadyWaitMs('darwin')).toBe(15_000);
  });

  it('wait on Windows for an owner whose entry reading and boot read both stalled', () => {
    // A `host_session` owner takes its entry job reading, then reads the boot
    // identity through reg.exe, before it can be adopted.
    expect(runtimeReadyWaitMs('win32')).toBeGreaterThanOrEqual(
      RUNTIME_READY_WAIT_MS + WINDOWS_ENTRY_JOB_MS + WINDOWS_START_STALL_MS,
    );
  });

  it('let a start-runtime be answered behind the supervisor’s cold process table', () => {
    // Each start reads the table once; the first may start its worker.
    const coldRead = WINDOWS_PROCESS_TABLE_START_MS + WINDOWS_PROCESS_TABLE_QUERY_MS;
    expect(WINDOWS_RUNTIME_START_ANSWER_MS).toBeGreaterThanOrEqual(
      coldRead + 4 * WINDOWS_PROCESS_TABLE_QUERY_MS,
    );
    expect(WINDOWS_RUNTIME_START_ANSWER_MS).toBeLessThan(SUPERVISOR_ANSWER_MS);
  });
});
