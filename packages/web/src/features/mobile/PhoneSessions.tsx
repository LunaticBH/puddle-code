import { useMemo, useState } from 'react';
import { Archive, Bell, Bot, ChevronDown, MoreHorizontal, SquareTerminal } from 'lucide-react';
import type { AgentTerminalKind, Project, Session } from '@puddle/shared';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { Disclosure } from '../../components/ui/disclosure';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import {
  appearanceColourClass,
  appearanceColourStyle,
} from '../../lib/appearance/appearance-colours';
import { projectAbbrev } from '../../lib/project-abbrev';
import { useAccounts } from '../../lib/queries/queries';
import { useClientSettings } from '../../lib/settings/client-settings';
import { cn } from '../../lib/utils';
import { relativeTime } from '../history/history-logic';
import { useSessionTitleRenderer } from '../profile/use-session-title';
import { SessionGlyph } from '../status/SessionGlyph';
import { sessionLifecycle } from '../workspace/sessions/lifecycle';
import { sessionAlerts } from '../workspace/sessions/session-alerts';
import { orderSessions, sessionPromptTime } from '../workspace/sessions/session-order';
import { shownStatus } from '../workspace/sessions/shown-status';
import { useSidebarSessionSelection } from '../workspace/sessions/use-sidebar-session-selection';
import { ProjectSessionsToggle, SessionIslandToggle } from '../workspace/sessions/sidebar/controls';
import {
  SessionSearch,
  SessionSelectionControls,
} from '../workspace/sessions/sidebar/SessionListControls';
import { SessionSelectionToggle } from '../workspace/sessions/sidebar/SessionSelectionToggle';
import {
  filterSessionGroups,
  sessionActivitySections,
  sessionSearchTerms,
} from '../workspace/sessions/sidebar/session-presentation';
import type { SessionGroup } from '../workspace/sessions/sidebar/types';

