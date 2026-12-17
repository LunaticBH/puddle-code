/**
 * The history index's worker tasks (memory and history M8a, M9a and M9b). Each loads its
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
  indexLookupContract,
  indexOpenContract,
  indexSearchContract,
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

export const indexSearchTask = defineTask({
  contract: indexSearchContract,
  run: async (input, context) => {
    const { searchIndex } = await import('../../index/search.js');
    const found = await searchIndex(input, context);
    return {
      conversations: found.conversations.map(({ source, hits }) => ({
        source: {
          kind: source.kind,
          key: source.key,
          agent: source.agent,
          ref: source.ref,
          title: source.title,
          updated: source.updated,
        },
        hits: hits.map((hit) => ({
          role: hit.role,
          at: hit.at,
          snippet: hit.text,
          marks: hit.marks,
          target: hit.target,
        })),
      })),
      counts: found.counts,
      cut: found.cut,
      partial: found.partial,
      reset: found.reset,
    };
  },
});

export const indexLookupTask = defineTask({
  contract: indexLookupContract,
  run: async (input, context) => {
    const { lookupRecord } = await import('../../index/lookup.js');
    return lookupRecord(input, context);
  },
});

export const indexCloseTask = defineTask({
  contract: indexCloseContract,
  run: async () => {
    const { closeOpenIndex } = await import('../../index/handle.js');
    return { closed: closeOpenIndex() };
  },
});
