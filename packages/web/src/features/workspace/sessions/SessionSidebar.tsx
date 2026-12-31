import type { Account, Session } from '@puddle/shared';
import './session-sidebar.css';
import { SessionListBody } from './sidebar/SessionList';
import type { ProjectHeaderActions, SessionGroup, SidebarSessionSelection } from './sidebar/types';

/**
 * The session list groups live rows by project and can surface waiting sessions
 * ahead of them. Branch and account details stay available in each row’s tooltip. Archived sessions are not deleted — they collapse into a disclosure at
 * the bottom so they stay reachable (SPEC §4, §12).
 */
export function SessionSidebar({
  showProjectNames,
  activityGroups,
  attentionExpanded,
  onAttentionExpandedChange,
  collapsedProjects,
  onToggleProject,
  searchFocusRequest,
  query,
  setQuery,
  showArchived,
  onShowArchivedChange,
  groups,
  accounts,
  activeSessionId,
  onReorder,
  onPromote,
  archived,
  onArchived,
  onArchiveDrop,
  selection,
  projectActions,
}: {
  showProjectNames: boolean;
  activityGroups: boolean;
  attentionExpanded: boolean;
  onAttentionExpandedChange: (expanded: boolean) => void;
  collapsedProjects: ReadonlySet<string>;
  onToggleProject: (key: string) => void;
  searchFocusRequest: number;
  query: string;
  setQuery: (value: string) => void;
  showArchived: boolean;
  onShowArchivedChange: (expanded: boolean) => void;
  groups: SessionGroup[];
  accounts: Account[];
  activeSessionId: string | null;
  /** Rows drag-reorder within their project group; `ids` is the full visible order. */
  onReorder: (ids: string[]) => void;
  /** Double-click: pin the session's (preview) terminal tab. */
  onPromote: (id: string) => void;
  /** Current project's archived sessions. */
  archived: Session[];
  onArchived: (id: string) => void;
  /** A session dropped on the Archived header: archive it (SPEC §12). */
  onArchiveDrop: (sessions: readonly string[]) => void;
  selection: SidebarSessionSelection;
  projectActions: ProjectHeaderActions;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionListBody
        showProjectNames={showProjectNames}
        activityGroups={activityGroups}
        attentionExpanded={attentionExpanded}
        onAttentionExpandedChange={onAttentionExpandedChange}
        collapsedProjects={collapsedProjects}
        onToggleProject={onToggleProject}
        query={query}
        setQuery={setQuery}
        searchFocusRequest={searchFocusRequest}
        showArchived={showArchived}
        onShowArchivedChange={onShowArchivedChange}
        groups={groups}
        accounts={accounts}
        activeSessionId={activeSessionId}
        onReorder={onReorder}
        onPromote={onPromote}
        archived={archived}
        onArchived={onArchived}
        onArchiveDrop={onArchiveDrop}
        selection={selection}
        projectActions={projectActions}
      />
    </div>
  );
}
