import { afterAll, expect, inject, vi } from 'vitest';
import { takeChildrenStarted, trackChildren } from './children.js';
import { applyProfile, PROFILE_KEY } from './profile.js';
import { report, runTeardowns, teardownsRegistered } from './teardowns.js';

/**
 * Vitest setup file for the CLI and connector projects (see guard.ts). On
 * Windows it first points this worker's profile into the run's directory
 * (profile.ts). After each test file it runs the teardowns the file's helpers
 * registered, then, on Windows, stops and names whatever a file that
 * registered one or started a child process (children.ts) still left
 * running below this worker. A file that did neither is not looked at:
 * reading the process table starts a PowerShell worker, and the run guard
 * still finds what names the run's directory once the run ends. Off Windows
 * only the teardowns run.
 *
 * Only dependency-free modules are loaded up front: a module loaded here is
 * evaluated before the test file's vi.mock calls apply, so it would keep the
 * real node:fs or node:child_process behind the test's back. The Windows
 * sweep is loaded after the file.
 */
const profile = inject(PROFILE_KEY);
if (process.platform === 'win32' && profile !== undefined) applyProfile(profile, process.env);
// Off Windows nothing is swept, so nothing is noted.
const tracking = process.platform === 'win32' && trackChildren();
// What started before this file (an earlier file's late child) is not its own.
if (tracking) takeChildrenStarted();
const fileStartedAt = Date.now();
const file = expect.getState().testPath ?? 'a test file';

afterAll(async () => {
  // Teardowns wait on real time, whatever a test left installed.
  vi.useRealTimers();
  const registered = teardownsRegistered();
  await runTeardowns();
  const startedChild = tracking && takeChildrenStarted();
  if (process.platform !== 'win32' || !(registered || startedChild)) return;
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
