import type { Session } from '@puddle/shared';
import { Check } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../../components/ui/tooltip';
import { useSessionTitleRenderer } from '../../../profile/use-session-title';
import { SessionGlyph } from '../../../status/SessionGlyph';
import { SessionLabel } from './SessionLabel';
import type { SidebarSessionSelection } from './types';
import { shownStatus } from '../shown-status';

export function SessionSelectionToggle({
  session,
  accountLabel,
  selection,
  visibleIds,
}: {
  session: Session;
  accountLabel?: string;
  selection: SidebarSessionSelection;
  visibleIds?: readonly string[];
}) {
  const title = useSessionTitleRenderer()(session);
  const checked = selection.ids.has(session.id);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          role={selection.selecting ? 'checkbox' : undefined}
          aria-checked={selection.selecting ? checked : undefined}
          aria-label={
            selection.selecting ? `Select ${title}` : `Select sessions starting with ${title}`
          }
          className="session-selection-trigger absolute z-10 grid size-6 cursor-pointer place-items-center rounded-md hover:bg-explorer-hover"
          onClick={(event) => {
            if (!selection.selecting) selection.onStartSelection(session.id);
            else
              selection.onSelect(
                session.id,
                { shift: event.shiftKey, toggle: !event.shiftKey },
                visibleIds,
              );
          }}
        >
          {selection.selecting ? (
            <span
              aria-hidden
              data-checked={checked}
              className="grid size-3.5 place-items-center rounded-sm border border-current text-fg-muted data-[checked=true]:border-accent data-[checked=true]:bg-accent data-[checked=true]:text-ground"
            >
              {checked && <Check className="size-3" />}
            </span>
          ) : (
            <SessionGlyph
              status={shownStatus(session)}
              kind={session.kind}
              agentType={session.agent_type}
              detectedAgentType={session.detected_agent_type}
              stale={session.stale_running}
            />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <SessionLabel session={session} accountLabel={accountLabel} />
      </TooltipContent>
    </Tooltip>
  );
}
