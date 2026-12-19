import { createHash } from 'node:crypto';
import type { MemoryPlaceKind } from '../agents/adapter.js';

/**
 * The opaque id of one memory place (memory and history M18a): the first 22
 * base64url characters (132 bits) of a SHA-256 over the profile, agent, kind,
 * account and key. It holds no path and nothing that turns back into one.
 * The daemon never stores an id: each request computes the places again and
 * accepts an id only when it equals one of them. The key is in the hash, so
 * an id from before a repository moved names nothing afterwards.
 */
export function memoryPlaceId(
  profileId: string,
  agentType: string,
  kind: MemoryPlaceKind,
  accountId: number | null,
  key: string,
): string {
  return createHash('sha256')
    .update(
      [
        'puddle-memory-place-1',
        profileId,
        agentType,
        kind,
        accountId === null ? '' : String(accountId),
        key,
      ].join('\0'),
    )
    .digest('base64url')
    .slice(0, 22);
}
