import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { sessionSchema, uiStateSnapshotSchema, type WsClientMessage } from '@puddle/shared';
import { Workspace } from '../../src/features/workspace/Workspace';
import { HotkeysHost } from '../../src/features/shell/HotkeysHost';
import { NewSessionProvider } from '../../src/features/shell/new-session-context';
import { CommandPalette } from '../../src/features/palette/CommandPalette';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { previewRequest } from '../../src/dev/preview/requests';
import { profile, project, repo } from '../../src/dev/preview/data';
import { profileStore } from '../../src/features/profile/profile-store';
import { tokenStore } from '../../src/lib/transport/auth';
import { initClientSettings, updateClientSettings } from '../../src/lib/settings/client-settings';
import { applyTheme, initTheme } from '../../src/lib/appearance/theme';
import { workingSetKey } from '../../src/features/workspace/use-ui-state';
import { makeLeaf } from '../../src/features/workspace/layout/layout-tree';
import { readTerminalDraft } from '../../src/features/terminal/input/input';
import { wsManager } from '../../src/lib/transport/ws';
import { applySessionStatus } from '../../src/lib/queries/session-events';
import '../../src/styles/app.css';

/**
 * The chat and terminal toggle (chat-mode C7) in the real Workspace. Synthetic
 * data only: one interactive Claude Code agent session and one plain shell.
 * The socket records every client message and answers each attach with a
 * replay, so the check can see what the warm terminal claims. No request can
 * reach a daemon and no process runs.
 */
