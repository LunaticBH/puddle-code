import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { transcriptPageSchema, type Session, type TranscriptEntry } from '@puddle/shared';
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
 * The chat's prompt card (chat-mode C25) against a fixture answer route.
 * Synthetic data only, no daemon and no socket. The conversation ran one
 * `npm test` (digest A) and waits on a second (digest B) and a `Read`.
 * `update` changes the session as an `agent-prompt` or status broadcast
 * would, `reply` queues the answer route's next replies, and `answers`
 * lists every answer request. `?old` stands for a fork 60 host, which
 * reports prompts but cannot answer them.
 */

export const PROMPT_DIGESTS = Object.freeze({ ran: 'a'.repeat(64), open: 'b'.repeat(64) });

/** One queued reply of the answer route: `sent`, or an error status and code. */
type AnswerReply = 'sent' | { status: number; code: string } | 'hang';

const answers: Array<{ path: string; body: unknown }> = [];
const replies: AnswerReply[] = [];

const entries: TranscriptEntry[] = [
  chatEntry.user('pq0', 0, 'Run the tests, then read the readme.'),
  chatEntry.assistant('pa1', 1, 'I will run the tests first.', 'msg-p1'),
  chatEntry.toolCall('pc2', 2, 'tool-ran', 'Bash', 'npm test', 'msg-p1', {
    input_sha256: PROMPT_DIGESTS.ran,
  }),
  chatEntry.toolResult('pr3', 3, 'tool-ran', '12 passed'),
  chatEntry.assistant('pa4', 4, 'Once more with coverage, then the readme.', 'msg-p2'),
  chatEntry.toolCall('pc5', 5, 'tool-open', 'Bash', 'npm test -- --coverage', 'msg-p2', {
    input_sha256: PROMPT_DIGESTS.open,
  }),
  chatEntry.toolCall('pc6', 6, 'tool-read', 'Read', 'README.md', 'msg-p2'),
];

function ChatPromptFixture({
  initial,
  answersSupported,
}: {
  initial: Session;
  answersSupported: boolean;
}) {
  const [session, setSession] = useState(initial);
  const [terminalShown, setTerminalShown] = useState(0);
  Object.assign(window, {
    chatPrompt: {
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      update: (patch: Partial<Session>) =>
        setSession((current) => {
          const next = { ...current, ...patch, last_activity_at: new Date().toISOString() };
          // `undefined` stands for a field the host left out (prompts unknown).
          for (const [key, value] of Object.entries(patch))
            if (value === undefined) delete (next as Record<string, unknown>)[key];
          return next;
        }),
      reply: (...next: AnswerReply[]) => replies.push(...next),
      answers: () => answers.map((answer) => ({ ...answer })),
      terminalShown: () => terminalShown,
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatPane
        session={session}
        readOnly={false}
        promptAnswers={answersSupported}
        onShowTerminal={() => setTerminalShown((count) => count + 1)}
      />
    </main>
  );
}

export function mountChatPromptFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const search = new URLSearchParams(window.location.search);
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'POST' && path.endsWith('/prompt/answer')) {
        answers.push({ path, body });
        const reply = replies.shift() ?? 'sent';
        if (reply === 'hang') return new Promise<Response>(() => undefined);
        if (reply === 'sent') return Response.json({ sent: true });
        return Response.json(
          { error: { code: reply.code, message: 'Fixture refusal' } },
          { status: reply.status },
        );
      }
      if (method !== 'GET') throw new Error(`Prompt fixture sends no ${method}`);
      return previewRequest(method, path, body);
    },
    socket: () => {
      throw new Error('Prompt fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  applyTheme('dark');
  acquireChatStore(chatSession.id, async (query) => {
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  // The session waits with no prompt known until the script reports one.
  const initial: Session = { ...chatSession, status: 'waiting_input', pending_prompt: null };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <ChatPromptFixture initial={initial} answersSupported={!search.has('old')} />
    </QueryClientProvider>,
  );
  return { session: chatSession.id };
}
