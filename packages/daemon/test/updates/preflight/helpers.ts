import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import {
  hostReleaseCapabilities,
  type HostReleaseCapabilities,
  type HostStageReceipt,
} from '@puddle/shared';
import { atomicPrivateJson, digest } from '@puddle/shared/node';
import { HostUpdateOperations } from '../../../src/updates/operations/store.js';
import { DATABASE_SCHEMA_VERSION } from '../../../src/db/migrations/index.js';
import { FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import { writeForkCapabilities } from '../../helpers/db/release.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
export function candidateFixture(
  component: 'daemon' | 'runtime' = 'daemon',
  capabilities: HostReleaseCapabilities = hostReleaseCapabilities('0.4.0', DATABASE_SCHEMA_VERSION),
  /**
   * The candidate's FORK_CAPABILITIES.json pair. By default a daemon candidate
   * that states a database ceiling states the pair (that ceiling, this build's
   * fork ceiling). Null writes none: a pre-merge or official candidate.
   */
  fork?: { upstream: number; fork: number } | null,
) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-preflight-'));
  homes.push(home);
  const store = new HostUpdateOperations(home);
  const root = join(home, 'bin/versions', `${capabilities.version}~ABC123`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const record = {
    format: 1 as const,
    component,
    generation: `${capabilities.version}~ABC123`,
    version: capabilities.version,
    protocol: component === 'daemon' ? capabilities.application : capabilities.runtime,
    archive_sha256: digest('verified fixture archive'),
    tree_sha256: digest('fixture tree'),
    checksum_verified: true,
  };
  const stage: HostStageReceipt = { record, digest: digest(`${JSON.stringify(record)}\n`) };
  atomicPrivateJson(join(root, '.puddle-stage.json'), record);
  writeFileSync(join(root, 'HOST_CAPABILITIES.json'), JSON.stringify(capabilities));
  const pair =
    fork !== undefined
      ? fork
      : component === 'daemon' && capabilities.database_schema_version !== undefined
        ? { upstream: capabilities.database_schema_version, fork: FORK_SCHEMA_VERSION }
        : null;
  if (pair !== null) writeForkCapabilities(root, capabilities.version, pair);
  let operation = store.begin([{ component, version: capabilities.version }]).operation;
  operation = store.staged(operation, stage);
  return { home, root, store, operation, stage, capabilities };
}
