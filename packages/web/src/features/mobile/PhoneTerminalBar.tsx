import { Files, MoreHorizontal } from 'lucide-react';
import type { Project, Session, AgentTerminalKind } from '@puddle/shared';
import { Button } from '../../components/ui/button';
import { PhoneSessions } from './PhoneSessions';

export function PhoneTerminalBar({
  session,
  sessions,
  projects,
  projectId,
  connected,
  chooseProject,
  create,
  choose,
  inspect,
  files,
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
  files(): void;
}) {
  return (
    <nav className="phone-workspace-bar" aria-label="Workspace view">
      <div className="phone-terminal-title">
        <PhoneSessions
          session={session}
          sessions={sessions}
          projects={projects}
          projectId={projectId}
          connected={connected}
          chooseProject={chooseProject}
          create={create}
          choose={choose}
          inspect={inspect}
        />
        {session && (
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label="Session details"
            onClick={() => inspect(session)}
          >
            <MoreHorizontal />
          </Button>
        )}
      </div>
      <Button variant="ghost" className="shrink-0 gap-1.5 px-2 text-xs" onClick={files}>
        <Files />
        Files
      </Button>
    </nav>
  );
}