export function PhoneSessions({
  session,
  sessions,
  projects,
  projectId,
  connected,
  chooseProject,
  create,
  choose,
  inspect,
}: {
  session?: Session;
  sessions: Session[];
  projects: Project[];
  projectId: string;
  connected: boolean;
  chooseProject(id: string): void;
  create(kind: AgentTerminalKind): void;
  choose(session: Session): void;
  inspect(session: Session): void;
}) {
  const title = useSessionTitleRenderer();
  const { showAllProjectSessions, sessionActivityGroups } = useClientSettings();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const project = projects.find(({ id }) => id === projectId);
  const accounts = useAccounts(project?.profile_id).data;
  const accountLabels = new Map(accounts?.map(({ id, label }) => [id, label]));
  const groups = useMemo<SessionGroup[]>(
    () =>
      projects
        .filter(
          (entry) =>
            !entry.archived &&
            entry.profile_id === project?.profile_id &&
            (showAllProjectSessions || entry.id === projectId),
        )
        .map((entry) => ({
          projectId: entry.id,
          name: entry.name,
          abbrev: projectAbbrev(entry),
          colour: entry.colour,
          repoId: entry.repo_id,
          sessions: sessions.filter(
            ({ project_id, status }) => project_id === entry.id && status !== 'archived',
          ),
        })),
    [projects, project?.profile_id, projectId, sessions, showAllProjectSessions],
  );
  const terms = sessionSearchTerms(query);
  const filtered = filterSessionGroups(groups, terms, title, accountLabels);
  const { waiting, displayedGroups } = sessionActivitySections(filtered, sessionActivityGroups);
  const archiveRows = orderSessions(
    sessions.filter((entry) => entry.project_id === projectId && entry.status === 'archived'),
    [],
  );
  const currentGroup = groups.find((group) => group.projectId === projectId);
  const archived = currentGroup
    ? (filterSessionGroups(
        [{ ...currentGroup, sessions: archiveRows }],
        terms,
        title,
        accountLabels,
      )[0]?.sessions ?? [])
    : archiveRows;
  const selection = useSidebarSessionSelection(groups, () => {});
  const displayed = [
    ...(attentionOpen ? waiting : []),
    ...displayedGroups.flatMap((group) =>
      collapsedProjects.has(group.projectId) && showAllProjectSessions ? [] : group.sessions,
    ),
  ];
  const visibleIds = displayed.map(({ id }) => id);
  const selected = displayed.filter(({ id }) => selection.ids.has(id));
  const resume = selected.filter((entry) => sessionLifecycle(entry).resumable).map(({ id }) => id);
  const stop = selected.filter((entry) => sessionLifecycle(entry).live).map(({ id }) => id);
  const visit = (action: () => void) => {
    setOpen(false);
    action();
  };

  const row = (entry: Session, isArchive = false) => {
    const activity = sessionPromptTime(entry);
    const bulk = !isArchive && selected.length > 1 && selection.ids.has(entry.id);
    const alerts = sessionAlerts(entry);
    return (
      <li
        key={entry.id}
        className={cn(
          'phone-session-row',
          !isArchive &&
            (entry.id === session?.id || selection.ids.has(entry.id)) &&
            'bg-explorer-selection',
        )}
      >
        {isArchive ? (
          <span className="grid place-items-center">
            <SessionGlyph
              status={shownStatus(entry)}
              kind={entry.kind}
              agentType={entry.agent_type}
              detectedAgentType={entry.detected_agent_type}
            />
          </span>
        ) : (
          <SessionSelectionToggle
            session={entry}
            accountLabel={
              entry.account_id === null ? undefined : accountLabels.get(entry.account_id)
            }
            visibleIds={visibleIds}
            selection={selection}
          />
        )}
        <button
          type="button"
          className="phone-session-name"
          aria-current={entry.id === session?.id ? true : undefined}
          aria-label={title(entry)}
          onClick={() => visit(() => (isArchive ? inspect(entry) : choose(entry)))}
        >
          <span>{title(entry)}</span>
        </button>
        <span className="phone-session-meta">
          {alerts.map(({ icon: Icon, label, tone }) => (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <Icon className={cn('size-3.5', tone)} aria-label={label} />
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
          {activity && (
            <time dateTime={activity}>
              {relativeTime(activity, undefined, { alwaysRelative: true })}
            </time>
          )}
        </span>
        {bulk ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Actions for ${selected.length} selected sessions`}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {resume.length > 0 && (
                <DropdownMenuItem
                  disabled={!connected}
                  onSelect={() => selection.onLifecycle('resume', resume)}
                >
                  Resume stopped sessions
                </DropdownMenuItem>
              )}
              {stop.length > 0 && (
                <DropdownMenuItem
                  disabled={!connected}
                  onSelect={() => selection.onLifecycle('kill', stop)}
                >
                  Stop running sessions
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={!connected}
                onSelect={() => selection.onArchive(selected.map(({ id }) => id))}
              >
                <Archive /> Archive all
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Details for ${title(entry)}`}
            onClick={() => visit(() => inspect(entry))}
          >
            <MoreHorizontal />
          </Button>
        )}
      </li>
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className="min-w-0 flex-1 justify-start gap-1.5 px-2 text-xs"
          aria-label="Switch session"
        >
          <span className="truncate">{session ? title(session) : 'No sessions'}</span>
          <ChevronDown aria-hidden className="ml-auto size-3 shrink-0" />
        </Button>
      </DialogTrigger>
      <DialogContent className="phone-sessions-dialog">
        <DialogHeader className="mb-1 pr-6">
          <DialogTitle>Sessions</DialogTitle>
          <DialogDescription>{project?.name}</DialogDescription>
        </DialogHeader>
        <div className="phone-sessions-scroll">
          {waiting.length > 0 && (
            <section aria-label="Attention" className="workspace-surface workspace-panel">
              <SessionIslandToggle
                icon={Bell}
                label="Attention"
                count={waiting.length}
                expanded={attentionOpen}
                onClick={() => setAttentionOpen(!attentionOpen)}
              />
              {attentionOpen && <ul>{waiting.map((entry) => row(entry))}</ul>}
            </section>
          )}
          <section aria-label="Project sessions" className="workspace-surface workspace-panel">
            <div className="grid min-w-0 gap-1 p-2">
              <SessionSearch query={query} setQuery={setQuery} />
              <SessionSelectionControls selection={selection} visibleIds={visibleIds} />
            </div>
            {displayedGroups.map((group) => {
              const collapsed = showAllProjectSessions && collapsedProjects.has(group.projectId);
              return (
                <section key={group.projectId} aria-label={group.name}>
                  {showAllProjectSessions && (
                    <div className="flex items-center gap-1 px-2 pt-1">
                      <ProjectSessionsToggle
                        name={`${group.name} sessions`}
                        collapsed={collapsed}
                        controls={`phone-project-${group.projectId}`}
                        onClick={() =>
                          setCollapsedProjects((current) => {
                            const next = new Set(current);
                            if (next.has(group.projectId)) next.delete(group.projectId);
                            else next.add(group.projectId);
                            return next;
                          })
                        }
                      />
                      <h3
                        style={appearanceColourStyle(group.colour)}
                        className={cn(
                          'truncate text-2xs font-medium uppercase tracking-wide',
                          appearanceColourClass(group.colour) || 'text-fg-gold',
                        )}
                      >
                        {group.name}
                      </h3>
                    </div>
                  )}
                  <ul id={`phone-project-${group.projectId}`} hidden={collapsed}>
                    {group.sessions.map((entry) => row(entry))}
                  </ul>
                </section>
              );
            })}
            {terms.length > 0 && filtered.length === 0 && archived.length === 0 ? (
              <p role="status" className="px-3 py-2 text-xs text-fg-muted">
                No matching sessions.
              </p>
            ) : (
              terms.length === 0 &&
              groups.every((group) => group.sessions.length === 0) && (
                <p className="px-3 py-2 text-xs text-fg-muted">No sessions yet.</p>
              )
            )}
            <SessionIslandToggle
              icon={Archive}
              label="Archived"
              count={archived.length}
              expanded={archiveOpen}
              onClick={() => setArchiveOpen(!archiveOpen)}
            />
            {archiveOpen &&
              (archived.length ? (
                <ul>{archived.map((entry) => row(entry, true))}</ul>
              ) : (
                <p className="px-3 pb-3 text-xs text-fg-muted">
                  {terms.length > 0
                    ? 'No matching archived sessions.'
                    : 'No archived sessions in this project.'}
                </p>
              ))}
          </section>
          <Disclosure summary="Switch project" open>
            <div className="mt-1 grid">
              {projects
                .filter((entry) => !entry.archived)
                .map((entry) => (
                  <Button
                    key={entry.id}
                    variant="ghost"
                    aria-current={entry.id === projectId ? 'page' : undefined}
                    aria-label={`Switch to ${entry.name}`}
                    onClick={() => visit(() => chooseProject(entry.id))}
                    className="justify-start"
                  >
                    <span
                      className={appearanceColourClass(entry.colour)}
                      style={appearanceColourStyle(entry.colour)}
                    >
                      {entry.name}
                    </span>
                  </Button>
                ))}
            </div>
          </Disclosure>
        </div>
        <div className="phone-sessions-actions">
          <Button
            variant="ghost"
            disabled={!connected}
            onClick={() => visit(() => create('agent'))}
          >
            <Bot /> New agent
          </Button>
          <Button
            variant="ghost"
            disabled={!connected}
            onClick={() => visit(() => create('terminal'))}
          >
            <SquareTerminal /> New terminal
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
