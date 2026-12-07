import { startRunGuard } from './run-guard.js';

/**
 * Vitest global setup for the CLI and connector projects (see run-guard.ts):
 * on Windows, a temporary directory and a temporary profile for the run, and
 * a sweep of what still names the directory once it ends. Off Windows it
 * does nothing.
 */
export default function setup(): (() => Promise<void>) | undefined {
  return startRunGuard({ profile: true });
}
