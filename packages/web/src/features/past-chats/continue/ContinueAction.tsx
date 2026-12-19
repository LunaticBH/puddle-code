import { useState } from 'react';
import type { HistoryArchiveHeader } from '@puddle/shared';
import { textAction } from '../../../components/ui/recipes';
import { useAccounts, useAgents } from '../../../lib/queries/queries';
import { usePastChatsOffered } from '../archive/use-availability';
import { continueAccounts } from './availability';
import { ContinueDialog } from './ContinueDialog';
import { TEXT } from './continue-text';

const NO_FOCUS_REFETCH = { refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

/**
 * "Continue this chat" in an archived chat's header (D1). Shows only on a
 * host that offers it, on a local or SSH transport, with an account whose
 * agent can continue a chat. No continue route is asked to decide it.
 */
export function ContinueAction({
  header,
  profileId,
  uuid,
}: {
  header: HistoryArchiveHeader;
  profileId: string;
  uuid: string;
}) {
  const offered = usePastChatsOffered();
  if (!offered.continue) return null;
  return <OfferedAction header={header} profileId={profileId} uuid={uuid} />;
}

function OfferedAction({
  header,
  profileId,
  uuid,
}: {
  header: HistoryArchiveHeader;
  profileId: string;
  uuid: string;
}) {
  const accounts = useAccounts(profileId, NO_FOCUS_REFETCH);
  const agents = useAgents({ cached: true });
  const [open, setOpen] = useState(false);
  if (!accounts.data || !agents.data) return null;
  const choices = continueAccounts(accounts.data, agents.data);
  if (choices.length === 0) return null;
  return (
    <>
      <button
        type="button"
        data-continue-action=""
        className={textAction}
        onClick={() => setOpen(true)}
      >
        {TEXT.action}
      </button>
      <ContinueDialog
        profileId={profileId}
        uuid={uuid}
        header={header}
        choices={choices}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
