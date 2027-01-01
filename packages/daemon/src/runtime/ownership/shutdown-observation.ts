import { join } from 'node:path';
import { runtimeIdentitySchema, runtimeLaunchSchema, type RuntimeIdentity } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { z } from 'zod';
import { readRuntimeJson } from './storage.js';

const shutdownObservation = z.strictObject({
  format: z.literal(1),
  identity: runtimeIdentitySchema,
  segment_id: z.uuid(),
});

export function recordSignalShutdown(
  directory: string,
  identity: RuntimeIdentity,
  segmentId: string,
): void {
  atomicPrivateJson(
    join(directory, 'signal-shutdown.json'),
    { format: 1, identity, segment_id: segmentId },
    { syncDirectory: true },
  );
}

export function readSignalShutdownSegment(
  directory: string,
  expected: RuntimeIdentity,
): string | null {
  try {
    const { identity, segment_id } = shutdownObservation.parse(
      readRuntimeJson(join(directory, 'signal-shutdown.json')),
    );
    if (
      (Object.keys(expected) as (keyof RuntimeIdentity)[]).every(
        (key) => identity[key] === expected[key],
      )
    )
      return segment_id;
  } catch {
    // A missing, incomplete or unrelated record cannot prove a shutdown.
  }
  return null;
}

/**
 * Whether the runtime in `directory` stopped for a signal with its evidence
 * written during the kernel boot `bootId` (account switching K26.17): the
 * service manager is ending it for a shutdown or a restart that has not yet
 * happened. Its chat's limit stays open for the decision after the reboot, so
 * nothing may act on that limit before then, and its shells' exits are not the
 * owner's use. A host that reads no boot id counts any such evidence. A
 * missing or unreadable launch or record proves nothing.
 */
export function signalShutdownThisBoot(directory: string, bootId: string | null): boolean {
  try {
    const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
    if (!launch.boot_id || (bootId && launch.boot_id !== bootId)) return false;
    return readSignalShutdownSegment(directory, launch.identity) !== null;
  } catch {
    return false;
  }
}

/**
 * The kernel boot id an owner launched under, or null when its launch record
 * is missing, unreadable or names none (account switching K26.6). A boot id
 * other than the host's is evidence that the owner's processes ended.
 */
export function launchBootId(directory: string): string | null {
  try {
    return (
      runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json'))).boot_id ?? null
    );
  } catch {
    return null;
  }
}
