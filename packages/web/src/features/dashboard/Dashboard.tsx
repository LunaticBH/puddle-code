import { Button } from '../../components/ui/button';
import { useState } from 'react';
import { supportsApplicationFeature } from '@puddle/shared';
import { HostIdentity } from '../host/host-appearance';
import { useProjectCatalogue } from '../../lib/queries/project-catalogue-queries';
import { Archive, ChevronRight, FolderOpen, History, MessagesSquare } from 'lucide-react';
import {
  useDaemonVersion,
  useHostInfo,
  useProfileSettings,
  usePatchProfileSettings,
  useProjects,
  useRepos,
} from '../../lib/queries/queries';
import { useHotkeyLabel } from '../../lib/navigation/hotkeys';
import { cn } from '../../lib/utils';
import { orderByDrag, reorderIds } from '../workspace/sessions/session-order';
import { useCurrentProfileId } from '../profile/profile-store';
import { HomeTerminal } from './HomeTerminal';
import './dashboard.css';
import { ShellControls } from '../shell/ShellControls';
import { NewProjectDialog } from './NewProjectDialog';
import { NewChatProjectDialog } from '../chat/projects/NewChatProjectDialog';
import { useChatProjectsOffered } from '../chat/projects/use-chat-projects';
import { usePastChatsOffered } from '../past-chats/archive/use-availability';
import { useNavigate } from 'react-router';
import { ProjectCard } from './ProjectCard';
import { useArrangementReady } from '../windows/arrangements/use-arrangement-ready';

/** The current profile's projects — creation lives in the palette, the tiles, and the empty state. */
export function Dashboard() {
  const profileId = useCurrentProfileId();
  useArrangementReady(profileId, true);
  const version = useDaemonVersion();
  const hostname = useHostInfo().data?.hostname;
  const compact = supportsApplicationFeature(version.data?.protocol, { major: 28, minor: 35 });
  const catalogue = useProjectCatalogue(profileId ?? undefined, compact);
  const projects = useProjects(profileId ?? undefined, !compact);
  const repos = useRepos(!!version.data && !compact);
  const settings = useProfileSettings(profileId ?? undefined);
  const patchSettings = usePatchProfileSettings(profileId ?? '');
  const [creating, setCreating] = useState(false);
  const [creatingChat, setCreatingChat] = useState(false);
  const chatProjects = useChatProjectsOffered();
  const pastChats = usePastChatsOffered();
  const navigate = useNavigate();
  const [dragging, setDragging] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const paletteKey = useHotkeyLabel('palette.toggle');

  const repoPath = (repoId: number) =>
    catalogue.data?.paths[repoId] ?? repos.data?.find((r) => r.id === repoId)?.path;

  const all = catalogue.data?.projects ?? projects.data ?? [];
  // New projects float to the top until dragged; archived ones drop out of the
  // grid into the disclosure below (SPEC §11).
  const order = settings.data?.projectOrder ?? [];
  const active = orderByDrag(
    all.filter((p) => !p.archived),
    order,
  );
  const archived = all.filter((p) => p.archived);

  const move = (id: string, before: string) => {
    if (id === before) return;
    patchSettings.mutate({
      projectOrder: reorderIds(
        active.map((p) => p.id),
        id,
        before,
      ),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="desk-canvas">
          <header className="desk-toolbar">
            <div className="desk-projects-title">
              <h1>Projects</h1>
              {hostname && <HostIdentity name={hostname} />}
            </div>
            <ShellControls home>
              <Button variant="ghost" size="sm" onClick={() => setCreating(true)}>
                <FolderOpen /> Open project
              </Button>
              {chatProjects && (
                <Button variant="ghost" size="sm" onClick={() => setCreatingChat(true)}>
                  <MessagesSquare /> New chat project
                </Button>
              )}
              {pastChats.archive && (
                <Button variant="ghost" size="sm" onClick={() => void navigate('/archive')}>
                  <History /> Claude app chats
                </Button>
              )}
              <HomeTerminal />
            </ShellControls>
          </header>
          {all.length === 0 && (
            <p className="text-sm text-fg-muted">Open a project or press {paletteKey}.</p>
          )}
          <div className="desk-folders">
            {active.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                repoPath={repoPath(project.repo_id)}
                summaryMode={compact || !version.data}
                counts={catalogue.data?.counts[project.id]}
                draggable
                dragging={dragging === project.id}
                onDragStart={() => setDragging(project.id)}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragging && dragging !== project.id) move(dragging, project.id);
                }}
              />
            ))}
          </div>

          {archived.length > 0 && (
            <div className="mt-6">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="flex items-center gap-1.5 px-1 py-1.5 text-2xs uppercase tracking-wide text-fg-muted transition-colors hover:text-fg"
              >
                <ChevronRight
                  className={cn('size-3 transition-transform', showArchived && 'rotate-90')}
                />
                <Archive className="size-3" />
                <span>Archived</span>
                <span className="tabular-nums">{archived.length}</span>
              </button>
              {showArchived && (
                <div className="desk-folders mt-2">
                  {archived.map((project) => (
                    <ProjectCard
                      key={project.id}
                      project={project}
                      repoPath={repoPath(project.repo_id)}
                      summaryMode={compact || !version.data}
                      counts={catalogue.data?.counts[project.id]}
                      draggable={false}
                      dragging={false}
                      onDragStart={() => {}}
                      onDragEnd={() => {}}
                      onDragOver={() => {}}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {profileId !== null && (
        <NewProjectDialog profileId={profileId} open={creating} onOpenChange={setCreating} />
      )}
      {profileId !== null && chatProjects && (
        <NewChatProjectDialog
          profileId={profileId}
          open={creatingChat}
          onOpenChange={setCreatingChat}
        />
      )}
    </div>
  );
}
