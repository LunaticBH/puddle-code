import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { forkReleaseCapabilitiesSchema, type ForkReleaseCapabilities } from '@puddle/shared';
import { BUILD_DATABASE_SCHEMA } from '../../../src/db/fork/compare.js';

/**
 * FORK_CAPABILITIES.json for a fixture release (docs/roadmap/upstream-merge.md
 * 1.6). Merged readers require it for any daemon candidate once the fork
 * counter is above 0, as it is on every database this build has opened.
 */
export function forkCapabilities(
  version: string,
  database: { upstream: number; fork: number } = BUILD_DATABASE_SCHEMA,
): ForkReleaseCapabilities {
  return forkReleaseCapabilitiesSchema.parse({
    format: 1,
    version,
    database: { upstream: database.upstream, fork: database.fork },
  });
}

export function writeForkCapabilities(
  root: string,
  version: string,
  database?: { upstream: number; fork: number },
): void {
  writeFileSync(
    join(root, 'FORK_CAPABILITIES.json'),
    JSON.stringify(forkCapabilities(version, database)),
  );
}
