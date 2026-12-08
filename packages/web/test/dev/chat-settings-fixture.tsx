import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  agentSettingsRequestSchema,
  transcriptPageSchema,
  type AgentSettings,
  type Session,
  type TranscriptEntry,
} from '@puddle/shared';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { applyTheme } from '../../src/lib/appearance/theme';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatSession } from '../../src/dev/preview/data';
import { chatEntry, previewTranscriptReply } from '../../src/dev/preview/chat';
import { acquireChatStore } from '../../src/features/chat/queries';
import { ChatPane } from '../../src/features/chat/ChatPane';
import '../../src/styles/app.css';

/**
 * The chat header's model and effort (chat-mode C29) against fixture routes.
 * Synthetic data only, no daemon and no socket. `requests` lists every call
 * to the agent settings and runtime routes and every terminal write in order,
 * `reply` queues the settings route's next PUT replies, `reply` with a status
 * refuses one, `append` adds an assistant reply and `update` changes the
 * session as a status broadcast would. `failRestart` makes the next restart
 * end with no observed outcome. `?old` stands for a selected runtime
 * release without `launchOptions: 1`, with a choice already stored.
 */

const FINGERPRINT = 'f'.repeat(64);
const catalogue = {
  models: [
    { value: 'fable', label: 'Fable' },
    { value: 'opus', label: 'Opus' },
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'haiku', label: 'Haiku' },
  ],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
} as NonNullable<AgentSettings['launch_options']>;

type Logged = { method: string; path: string; body?: unknown };
const requests: Logged[] = [];
const replies: Array<{ status: number; code: string }> = [];
const restartFailures: number[] = [];

const entries: TranscriptEntry[] = [
  chatEntry.user('su0', 0, 'Summarise the design notes.'),
  chatEntry.assistant('sa1', 1, 'The notes describe three layers.', 'msg-s1', {
    model: 'claude-opus-4-1',
  }),
];
// ?long: a transcript long enough to scroll under the header band (roadmap responsiveness L1).
if (new URLSearchParams(window.location.search).has('long')) {
  for (let i = 2; i < 60; i++)
    entries.push(
      i % 2 === 0
        ? chatEntry.user(`lu${i}`, i, `Question ${i} about the design notes.`)
        : chatEntry.assistant(
            `la${i}`,
            i,
            `Answer ${i}. ${'The notes describe three layers and how they meet. '.repeat(4)}`,
            `msg-l${i}`,
            { model: 'claude-opus-4-1' },
          ),
    );
}

function ChatSettingsFixture({ initial }: { initial: Session }) {
  const [session, setSession] = useState(initial);
  Object.assign(window, {
    chatSettings: {
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      update: (patch: Partial<Session>) =>
        setSession((current) => ({
          ...current,
          ...patch,
          last_activity_at: new Date().toISOString(),
        })),
      append: (id: string, seconds: number, model: string) => {
        entries.push(
          chatEntry.assistant(id, seconds, `A reply from ${model}.`, `msg-${id}`, { model }),
        );
        setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() }));
      },
      reply: (status: number, code: string) => replies.push({ status, code }),
      failRestart: () => restartFailures.push(1),
      requests: () => requests.map((request) => ({ ...request })),
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatPane session={session} readOnly={false} agentSettings onShowTerminal={() => {}} />
    </main>
  );
}

export function mountChatSettingsFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const old = new URLSearchParams(window.location.search).has('old');
  let settings: AgentSettings = old
    ? { model: 'opus', effort: 'max', choose: 'runtime_outdated', launch_options: catalogue }
    : { model: null, effort: null, choose: 'available', launch_options: catalogue };
  const session: Session = {
    ...chatSession,
    status: 'waiting_input',
    pending_prompt: null,
    ...(settings.model ? { agent_model: settings.model } : {}),
    ...(settings.effort ? { agent_effort: settings.effort } : {}),
  };
  const base = `/api/sessions/${chatSession.id}`;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      const route = new URL(path, 'http://fixture').pathname;
      if (route === `${base}/agent-settings` || route.startsWith(`${base}/runtime`))
        requests.push({ method, path: route, ...(body === undefined ? {} : { body }) });
      if (route === `${base}/agent-settings` && method === 'GET') return Response.json(settings);
      if (route === `${base}/agent-settings` && method === 'PUT') {
        const refusal = replies.shift();
        if (refusal)
          return Response.json(
            { error: { code: refusal.code, message: 'Fixture refusal' } },
            { status: refusal.status },
          );
        const request = agentSettingsRequestSchema.parse(body);
        settings = { ...settings, ...request };
        return Response.json(settings);
      }
      if (route === `${base}/runtime` && method === 'GET')
        return Response.json({
          runtime: {
            id: '11111111-0000-4000-8000-000000000001',
            version: '0.4.1',
            protocol: { major: 1, minor: 2 },
            connected: true,
            lifetime: 'service',
            terminals: [{ term: 'agent' }],
          },
          installed: { version: '0.4.1', protocol: { major: 1, minor: 2 } },
          restart: { available: true, fingerprint: FINGERPRINT },
        });
      if (route === `${base}/runtime/restart` && method === 'POST') {
        // A restart whose outcome the browser never learns, as after a lost reply.
        if (restartFailures.shift())
          return Response.json(
            { error: { code: 'runtime_unavailable', message: 'Fixture refusal' } },
            { status: 502 },
          );
        return Response.json(session);
      }
      if (method !== 'GET') throw new Error(`Settings fixture sends no ${method} ${route}`);
      return previewRequest(method, path, body);
    },
    socket: () => {
      throw new Error('Settings fixture has no socket');
    },
    input: async (_session, term, data) => {
      requests.push({ method: 'INPUT', path: term, body: data });
    },
  });
  tokenStore.set('synthetic-only');
  applyTheme('dark');
  acquireChatStore(chatSession.id, async (query) => {
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const page = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...page,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <ChatSettingsFixture initial={session} />
    </QueryClientProvider>,
  );
  return { session: chatSession.id };
}
