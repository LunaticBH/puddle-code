import { writeRouteFile } from '../../history/route-file.js';
import type { LifecycleUnavailableReason } from '../../agents/adapter.js';

/**
 * The first lifecycle fallback of an agent runtime (peer agents X36, roadmap
 * section 5): `runtimes/<runtime id>/lifecycle-fallback.json`, owner-only,
 * written once with the reason and the time the owner first lost exact
 * lifecycle delivery. It is host storage read by people and acceptance runs,
 * never a wire shape and never part of the published runtime state. The
 * content is exactly `JSON.stringify(record) + '\n'`.
 */
export const LIFECYCLE_FALLBACK_FILE = 'lifecycle-fallback.json';
export const LIFECYCLE_FALLBACK_TEMPORARY = 'lifecycle-fallback.json.tmp';

/**
 * How long an agent must outlive its terminal's lost bridge connection before
 * `client_closed` is written (X36 review). An ordinary exit closes the
 * connection first and the owner closes the agent once it has seen the PTY
 * exit, which on Windows can follow a console teardown, so the grace is
 * generous. A mid-session loss is still recorded, with the time of the loss.
 */
export const LIFECYCLE_CLIENT_CLOSED_GRACE_MS = 10_000;

export interface LifecycleFallbackRecord {
  version: 1;
  reason: LifecycleUnavailableReason;
  at: string;
}

/**
 * Writes the record through the route files' private writer: private folders
 * checked first, a fixed temporary file and a rename, never a new folder. It
 * never throws: a failed write loses only this diagnostic.
 */
export async function writeLifecycleFallback(
  home: string,
  runtimeId: string,
  reason: LifecycleUnavailableReason,
  at: Date,
): Promise<'written' | 'stale' | 'failed'> {
  const record: LifecycleFallbackRecord = { version: 1, reason, at: at.toISOString() };
  return writeRouteFile(home, runtimeId, LIFECYCLE_FALLBACK_FILE, record, { current: () => true });
}
