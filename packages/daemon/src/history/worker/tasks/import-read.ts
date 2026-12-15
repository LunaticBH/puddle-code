/**
 * The import read task (memory and history M3): the streaming export reader,
 * run in the worker, with each offered conversation read back once for its
 * source digest. Cancellation reaches the reader as the flag it polls at
 * conversation boundaries.
 */
import { digestMessages } from '../../archive/digest.js';
import { readExport } from '../../import/reader.js';
import { defineTask } from '../contract.js';
import { IMPORT_READ_LISTED, importReadContract } from './contracts.js';

export const importReadTask = defineTask({
  contract: importReadContract,
  async run(input, context) {
    const conversations: { uuid: string; messages: number; digest: string }[] = [];
    let omitted = 0;
    let offered = 0;
    const report = await readExport(
      { parts: input.parts, spool: input.spool, cancelled: () => context.cancelled },
      {
        async conversation(item) {
          const digest = await digestMessages(item.conversation.messages());
          offered++;
          context.progress({ conversations: offered });
          if (conversations.length < IMPORT_READ_LISTED) {
            conversations.push({
              uuid: item.uuid,
              messages: digest.count,
              digest: digest.digest(),
            });
          } else {
            omitted++;
          }
        },
      },
    );
    return { report, conversations, conversationsOmitted: omitted };
  },
});
