import type { Session } from '@puddle/shared';
import { SquareTerminal } from 'lucide-react';
import { AgentIcon } from '../../../../components/agent-icon';
import { useSessionTitleRenderer } from '../../../profile/use-session-title';

/** Name over branch over agent · account — the tooltip for a collapsed dot. */
export function SessionLabel({
  session,
  accountLabel,
}: {
  session: Session;
  accountLabel?: string;
}) {
  const renderTitle = useSessionTitleRenderer();
  return (
    <span className="flex flex-col">
      <span>{renderTitle(session)}</span>
      <span className="text-2xs text-fg-muted">{session.branch}</span>
      <span className="mt-0.5 flex items-center gap-1 text-2xs text-fg-muted">
        {session.kind === 'huddle' ? (
          <span>huddle</span>
        ) : session.kind === 'terminal' ? (
          <>
            {session.detected_agent_type ? (
              <AgentIcon type={session.detected_agent_type} className="size-3 shrink-0" />
            ) : (
              <SquareTerminal className="size-3 shrink-0" />
            )}
            <span>
              {session.detected_agent_type
                ? `${session.detected_agent_type} · terminal`
                : 'terminal'}
            </span>
          </>
        ) : (
          <>
            <AgentIcon type={session.agent_type ?? ''} className="size-3 shrink-0" />
            <span>{session.agent_type}</span>
            {accountLabel && <span> · {accountLabel}</span>}
          </>
        )}
      </span>
    </span>
  );
}
