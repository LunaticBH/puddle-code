import type { Session } from '@puddle/shared';
import { Link } from 'react-router';
import { HoverMarquee } from '../../../../components/hover-marquee';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../../components/ui/tooltip';
import { cn } from '../../../../lib/utils';
import { relativeTime } from '../../../history/history-logic';
import { useSessionTitleRenderer } from '../../../profile/use-session-title';
import { SessionGlyph } from '../../../status/SessionGlyph';
import { SessionLabel } from './SessionLabel';
import { SessionSelectionToggle } from './SessionSelectionToggle';
import { sessionAlerts } from '../session-alerts';
import {
  SessionActionsEllipsis,
  SessionContextMenu,
  type SessionBatchMenu,
} from '../SessionActions';
import type { SidebarSessionSelection } from './types';
import { shownStatus } from '../shown-status';

/** Which hover drives a session row's marquees: the row itself (`group`). */
const ROW_MARQUEE = 'group-hover:[transform:translateX(var(--tail))]';

/** One expanded-sidebar row: display-name title over branch/account lines. */
export function SessionRow({
  session,
  activeSessionId,
  accountLabel,
  onPromote,
  onArchived,
  visibleIds,
  batch,
  selection,
  ellipsis,
  peerTooltip,
}: {
  session: Session;
  activeSessionId: string | null;
  accountLabel: Map<number, string>;
  /** Double-click: pin the session's (preview) terminal tab. */
  onPromote?: (id: string) => void;
  onArchived: (id: string) => void;
  visibleIds?: readonly string[];
  batch?: SessionBatchMenu;
  selection?: SidebarSessionSelection;
  /** Whether to mount the hover ellipsis (archived rows omit it). */
  ellipsis: boolean;
  /**
   * Show when the session was last active instead of its agent · account line —
   * for archived rows, where "how long ago did I stop working on this" is the
   * only thing that orders a long list (nothing is running to have a status).
   */
  lastActive?: boolean;
  /**
   * The link glyph's tooltip, for a chat another chat started (peer agents
   * X22): "Started by {caller title}, {pattern}, {access}". Absent for others.
   */
  peerTooltip?: string;
}) {
  const renderTitle = useSessionTitleRenderer();
  const selected = selection?.ids.has(session.id) ?? false;
  const activity = session.last_activity_at ?? session.created_at;
  const account = session.account_id === null ? undefined : accountLabel.get(session.account_id);
  return (
    <SessionContextMenu
      session={session}
      onArchived={onArchived}
      batch={selected ? batch : undefined}
    >
      {(menu) => (
        <div
          className="session-list-row relative"
          onContextMenu={() => {
            if (selection && !selection.selecting && !selected) selection.onSelectOnly(session.id);
          }}
        >
          {selection && (
            <SessionSelectionToggle
              session={session}
              accountLabel={account}
              visibleIds={visibleIds}
              selection={selection}
            />
          )}
          <Link
            // draggable=false: let the <li> own the drag (reorder), not the
            // anchor's native "drag the URL" behaviour. Click still navigates — to
            // its own project, so the cross-project list switches projects too.
            draggable={false}
            // Single click = preview terminal (via navigation); double click
            // pins it, matching the file tree's single/double-click semantics.
            onClick={(e) => {
              if (!selection) return;
              const modified = e.shiftKey || e.metaKey || e.ctrlKey;
              if (selection.selecting && !modified) return;
              selection.onSelect(
                session.id,
                {
                  shift: e.shiftKey,
                  toggle: e.metaKey || e.ctrlKey,
                },
                visibleIds,
              );
              if (modified) e.preventDefault();
            }}
            onDoubleClick={onPromote && (() => onPromote(session.id))}
            to={`/project/${session.project_id}/session/${session.id}`}
            data-sidebar-motion={`sessions-item-${session.id}`}
            data-session-hover
            data-session-active={session.id === activeSessionId || undefined}
            aria-description={`${session.branch}${account ? ` · ${account}` : ''}`}
            className={cn(
              'session-hover-row group relative grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center rounded-[var(--ui-radius)] px-2 py-2 transition-colors',
              (selected || session.id === activeSessionId) && 'bg-explorer-selection',
            )}
          >
            {!selection && (
              <SessionGlyph
                className="session-static-glyph z-[1] col-start-1 row-start-1 size-5 justify-self-start rounded-md"
                status={shownStatus(session)}
                kind={session.kind}
                agentType={session.agent_type}
                detectedAgentType={session.detected_agent_type}
                stale={session.stale_running}
              />
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="col-span-3 col-start-1 row-start-1 grid min-w-0 grid-cols-subgrid">
                  <HoverMarquee
                    text={renderTitle(session)}
                    containerClassName="col-span-3 col-start-1 grid grid-cols-subgrid"
                    className="col-start-2 text-xs text-fg"
                    hoverClass={ROW_MARQUEE}
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <SessionLabel session={session} accountLabel={account} />
              </TooltipContent>
            </Tooltip>
            <span className="session-row-details pointer-events-none z-[1] col-start-3 row-start-1 flex items-center gap-1 pl-1.5">
              {sessionAlerts(session, { canMigrate: menu.canMigrate, peerTooltip }).map(
                ({ icon: Icon, label, tone }) => (
                  <Tooltip key={label}>
                    <TooltipTrigger asChild>
                      <Icon
                        className={cn('pointer-events-auto size-3.5 shrink-0', tone)}
                        aria-label={label}
                      />
                    </TooltipTrigger>
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>
                ),
              )}
              <time
                dateTime={activity}
                className="shrink-0 whitespace-nowrap text-2xs tabular-nums text-fg-muted"
              >
                {relativeTime(activity, undefined, { alwaysRelative: true })}
              </time>
            </span>
            {/* Float over the row without changing title width. Keep the island
              visible while focused or while its menu is open. */}
            {ellipsis && (
              <span className="absolute right-2 top-1/2 z-10 -translate-y-1/2 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto has-[[data-state=open]]:opacity-100 has-[[data-state=open]]:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto">
                <SessionActionsEllipsis menu={menu} />
              </span>
            )}
          </Link>
        </div>
      )}
    </SessionContextMenu>
  );
}
