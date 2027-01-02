import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import {
  projectSchema,
  sessionSchema,
  uiStateSnapshotSchema,
  type AgentNotification,
  type DesktopNotificationRequest,
  type NotificationTarget,
} from '@puddle/shared';
import { useWaitingNotifications } from '../../src/features/shell/use-waiting-notifications';
import { Terminal } from '../../src/features/terminal/Terminal';
import { wsManager } from '../../src/lib/transport/ws';
import { Workspace } from '../../src/features/workspace/Workspace';
import { makeLeaf } from '../../src/features/workspace/layout/layout-tree';
import { projectCacheScope } from '../../src/lib/queries/project-scope';
import { profileStore } from '../../src/features/profile/profile-store';
import { workingSetKey } from '../../src/features/workspace/use-ui-state';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import '../../src/styles/app.css';
import { seedVersion } from '../../../shared/test/helpers/version';

const workspace = new URLSearchParams(location.search).has('workspace');
const uncached = new URLSearchParams(location.search).has('uncached');
const otherProjectId = '1000000002';
export const projectId = '1000000001';
export const profileId = '0123456789';
export const sessionIds = [1, 2, 3].map((id) => `20000000-0000-4000-8000-00000000000${id}`);
const stamp = '2026-01-01T00:00:00Z';
const project = projectSchema.parse({
  id: projectId,
  profile_id: profileId,
  repo_id: 1,
  name: 'Project',
  created_at: stamp,
  updated_at: stamp,
});
const projects = [project, { ...project, id: otherProjectId, name: 'Second project' }];
const sessions = sessionIds.map((id, i) =>
  sessionSchema.parse({
    id,
    project_id: i === 2 ? otherProjectId : projectId,
    account_id: 1,
    worktree_path: '/project',
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'codex',
    agent_session_ref: id,
    title: `Conversation ${i + 1}`,
    status: new URLSearchParams(location.search).has('stopped') ? 'exited' : 'waiting_input',
    skip_permissions: false,
    created_at: stamp,
    updated_at: stamp,
    last_activity_at: stamp,
    ended_at: null,
  }),
);
const query = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
query.setQueryData(['sessions', 'all'], uncached ? sessions.slice(0, 2) : sessions);
for (const project of uncached ? projects.slice(0, 1) : projects)
  query.setQueryData(['project', project.id], {
    project,
    sessions: sessions.filter((s) => s.project_id === project.id),
  });
query.setQueryData(['projects', profileId, projectCacheScope()], projects);
query.setQueryData(['accounts', profileId], []);
query.setQueryData(['repos'], []);
query.setQueryData(['profiles'], []);
query.setQueryData(['compilation-capabilities'], { providers: [] });
profileStore.set(profileId);
if (workspace) {
  sessionStorage.setItem(
    workingSetKey(profileId),
    JSON.stringify(
      uiStateSnapshotSchema.parse({
        layout_mode: 'project',
        sidebar_collapsed: true,
        sessions_collapsed: true,
        project_layouts: {
          [projectId]: {
            active_session: sessionIds[0],
            layout_tree: makeLeaf([
              { type: 'terminal', session: sessionIds[0]! },
              { type: 'terminal', session: sessionIds[1]! },
              {
                type: 'editor',
                tab: { session: sessionIds[0]!, path: 'notes.md', view: 'preview' },
              },
            ]),
          },
        },
      }),
    ),
  );
}
query.setQueryData(['profile-settings', profileId], {
  notifications: { desktop: true, sound: false, when_focused: false },
});
query.setQueryData(['host'], { hostname: 'test-host', displayName: 'Test host' });
seedVersion(query, { version: 'test' });
const delivered: DesktopNotificationRequest[] = [];
const clicks = new Set<(id: string, target?: NotificationTarget) => void>();
const events = new Set<(event: AgentNotification) => void>();
window.puddleDesktop = {
  raiseWindow() {},
  notificationTargets: true,
  notificationSubtitles: true,
  async showNotification(request) {
    delivered.push(request);
    return { state: 'shown', message: null };
  },
  onNotificationClick(handler) {
    clicks.add(handler);
    return () => {
      clicks.delete(handler);
    };
  },
};
wsManager.onAgentNotification = (handler) => {
  events.add(handler);
  return () => {
    events.delete(handler);
  };
};
wsManager.attach = (_session, _term, _cols, _rows, handlers) => {
  const timer = setTimeout(() => handlers.onData('Ready\r\n', 'replay'), 0);
  return () => clearTimeout(timer);
};
wsManager.resize = () => {};
wsManager.write = () => {};
wsManager.isConnected = () => true;
Object.assign(window, {
  notificationFixture: {
    data: () => ({ sessions, projects }),
    delivered: () => delivered.map((request) => request.target?.session),
    messages: () => delivered,
    async emit(index: number) {
      const event: AgentNotification = {
        t: 'agent-notification',
        id: crypto.randomUUID(),
        session: sessionIds[index]!,
        reason: 'waiting_input',
        ...(index === 0
          ? {
              content: {
                title: 'Review the changes',
                body: 'The requested changes are ready.',
                project: projectId,
                session: sessionIds[index]!,
              },
            }
          : {}),
      };
      for (const handler of events) handler(event);
      // Cached notification preferences settle before this next event-loop turn.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    selectProfile(id: string | null) {
      profileStore.set(id);
    },
    moveProject(profile: string) {
      query.setQueryData(['project', otherProjectId], {
        project: { ...projects[1], profile_id: profile },
        sessions: [sessions[2]],
      });
      query.setQueryData(['profile-settings', profile], {
        notifications: { desktop: true, sound: false, when_focused: false },
      });
    },
    click(index: number) {
      for (const handler of clicks)
        handler('native-click', {
          project: sessions[index]!.project_id,
          session: sessionIds[index]!,
        });
    },
  },
});
function Fixture() {
  useWaitingNotifications();
  const route = useLocation();
  const navigate = useNavigate();
  if (workspace)
    return (
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <button onClick={() => void navigate('/')}>Fixture home</button>
        <output aria-label="Route">{route.pathname}</output>
        <Routes>
          <Route path="/" element={<div>Fixture dashboard</div>} />
          <Route path="/project/:id/session/:sid" element={<Workspace />} />
          <Route path="/project/:id" element={<Workspace />} />
        </Routes>
      </div>
    );
  return (
    <>
      <input aria-label="Elsewhere" />
      {sessionIds.map((session, i) => (
        <div key={session} style={{ height: 180, display: i === 2 ? 'none' : undefined }}>
          <Terminal stream={session} paused={i === 2} />
        </div>
      ))}
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={query}>
    <MemoryRouter
      initialEntries={workspace ? [`/project/${projectId}/session/${sessionIds[0]}`] : undefined}
    >
      <TooltipProvider>
        <Fixture />
      </TooltipProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
