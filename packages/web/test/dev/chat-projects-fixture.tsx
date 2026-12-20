import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import {
  createChatProjectRequestSchema,
  createSessionRequestSchema,
  patchSessionRequestSchema,
  profileSettingsSchema,
  projectSchema,
  sessionSchema,
  type Session,
} from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { ChatProjectHome } from '../../src/features/chat/projects/ChatProjectHome';
import { NewChatProjectDialog } from '../../src/features/chat/projects/NewChatProjectDialog';
import { NewSessionDialog } from '../../src/features/workspace/sessions/NewSessionDialog';
import { selectProfile } from '../../src/features/profile/profile-store';
import { applyTheme } from '../../src/lib/appearance/theme';
import { useAccounts, useAllSessions } from '../../src/lib/queries/queries';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { previewRequest } from '../../src/dev/preview/requests';
import { previewMemoryAnswer } from '../../src/dev/preview/project-memory';
import { PreviewSocket } from '../../src/dev/preview/socket';
import { profile } from '../../src/dev/preview/data';
import {
  chatProject,
  chatProjectAccounts,
  chatProjectRepo,
  chatProjectSessions,
} from '../../src/dev/preview/chat-projects';
import '../../src/styles/app.css';

/**
 * A chat project's home and the creation dialogues (chat-mode C32) against
 * fixture routes. Synthetic data only and no daemon. The preview's socket
 * carries history events (memory and history M11b). `requests` lists every
 * write in order. `searches` lists every past-chat search's path and query
 * string, apart, so `requests` stays a list of writes. `openChatProject` opens "New chat project" and
 * `openNewChat` the new-session dialogue seeded with the chat project.
 * `?root=<path>` stands for a profile whose `chatProjectsRoot` is set.
 * `go(path)` moves the router, for example to the second chat project.
 * The project memory routes answer from the memory preview fixture (memory and history M18b).
 */

type Logged = { method: string; path: string; body?: unknown };
const requests: Logged[] = [];
const searches: string[] = [];
let sessions: Session[] = chatProjectSessions();

const json = (value: unknown, status = 200) => Response.json(value, { status });

function Location() {
  const location = useLocation();
  const state = location.state as { chatReveal?: { session?: string } } | null;
  return (
    <p
      data-location={location.pathname}
      data-reveal={state?.chatReveal?.session}
      className="sr-only"
    />
  );
}

/**
 * A second chat project with no chat, shown by the same `Home` element as the
 * first, so moving between them keeps the home mounted as the workspace pane
 * does (memory and history M18b review).
 */
const secondChatProject = projectSchema.parse({
  ...chatProject,
  id: '00000000c4',
  name: 'Garden plans',
  abbrev: 'GARD',
});

function Home({ onNewChat }: { onNewChat: () => void }) {
  const { id } = useParams();
  const all = useAllSessions();
  const accounts = useAccounts(profile.id);
  const project = [chatProject, secondChatProject].find((entry) => entry.id === id);
  if (!project) return <p data-opened-project={id}>Another project</p>;
  return (
    <ChatProjectHome
      project={project}
      sessions={all.data ?? []}
      accounts={accounts.data ?? []}
      onNewChat={onNewChat}
      onOpenInstructions={() => requests.push({ method: 'OPEN', path: 'CLAUDE.md' })}
    />
  );
}

function ChatProjectsFixture() {
  const [creatingProject, setCreatingProject] = useState(false);
  const [creatingChat, setCreatingChat] = useState(false);
  const navigate = useNavigate();
  Object.assign(window, {
    chatProjects: {
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      go: (path: string) => void navigate(path),
      openChatProject: () => setCreatingProject(true),
      openNewChat: () => setCreatingChat(true),
      requests: () => requests.map((request) => ({ ...request })),
      searches: () => [...searches],
    },
  });
  return (
    <TooltipProvider delayDuration={0}>
      <Location />
      <main className="relative h-full bg-ground">
        <Routes>
          <Route path="/project/:id" element={<Home onNewChat={() => setCreatingChat(true)} />} />
          <Route
            path="/project/:id/session/:sid"
            element={<Home onNewChat={() => setCreatingChat(true)} />}
          />
        </Routes>
      </main>
      <NewChatProjectDialog
        profileId={profile.id}
        open={creatingProject}
        onOpenChange={setCreatingProject}
      />
      <NewSessionDialog
        projectId={chatProject.id}
        repoId={chatProject.repo_id}
        open={creatingChat}
        onOpenChange={setCreatingChat}
        onCreated={(session) => requests.push({ method: 'CREATED', path: session.id })}
      />
    </TooltipProvider>
  );
}

export function mountChatProjectsFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const root = new URLSearchParams(window.location.search).get('root');
  const settings = profileSettingsSchema.parse(root ? { chatProjectsRoot: root } : {});
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      const url = new URL(path, 'http://fixture');
      const route = url.pathname;
      if (method === 'GET' && route.endsWith('/history/search'))
        searches.push(url.pathname + url.search);
      if (method !== 'GET')
        requests.push({ method, path: route, ...(body === undefined ? {} : { body }) });
      const memory = await previewMemoryAnswer(method, new URL(path, 'http://fixture'), body);
      if (memory) return memory;
      const sessionRoute = /^\/api\/sessions\/([^/]+)(\/archive)?$/.exec(route);
      if (sessionRoute && method !== 'GET') {
        const found = sessions.find((session) => session.id === sessionRoute[1]);
        if (!found) return json({ error: { code: 'not_found', message: 'No session' } }, 404);
        const updated: Session = sessionRoute[2]
          ? { ...found, status: 'archived' }
          : { ...found, title: patchSessionRequestSchema.parse(body).title || null };
        sessions = sessions.map((session) => (session.id === found.id ? updated : session));
        return json(updated);
      }
      if (route === '/api/sessions' && method === 'POST') {
        const request = createSessionRequestSchema.parse(body);
        const created = sessionSchema.parse({
          ...sessions[0],
          id: '00000000-0000-4000-8000-000000000299',
          title: null,
          agent_title: null,
          account_id: request.account_id ?? null,
          status: 'starting',
          last_activity_at: new Date().toISOString(),
        });
        sessions = [...sessions, created];
        return json(created, 201);
      }
      if (route === '/api/projects/chat' && method === 'POST') {
        const request = createChatProjectRequestSchema.parse(body);
        return json(
          projectSchema.parse({
            ...chatProject,
            id: '00000000c3',
            repo_id: 3,
            name: request.name,
            abbrev: request.abbrev ?? null,
          }),
          201,
        );
      }
      if (method !== 'GET') throw new Error(`Chat projects fixture sends no ${method} ${route}`);
      if (route === `/api/profiles/${profile.id}/settings`) return json(settings);
      if (route === '/api/sessions') return json(sessions);
      if (route === '/api/projects') return json([chatProject]);
      if (route === '/api/repos') return json([chatProjectRepo]);
      if (route.startsWith('/api/accounts')) return json(chatProjectAccounts);
      if (route === `/api/repos/${chatProjectRepo.id}/branches`) return json({ branches: [] });
      if (route === `/api/repos/${chatProjectRepo.id}/worktrees`)
        return json({
          worktrees: [{ path: chatProjectRepo.path, branch: 'main', is_primary: true }],
          orphan_branches: [],
        });
      return previewRequest(method, path, body);
    },
    socket: () => new PreviewSocket(),
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  applyTheme('dark');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/project/${chatProject.id}`]}>
        <ChatProjectsFixture />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { project: chatProject.id };
}
