/**
 * The archive reader's worker tasks (memory and history M6): the chat list,
 * which reads the whole manifest, and the offsets rebuild, which scans a whole
 * chat file. Both load their modules when they first run, as the import task
 * does, so a thread serving other tasks stays small.
 */
import { defineTask } from '../contract.js';
import { archiveListContract, archiveOffsetsContract } from './contracts.js';

export const archiveOffsetsTask = defineTask({
  contract: archiveOffsetsContract,
  run: async (input, context) => {
    const { rebuildOffsets } = await import('../../archive/offsets-rebuild.js');
    return rebuildOffsets(input, { throwIfCancelled: () => context.throwIfCancelled() });
  },
});

export const archiveListTask = defineTask({
  contract: archiveListContract,
  run: async (input) => {
    const { listArchive } = await import('../../archive/list.js');
    return listArchive(input);
  },
});
