import { useState } from 'react';
import type { Session } from '@puddle/shared';
import { Link } from 'react-router';
import { InlineLabelEdit } from '../../../../components/inline-label-edit';
import {
  ContextMenu,
  ContextMenuTrigger,
  menuOnDoubleClick,
} from '../../../../components/ui/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../../components/ui/tooltip';
import {
  appearanceColourClass,
  appearanceColourStyle,
} from '../../../../lib/appearance/appearance-colours';
import { ABBREV_MAX, normaliseAbbrev } from '../../../../lib/project-abbrev';
import { usePatchProject } from '../../../../lib/queries/queries';
import {
  dockTooltipSide,
  isHorizontalDock,
  type SidebarPosition,
} from '../../../../lib/settings/client-settings';
import { toastError } from '../../../../lib/transport/errors';
import { cn } from '../../../../lib/utils';
import { CollapsedSessionDot } from './CollapsedSessionsRail';
import { ProjectMenuBody } from './project-controls';
import type { ProjectHeaderActions, SessionGroup, SidebarSessionSelection } from './types';

export type StatusEntry = { session: Session } | { project: SessionGroup };

export interface SessionStatusBarProps {
  position: SidebarPosition;
  entries: StatusEntry[];
  accountLabel: ReadonlyMap<number, string>;
  activeSessionId: string | null;
  onPromote: (id: string) => void;
  onArchived: (id: string) => void;
  selection: SidebarSessionSelection;
  projectActions: ProjectHeaderActions;
}

function ProjectStatusLabel({
  group,
  actions,
  side,
  accounts,
}: {
  group: SessionGroup;
  actions: ProjectHeaderActions;
  side: SidebarPosition;
  accounts: readonly { id: number; label: string }[];
}) {
  const [editing, setEditing] = useState(false);
  const patch = usePatchProject();
  if (editing) {
    return (
      <InlineLabelEdit
        initial={group.abbrev}
        maxLength={ABBREV_MAX}
        className="session-status-project text-center text-2xs"
        onCancel={() => setEditing(false)}
        onCommit={(value) => {
          setEditing(false);
          const abbrev = normaliseAbbrev(value);
          if (abbrev && abbrev !== group.abbrev)
            patch.mutate({ id: group.projectId, abbrev }, { onError: toastError });
        }}
      />
    );
  }
  return (
    <ContextMenu>
      <Tooltip>
        <ContextMenuTrigger asChild>
          <TooltipTrigger asChild>
            <Link
              to={`/project/${group.projectId}`}
              aria-label={group.name}
              {...menuOnDoubleClick()}
              className={cn(
                'session-status-project',
                appearanceColourClass(group.colour) || 'text-fg-muted',
              )}
              style={appearanceColourStyle(group.colour)}
            >
              {group.abbrev}
            </Link>
          </TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent side={side}>{group.name}</TooltipContent>
      </Tooltip>
      <ProjectMenuBody
        projectId={group.projectId}
        name={group.name}
        colour={group.colour}
        kind={group.kind}
        accounts={accounts}
        actions={actions}
        editLabel={{ label: 'Change project abbreviation', onSelect: () => setEditing(true) }}
      />
    </ContextMenu>
  );
}

export function SessionStatusBar({
  position,
  entries,
  accountLabel,
  activeSessionId,
  onPromote,
  onArchived,
  selection,
  projectActions,
  start = 0,
  end = entries.length,
}: SessionStatusBarProps & { start?: number; end?: number }) {
  const side = dockTooltipSide(position);
  const sessions = entries.flatMap((entry) => ('session' in entry ? [entry.session] : []));
  const ids = sessions.map(({ id }) => id);
  const selectedSessions = sessions.filter(({ id }) => selection.ids.has(id));
  const selected = selectedSessions.map(({ id }) => id);
  // The project menu's Memory dialog names accounts. Built only where a project label shows.
  const accounts = entries.some((entry) => 'project' in entry)
    ? [...accountLabel].map(([id, label]) => ({ id, label }))
    : [];
  return (
    <div
      role="group"
      aria-label="Session status bar"
      data-status-axis={isHorizontalDock(position) ? 'horizontal' : 'vertical'}
      className="session-status-bar workspace-panel workspace-surface no-scrollbar"
    >
      {entries
        .slice(start, end)
        .map((entry) =>
          'project' in entry ? (
            <ProjectStatusLabel
              key={`project-${entry.project.projectId}`}
              group={entry.project}
              actions={projectActions}
              side={side}
              accounts={accounts}
            />
          ) : (
            <CollapsedSessionDot
              key={entry.session.id}
              session={entry.session}
              accountLabel={
                entry.session.account_id === null
                  ? undefined
                  : accountLabel.get(entry.session.account_id)
              }
              activeSessionId={activeSessionId}
              onPromote={onPromote}
              onArchived={onArchived}
              selection={selection}
              selectedIds={selected}
              selectedSessions={selectedSessions}
              visibleIds={ids}
              indicator
              tooltipSide={side}
            />
          ),
        )}
    </div>
  );
}
