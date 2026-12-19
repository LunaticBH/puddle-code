/**
 * The digest of an agent's continue seed (memory and history M15b, contract
 * C6). Agent-neutral: Claude's seed and the test fake both use it, and the
 * continue operation may recompute it to check a seed it was given. It is
 * SHA-256 over the JSON of the instructions, the files and the edit paths, in
 * that key order, and reads nothing else.
 */
import { createHash } from 'node:crypto';
import type { ContinueSeed } from './adapter.js';

/** The digest of a continue seed's content, so a test can pin it whole. */
export function continueSeedDigest(seed: Omit<ContinueSeed, 'digest'>): string {
  const json = JSON.stringify({
    instructions: seed.instructions,
    files: seed.files.map((file) => ({ path: file.path, text: file.text })),
    editPaths: [...seed.editPaths],
  });
  return `sha256:${createHash('sha256').update(json, 'utf8').digest('hex')}`;
}
