import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@puddle/shared';
import { usePassiveSessionsSelect } from '../../lib/queries/queries';
import { toastError } from '../../lib/transport/errors';
import { useSessionTitleRenderer } from '../profile/use-session-title';
import { handBackPeer } from '../peers/peer-api';
import { takeoverLine } from '../peers/peer-view';

/**
 * The muted line above a peer chat's input (peer agents X22, roadmap 3.15):
 * another chat is using it, and what typing does. Once the owner took it
 * over, the line says so with a text action to hand it back (fork 116). Only a
 * chat another chat started has the line, since hand back refuses any other.
 * The caller's title comes from the session list the window already holds.
 */
export function TakeoverLine({
  session,
  handBack,
  readOnly,
  typing,
}: {
  session: Session;
  handBack: boolean;
  readOnly: boolean;
  /** False for a view with no chat box, so the line promises no typing. */
  typing: boolean;
}) {
  const callerId = session.peer?.caller_session_id ?? null;
  const select = useCallback(
    (sessions: Session[]) => sessions.find((s) => s.id === callerId) ?? null,
    [callerId],
  );
  const caller = usePassiveSessionsSelect(select, callerId !== null).data ?? null;
  const renderTitle = useSessionTitleRenderer();
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const line = takeoverLine(
    session,
    caller === null ? null : renderTitle(caller),
    handBack && !readOnly,
    typing,
  );
  if (line === null) return null;
  const give = () => {
    setPending(true);
    handBackPeer(session.id)
      .then(() => qc.invalidateQueries({ queryKey: ['sessions'] }))
      .catch(toastError)
      .finally(() => setPending(false));
  };
  return (
    <div data-peer-takeover={session.peer?.owner_took_over ? 'took' : 'using'} className="text-xs">
      <p className="text-fg-muted">
        {line.text}
        {line.handBack !== null ? (
          <>
            {' '}
            <button
              type="button"
              data-peer-hand-back=""
              disabled={pending}
              onClick={give}
              className="rounded-sm px-1 text-fg-secondary transition-colors hover:bg-elevated hover:text-fg disabled:opacity-50"
            >
              {line.handBack}
            </button>
          </>
        ) : null}
      </p>
      {line.composer !== null ? <p className="text-fg-muted">{line.composer}</p> : null}
    </div>
  );
}
