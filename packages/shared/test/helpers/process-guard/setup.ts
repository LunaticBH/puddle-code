import { afterAll, expect, vi } from 'vitest';
import { report, runTeardowns, teardownsRegistered } from './teardowns.js';

/**
 * Vitest setup file for the CLI and connector projects (see guard.ts): after
 * each test file, run the teardowns its helpers registered, then, on
 * Windows, stop and name whatever a file that registered one still left
 * running below this worker. A file that registered no teardown is not
 * looked at: reading the process table starts a PowerShell worker, and the
 * run guard still finds what names the run's directory once the run ends.
 * Off Windows only the teardowns run.
 *
 * Only the dependency-free teardown registry is loaded up front: a module
 * loaded here is evaluated before the test file's vi.mock calls apply, so it
 * would keep the real node:fs or node:child_process behind the test's back.
 * The Windows sweep is loaded after the file.
 */
const fileStartedAt = Date.now();
const file = expect.getState().testPath ?? 'a test file';

afterAll(async () => {
  // Teardowns wait on real time, whatever a test left installed.
  vi.useRealTimers();
  const registered = teardownsRegistered();
  await runTeardowns();
  if (process.platform !== 'win32' || !registered) return;
  try {
    const { describeProcess, stopStrays } = await import('./guard.js');
    const strays = await stopStrays(fileStartedAt);
    if (strays.length > 0) {
      report(
        `stopped ${strays.length} process(es) ${file} left running:\n` +
          strays.map((entry) => `  ${describeProcess(entry)}`).join('\n'),
      );
    }
  } catch (err) {
    report(`could not look for processes ${file} left: ${(err as Error).message}`);
  }
}, 60_000);
