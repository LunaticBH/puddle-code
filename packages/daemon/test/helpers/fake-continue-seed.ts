/**
 * The deterministic fake agent's continue seed (memory and history M15b), for
 * the continue routes and service tests of M16b, M16c and M16d. The fake has
 * no `chatProjectSeed`, so its chat folders have no `.claude/`: its seed holds
 * only `history/CONTINUE.md`, which the builder writes into the `history/`
 * folder it makes. The markers let a test find the text in the folder.
 */
import type { ContinueSeed } from '../../src/agents/adapter.js';
import { continueSeedDigest } from '../../src/agents/continue-seed.js';

/** A seed with the same shape and a given body, its digest computed, for refusal tests. */
export function fakeContinueSeed(body: Omit<ContinueSeed, 'digest'>): ContinueSeed {
  return { ...body, digest: continueSeedDigest(body) };
}

const FILES = Object.freeze([
  Object.freeze({ path: 'history/CONTINUE.md', text: 'FAKE-CONTINUE-GUIDE\n' }),
]);
const BODY = {
  instructions: '# Continued chat\n\nFAKE-CONTINUE-INSTRUCTIONS\n',
  files: FILES,
  editPaths: Object.freeze(['HANDOFF.md']),
};

/** The fake agent's continue seed: fixed text with markers, one file the builder can write without `.claude/`. */
export const FAKE_CONTINUE_SEED: ContinueSeed = Object.freeze({
  ...BODY,
  digest: continueSeedDigest(BODY),
});
