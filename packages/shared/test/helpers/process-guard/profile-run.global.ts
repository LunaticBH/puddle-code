import type { TestProject } from 'vitest/node';
import { PROFILE_KEY } from './profile.js';
import { prepareProfile, startRunGuard } from './run-guard.js';

/**
 * Vitest global setup for the CLI and connector projects (see run-guard.ts):
 * on Windows, a temporary directory for the run, a sweep of what still names
 * it once the run ends, and a temporary profile handed to this project's own
 * workers (profile.ts applies it there). This process's profile variables are
 * left alone, so a workspace run's daemon workers never inherit them. Off
 * Windows it does nothing.
 */
export default function setup(project: TestProject): (() => Promise<void>) | undefined {
  const teardown = startRunGuard();
  const directory = process.env.PUDDLE_TEST_RUN_DIR;
  project.provide(
    PROFILE_KEY,
    process.platform === 'win32' && directory ? prepareProfile(directory) : undefined,
  );
  return teardown;
}
