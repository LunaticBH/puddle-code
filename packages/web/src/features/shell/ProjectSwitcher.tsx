import { Check, ChevronDown, FolderClosed } from 'lucide-react';
import { useState } from 'react';
import { ContextMenu, ContextMenuTrigger } from '../../components/ui/context-menu';
import { ProjectMenuBody } from '../workspace/sessions/sidebar/project-controls';
import { useHuddleSupported } from '../huddle/documents/queries';
import { useNewSession } from './new-session-context';
import { useNavigate, useParams } from 'react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import {
  appearanceColourClass,
  appearanceColourStyle,
} from '../../lib/appearance/appearance-colours';
import {
  useAccounts,
  useProfileSettings,
  useProjectDetail,
  useProjects,
} from '../../lib/queries/queries';
import { cn } from '../../lib/utils';
import { useCurrentProfileId } from '../profile/profile-store';
import { orderByDrag } from '../workspace/sessions/session-order';

export function ProjectSwitcher() {
  const { id } = useParams();
  const navigate = useNavigate();
  const profile = useCurrentProfileId() ?? undefined;
  const { data } = useProjectDetail(id);
  const projects = useProjects(profile);
  const settings = useProfileSettings(profile);
  // The project menu's Memory dialog names accounts. Asked only inside a project.
  const accounts = useAccounts(id ? profile : undefined);
  const [listOpen, setListOpen] = useState(false);
  const [targetId, setTargetId] = useState<string>();
  const { open } = useNewSession();
  const huddleSupported = useHuddleSupported();
  const current = data?.project;
  // Project detail queries retain previous data during navigation.
  if (!current || current.id !== id) return null;
  const choices = orderByDrag(
    (projects.data ?? [current]).filter((project) => !project.archived || project.id === id),
    settings.data?.projectOrder ?? [],
  );
  const target = choices.find((project) => project.id === targetId) ?? current;
  const create = (kind: 'agent' | 'terminal' | 'huddle') =>
    open({ kind, target: { projectId: target.id, repoId: target.repo_id } });
  return (
    <ContextMenu
      onOpenChange={(show) => {
        if (show) setListOpen(false);
      }}
    >
      <ContextMenuTrigger asChild>
        <span className="contents">
          <DropdownMenu open={listOpen} onOpenChange={setListOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-wallpaper-ink=""
                className="shell-project [-webkit-app-region:no-drag]"
                onPointerDownCapture={() => setTargetId(current.id)}
                onContextMenu={() => setTargetId(current.id)}
                aria-label={`Switch project, current project ${current.name}`}
              >
                <span
                  className={cn('shell-project-mark', appearanceColourClass(current.colour))}
                  style={appearanceColourStyle(current.colour)}
                >
                  <FolderClosed aria-hidden="true" />
                </span>
                <span className="truncate">{current.name}</span>
                <ChevronDown className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              aria-label="Switch project"
              className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-48 max-w-[min(24rem,90vw)] overflow-y-auto"
            >
              {choices.map((project) => (
                <DropdownMenuItem
                  key={project.id}
                  onPointerDownCapture={() => setTargetId(project.id)}
                  onContextMenu={() => setTargetId(project.id)}
                  textValue={project.name}
                  aria-current={project.id === id ? 'page' : undefined}
                  onSelect={() => {
                    if (project.id !== id) void navigate(`/project/${project.id}`);
                  }}
                >
                  <FolderClosed
                    className={cn('shrink-0', appearanceColourClass(project.colour))}
                    style={appearanceColourStyle(project.colour)}
                    aria-hidden="true"
                  />
                  <span className="truncate">{project.name}</span>
                  {project.id === id && <Check className="ml-auto shrink-0" aria-hidden="true" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </ContextMenuTrigger>
      <ProjectMenuBody
        key={target.id}
        projectId={target.id}
        name={target.name}
        colour={target.colour}
        kind={target.kind}
        accounts={accounts.data ?? []}
        actions={{
          onNewSessionIn: () => create('agent'),
          onNewTerminalIn: () => create('terminal'),
          onNewHuddleIn: huddleSupported ? () => create('huddle') : undefined,
        }}
      />
    </ContextMenu>
  );
}
