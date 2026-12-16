/**
 * The history index's worker tasks (memory and history M8a). Each loads its
 * module when it first runs, as the import and the list do, so a thread that
 * serves other tasks never loads the index's code, an adapter's projection or
 * the protocol package's schemas. The index stays open between calls and is
 * closed by `history-index-close` or when the thread ends.
 */
import { defineTask } from '../contract.js';
import {
  indexArchiveSourcesContract,
  indexCatchUpContract,
  indexChatSourcesContract,
  indexCloseContract,
  indexOpenContract,
} from './index-contracts.js';

export const indexOpenTask = defineTask({
  contract: indexOpenContract,
  run: async (input) => {
    const { holdIndex } = await import('../../index/hold.js');
    const opened = await holdIndex(input);
    return { state: opened.state, rebuilt: opened.state === 'ready' ? opened.rebuilt : null };
  },
});

export const indexChatSourcesTask = defineTask({
  contract: indexChatSourcesContract,
  run: async (input) => {
    const { recordChatSourcesTask } = await import('../../index/tasks.js');
    return recordChatSourcesTask(input);
  },
});

export const indexArchiveSourcesTask = defineTask({
  contract: indexArchiveSourcesContract,
  run: async (input) => {
    const { recordArchiveSourcesTask } = await import('../../index/tasks.js');
    return recordArchiveSourcesTask(input);
  },
});

export const indexCatchUpTask = defineTask({
  contract: indexCatchUpContract,
  run: async (input, context) => {
    const { catchUp } = await import('../../index/catch-up.js');
    return catchUp(input, context);
  },
});

export const indexCloseTask = defineTask({
  contract: indexCloseContract,
  run: async () => {
    const { closeOpenIndex } = await import('../../index/handle.js');
    return { closed: closeOpenIndex() };
  },
});
