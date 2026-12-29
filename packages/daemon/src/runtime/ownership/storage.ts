import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  RUNTIME_LIMITS,
  runtimeControllerSchema,
  runtimeIdentitySchema,
  type RuntimeControllerRecord,
} from '@puddle/shared';
import {
  atomicPrivateJson,
  initialisePrivateHome,
  privateDirectory,
  readPrivateJson,
} from '@puddle/shared/node';
import { acquireHostClaim } from '../../security/claims.js';
import { initialiseRuntimeMemory } from '../resources/host/bootstrap.js';
import {
  waitOutHostMemoryContention,
  type HostMemoryContentionTiming,
} from '../resources/host/contention.js';

export function runtimeDirectory(home: string, id: string): string {
  runtimeIdentitySchema.shape.runtime_id.parse(id);
  initialisePrivateHome(home);
  const root = join(home, 'runtimes');
  privateDirectory(root);
  const directory = join(root, id);
  privateDirectory(directory);
  return directory;
}

export function readRuntimeJson(file: string): unknown {
  return readPrivateJson(file, RUNTIME_LIMITS.frameBytes);
}

export function readRuntimeController(home: string): RuntimeControllerRecord {
  initialisePrivateHome(home);
  return runtimeControllerSchema.parse(readRuntimeJson(join(home, 'runtime-controller.json')));
}

/**
 * Every product controller start (daemon boot, offline removal and restoration)
 * comes here. A surviving owner may briefly hold the ledger writer during daemon
 * replacement, so a busy ledger is waited out for a bounded time. SQLITE_BUSY
 * (and a rollback journal another writer is removing: seen with no links
 * twice in a row, or on Windows one that could not be opened) can come only
 * from the ledger check, which runs before the controller claim
 * and writes nothing once the ledger is sealed. A first initialisation writes,
 * but under the creation and controller claims with no launch recorded, when no
 * other process can have the ledger open. Another daemon's ownership, invalid
 * metadata and filesystem failures still refuse at once.
 */
export function acquireRuntimeControllerWhenAvailable(
  home: string,
  timing: HostMemoryContentionTiming = {},
) {
  return waitOutHostMemoryContention(
    () => acquireRuntimeController(home),
    'Runtime controller acquisition was cancelled',
    timing,
  );
}

/**
 * Held for the daemon's lifetime; the kernel releases the claim after a crash.
 * This does not wait for a busy ledger: product callers use the waiting form
 * above, and tests may call this only where no owner can be writing.
 */
export function acquireRuntimeController(home: string) {
  initialiseRuntimeMemory(home);
  const claim = acquireHostClaim(home, 'daemon-controller');
  const file = join(home, 'runtime-controller.json');
  try {
    let epoch = 1;
    try {
      epoch = readRuntimeController(home).epoch + 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const record = runtimeControllerSchema.parse({
      format: 1,
      id: randomUUID(),
      epoch,
      active: true,
    });
    atomicPrivateJson(file, record);
    let released = false;
    return {
      record,
      release() {
        if (released) return;
        released = true;
        try {
          atomicPrivateJson(file, { ...record, active: false });
        } finally {
          claim.release();
        }
      },
    };
  } catch (error) {
    claim.release();
    throw error;
  }
}
