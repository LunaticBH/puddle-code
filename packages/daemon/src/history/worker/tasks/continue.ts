/**
 * The continue builder's worker tasks (memory and history M15a), and the
 * manifest record after a continue's commit point (M16c). Each loads
 * its modules when they first run, as the archive tasks do, so a thread
 * serving other tasks stays small.
 */
import { defineTask } from '../contract.js';
import {
  continueBuildContract,
  continueEstimateContract,
  continueRecordContract,
} from './continue-contracts.js';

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

export const continueRecordTask = defineTask({
  contract: continueRecordContract,
  run: async (input) => {
    const { recordContinue } = await import('../../continue/record.js');
    return recordContinue(input);
  },
});
