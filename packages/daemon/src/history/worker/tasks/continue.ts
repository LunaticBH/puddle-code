/**
 * The continue builder's worker tasks (memory and history M15a). Both load
 * their modules when they first run, as the archive tasks do, so a thread
 * serving other tasks stays small.
 */
import { defineTask } from '../contract.js';
import { continueBuildContract, continueEstimateContract } from './continue-contracts.js';

export const continueBuildTask = defineTask({
  contract: continueBuildContract,
  run: async (input, context) => {
    const { buildContinue } = await import('../../continue/builder.js');
    return buildContinue(input, {
      cancelled: () => context.cancelled,
      progress: (value) => context.progress(value),
    });
  },
});

export const continueEstimateTask = defineTask({
  contract: continueEstimateContract,
  run: async (input, context) => {
    const { estimateContinue } = await import('../../continue/estimate.js');
    return estimateContinue(input, { cancelled: () => context.cancelled });
  },
});
