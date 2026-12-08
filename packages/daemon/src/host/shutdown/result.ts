import { hostShutdownServicesResultSchema, type HostShutdownServicesResult } from '@puddle/shared';
import type { ShutdownJournal, WindowsShutdownJournal } from './journal.js';

type Result = HostShutdownServicesResult;

/** The helper's bounded private output. Unset fields are the most cautious values. */
export function servicesResult(
  attempt: string,
  supervisor: Result['supervisor'],
  fields: Partial<Result>,
): Result {
  return hostShutdownServicesResultSchema.parse({
    attempt_id: attempt,
    refusal: null,
    supervisor,
    journal: 'absent',
    actions: [],
    connector: 'unknown',
    daemon: 'unknown',
    ...fields,
  });
}

export const journalActions = (journal: ShutdownJournal | WindowsShutdownJournal) =>
  journal.actions.map(({ action, state }) => ({ name: action, state }));
