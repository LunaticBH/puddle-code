import type { CopyHooks } from './copy.js';

/** One committed step of an open: the bridge, or one migration of either track. */
export type OpenStep =
  | { track: 'bridge'; version: number }
  | { track: 'upstream'; version: number; name: string }
  | { track: 'fork'; version: number; name: string };

/**
 * Tests only (test/db/fork/interruptions.test.ts and kept-copy.test.ts): points
 * where a test stops an open, as a crash would. Product code passes none.
 */
export interface OpenStepHooks extends CopyHooks {
  /** Inside the step's transaction, after its writes. A throw rolls the step back. */
  inside?(step: OpenStep): void;
  /** After the step's commit. A throw ends the open there. */
  after?(step: OpenStep): void;
}