export function mountChatToggleFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  initTheme();
  initClientSettings();
  updateClientSettings({ projectBasedLayout: false, agentSessionView: 'chat' });
  // Opt-in layouts for the narrow pane check (K20): `?lone` shows the agent tab
  // alone in its pane, `?panels` opens both side panels and `?settings` serves
  // the chat's model and effort, so its header shows. The default is the two-tab
  // pane with both panels collapsed and no header that every other check uses.
  const options = new URLSearchParams(location.search);
  const lone = options.has('lone');
  const panels = options.has('panels');
  const settings = options.has('settings');
  const base = {
    project_id: project.id,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    agent_session_ref: null,
    skip_permissions: false,
    created_at: profile.created_at,
    updated_at: profile.created_at,
    last_activity_at: profile.created_at,
  };
  const agent = sessionSchema.parse({
    ...base,
    id: '00000000-0000-4000-8000-0000000000c1',
    account_id: 1,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_mode: 'interactive',
    title: 'Synthetic Claude session',
    status: 'waiting_input',
  });
  const shell = sessionSchema.parse({
    ...base,
    id: '00000000-0000-4000-8000-0000000000c2',
    account_id: null,
    kind: 'terminal',
    agent_type: null,
    title: 'Synthetic shell',
    status: 'running',
  });
  const allSessions = [agent, shell];

  const sent: WsClientMessage[] = [];
  const sockets: EventTarget[] = [];
  // Chat attachments (C27): every upload request, a switch that holds replies until released,
  // and whether the next reply says `uploads/` is tracked.
  const uploads: { search: string; files: { name: string; size: number }[] }[] = [];
  let holding = false;
  let held: (() => void)[] = [];
  let tracked = false;
  // Resume requests (one Resume per view): a count, and a switch that holds the reply.
  let resumes = 0;
  let holdingResume = false;
  let resumeHeld: (() => void)[] = [];
  // Whether a resume is refused because the conversation is live in the shell's placement,
  // and the router's current path, so the check sees where a Resume navigates.
  let resumeLive = false;
  let path = '';
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body, signal) => {
      const route = new URL(path, 'http://preview').pathname;
      if (method === 'POST' && route === `/api/worktrees/${agent.id}/upload`) {
        const files = (body as FormData).getAll('files') as File[];
        uploads.push({
          search: new URL(path, 'http://preview').search,
          files: files.map((file) => ({ name: file.name, size: file.size })),
        });
        // A held reply ends early on abort, as `fetch` does.
        if (holding)
          await new Promise<void>((resolve, reject) => {
            held.push(resolve);
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        signal?.throwIfAborted();
        return Response.json(
          {
            files: files.map((file) => ({ path: `uploads/${file.name}`, size: file.size })),
            uploads_tracked: tracked,
          },
          { status: 201 },
        );
      }
      if (method === 'POST' && route === `/api/sessions/${agent.id}/resume`) {
        resumes += 1;
        if (holdingResume) await new Promise<void>((resolve) => resumeHeld.push(resolve));
        if (resumeLive)
          return Response.json(
            {
              error: {
                code: 'conversation_live',
                message: 'This conversation is already running in another session',
                details: { existing_session_id: shell.id, existing_project_id: project.id },
              },
            },
            { status: 409 },
          );
        return Response.json(allSessions[0]);
      }
      if (settings && method === 'GET' && route === `/api/sessions/${agent.id}/agent-settings`)
        return Response.json({
          model: null,
          effort: null,
          choose: 'available',
          launch_options: {
            models: [
              { value: 'opus', label: 'Opus' },
              { value: 'sonnet', label: 'Sonnet' },
            ],
            efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
        });
      if (method === 'GET' && route === `/api/projects/${project.id}`)
        return Response.json({ project, sessions: allSessions });
      if (method === 'GET' && route === '/api/sessions') return Response.json(allSessions);
      const session = allSessions.find((s) => route === `/api/sessions/${s.id}`);
      if (method === 'GET' && session) return Response.json(session);
      return previewRequest(method, path, body);
    },
    // Terminal input through the installed transport, recorded as the `stdin`
    // frame it stands for (C16b), so the check sees each write exactly once.
    input: async (session, term, data) => {
      sent.push({ t: 'stdin', session, term, data });
    },
    socket: () => {
      const events = new EventTarget();
      sockets.push(events);
      const reply = (message: unknown) =>
        queueMicrotask(() =>
          events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
        );
      const socket: FrontendSocket = {
        readyState: WebSocket.OPEN,
        send: (data) => {
          const message = JSON.parse(data) as WsClientMessage;
          sent.push(message);
          if (message.t !== 'attach') return;
          const label = message.session === agent.id ? 'claude' : 'shell';
          reply({
            t: 'replay',
            session: message.session,
            term: message.term,
            data: `synthetic ${label} screen\r\n`,
            ...(message.observe ? { cols: 100, rows: 30 } : {}),
          });
        },
        close: () => undefined,
        addEventListener: (type, listener) =>
          events.addEventListener(type, listener as EventListener),
      };
      queueMicrotask(() => {
        events.dispatchEvent(new Event('open'));
        events.dispatchEvent(
          new MessageEvent('message', { data: JSON.stringify({ t: 'authenticated' }) }),
        );
      });
      return socket;
    },
  });
  tokenStore.set('synthetic-only');
  profileStore.set(profile.id);
  sessionStorage.setItem(
    workingSetKey(profile.id),
    JSON.stringify(
      uiStateSnapshotSchema.parse({
        layout_mode: 'profile',
        layout_tree: makeLeaf(
          lone
            ? [{ type: 'terminal', session: agent.id }]
            : [
                { type: 'terminal', session: agent.id },
                { type: 'terminal', session: shell.id },
              ],
          `term:${agent.id}`,
        ),
        sidebar_collapsed: !panels,
        sessions_collapsed: !panels,
        session_order: allSessions.map((s) => s.id),
      }),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function PathProbe() {
    const { pathname } = useLocation();
    useEffect(() => {
      path = pathname;
    }, [pathname]);
    return null;
  }
  // Status broadcasts reach the session rows, as the shell layout does in the app.
  wsManager.onStatus((event) => applySessionStatus(client, event));
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <NewSessionProvider>
          <MemoryRouter initialEntries={[`/project/${project.id}`]} useTransitions={false}>
            <PathProbe />
            <HotkeysHost />
            <CommandPalette />
            <Routes>
              <Route path="/project/:id" element={<Workspace />} />
              <Route path="/project/:id/session/:sid" element={<Workspace />} />
            </Routes>
          </MemoryRouter>
        </NewSessionProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    agent: agent.id,
    shell: shell.id,
    /** Every client message so far, oldest first. */
    sent: () => sent.map((message) => ({ ...message })),
    /** The gateway's close when a runtime terminal changes (1012), as on every resume. */
    drop: () =>
      sockets.at(-1)?.dispatchEvent(new CloseEvent('close', { code: 1012, reason: 'restart' })),
    state: () => JSON.parse(sessionStorage.getItem(workingSetKey(profile.id))!),
    /** Settings, Appearance, "Reduced animation and motion". */
    reduceMotion: (reduceMotion: boolean) => updateClientSettings({ reduceMotion }),
    /** The app's own theme switch, so the terminal's colours follow too. */
    theme: (value: 'light' | 'dark') => applyTheme(value),
    /** Output from the agent terminal on the current socket, as Claude would draw it. */
    output: (data: string) =>
      sockets.at(-1)?.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({ t: 'output', session: agent.id, term: 'agent', data }),
        }),
      ),
    /** The draft guard (C16a) on the warm agent terminal. */
    readDraft: () => readTerminalDraft(agent.id, 'agent', 'claude-code'),
    /** Every `stdin` frame sent to the agent terminal, oldest first (C16b). */
    writes: () =>
      sent.flatMap((message) =>
        message.t === 'stdin' && message.session === agent.id ? [message.data] : [],
      ),
    /** Every attachment upload so far (C27): its query and the files it carried. */
    uploads: () => uploads.map((upload) => ({ ...upload, files: [...upload.files] })),
    /** Holds upload replies until `releaseUploads`. */
    holdUploads: (on: boolean) => {
      holding = on;
    },
    releaseUploads: () => {
      const waiting = held;
      held = [];
      for (const resolve of waiting) resolve();
    },
    /** Whether the next upload reply says `uploads/` is tracked in the worktree. */
    trackUploads: (on: boolean) => {
      tracked = on;
    },
    /** How many resume requests reached the host. */
    resumes: () => resumes,
    /** Holds resume replies until `releaseResume`. */
    holdResume: (on: boolean) => {
      holdingResume = on;
    },
    releaseResume: () => {
      const waiting = resumeHeld;
      resumeHeld = [];
      for (const resolve of waiting) resolve();
    },
    /** Refuses resumes with 409 `conversation_live`, naming the shell's placement. */
    resumeLive: (on: boolean) => {
      resumeLive = on;
    },
    /** The router's current path. */
    path: () => path,
    project: project.id,
    /** A status broadcast for the agent session, as the daemon sends one. */
    status: (status: 'starting' | 'running' | 'waiting_input' | 'exited') => {
      allSessions[0] = sessionSchema.parse({ ...allSessions[0], status });
      sockets.at(-1)?.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            t: 'status',
            session: agent.id,
            status,
            last_activity_at: profile.created_at,
          }),
        }),
      );
    },
  };
}
