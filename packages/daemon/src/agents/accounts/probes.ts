import { resolve } from 'node:path';

/**
 * Agent processes Puddle itself starts in an account's config directory, such
 * as a login check, a usage probe or a connectors listing, counted per
 * directory while they run. A running agent can rewrite its account files, so
 * shared config treats an account with a probe in flight as busy, as it does
 * one with a live session (SPEC §5, "Pre-launch apply").
 */
const running = new Map<string, number>();

/**
 * Runs `probe`, which starts an agent process in `configDir`, and counts it as
 * in flight until it settles. The count rises before `probe` is called, so an
 * apply that reads it later in the same tick already sees the process. Callers
 * settle only once the process has exited, as `execFile` does.
 */
export async function withAccountProbe<T>(configDir: string, probe: () => Promise<T>): Promise<T> {
  const key = resolve(configDir);
  running.set(key, (running.get(key) ?? 0) + 1);
  try {
    return await probe();
  } finally {
    const left = (running.get(key) ?? 1) - 1;
    if (left > 0) running.set(key, left);
    else running.delete(key);
  }
}

/** Whether Puddle has an agent process of its own running in `configDir`. */
export function accountProbeRunning(configDir: string): boolean {
  return running.has(resolve(configDir));
}
