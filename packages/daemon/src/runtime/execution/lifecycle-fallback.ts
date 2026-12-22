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
