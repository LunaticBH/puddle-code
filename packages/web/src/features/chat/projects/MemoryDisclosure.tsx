import { useState } from 'react';
import type { Account } from '@puddle/shared';
import { Disclosure } from '../../../components/ui/disclosure';
import { MemoryView } from '../../project-memory/MemoryView';
import { MEMORY_LINES } from '../../project-memory/memory-text';

/**
 * The chat project home's "Memory" disclosure (memory and history M18b), a
 * thin wrapper over the shared memory view. Closed on every mount, and while
 * closed the view reads nothing. Collapsing keeps the view mounted, so an open
 * file and its text survive. The summary's click sets the state itself, so
 * the reading line is in the frame of the click: the native `toggle` event
 * comes a task later and only confirms the final state.
 */
export function MemoryDisclosure({
  projectId,
  accounts,
}: {
  projectId: string;
  accounts: readonly Pick<Account, 'id' | 'label'>[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      summary={MEMORY_LINES.summary}
      summaryClassName="text-sm"
      data-memory-disclosure={projectId}
      onClick={(event) => {
        const summary = (event.target as Element).closest('summary');
        if (summary?.parentElement === event.currentTarget) setOpen(!event.currentTarget.open);
      }}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <MemoryView projectId={projectId} accounts={accounts} active={open} />
    </Disclosure>
  );
}
