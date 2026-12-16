/**
 * The import task (memory and history M4): reads the staged export parts and
 * writes the archive, in the worker. Cancellation reaches it as the flag the
 * reader polls before each parsing piece and the store checks at each
 * conversation boundary.
 *
 * The archive writer is imported when the task first runs, not when the
 * thread starts: it reaches the protocol package (`artifactLinkOf`), whose
 * schemas cost about 10 MiB of heap, and a thread serving only other tasks
 * should not pay for them. The bundler keeps the module in the same file and
 * only defers running it.
 */
import { defineTask } from '../contract.js';
import { importContract } from './contracts.js';

export const importTask = defineTask({
  contract: importContract,
  run: async (input, context) => {
    const { defaultImportDeps, runImport } = await import('../../import/run.js');
    return runImport(input, context, defaultImportDeps());
  },
});
