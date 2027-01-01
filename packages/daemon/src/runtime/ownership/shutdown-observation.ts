import { join } from 'node:path';
import { runtimeIdentitySchema, type RuntimeIdentity } from '@puddle/shared';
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
