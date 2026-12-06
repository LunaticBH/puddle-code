import { createRoot } from 'react-dom/client';
import { useState } from 'react';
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
 * The chat pane against the preview's synthetic transcript (chat-mode C8, C9):
 * the real `ChatPane`, its store and its rendering, inside a box the size of a
 * pane. Synthetic data only, no daemon and no socket.
 *
 * With `?long` the pane reads a longer synthetic conversation of 700 entries
 * instead, which a script can append to, so the window's trimming can be seen.
 */
function ChatFixture({ initial, append }: { initial: Session; append: (count: number) => void }) {
  const [session, setSession] = useState(initial);
  const hint = () =>
    setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() }));
  // Exposed for scripts: a status change is the store's hint until C11.
  Object.assign(window, {
    chatFixture: {
      hint,
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      /** Appends `count` synthetic entries to the long conversation, then hints. */
      append: (count: number) => {
        append(count);
        hint();
      },
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatPane session={session} readOnly={false} />
    </main>
  );
}

/**
 * Line `line` of the long conversation, alternating question and answer. The
 * last answer of the first 700 lines ends with a diagram, which grows the
 * bottom of the conversation after it renders.
 */
function longEntry(line: number): TranscriptEntry {
  if (line === 699)
    return chatEntry.assistant(
      `la${line}`,
      line,
      'The flow ends here:\n\n```mermaid\ngraph TD\n  Ask --> Read\n  Read --> Answer\n  Answer --> Ask\n```',
      `msg-la${line}`,
    );
  return line % 2 === 0
    ? chatEntry.user(`lq${line}`, line, `Long question ${line}`)
    : chatEntry.assistant(`la${line}`, line, `Long answer ${line}.`, `msg-la${line}`);
}

/** Holds the session's chat store over the long conversation before the pane mounts. */
function holdLongConversation(): (count: number) => void {
  const entries = Array.from({ length: 700 }, (_, line) => longEntry(line));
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
  return (count) => {
    for (let index = 0; index < count; index += 1) entries.push(longEntry(entries.length));
  };
}

export function mountChatFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method !== 'GET') throw new Error(`Chat fixture sends no ${method}`);
      return previewRequest(method, path, body);
    },
    socket: () => {
      throw new Error('Chat fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  // The app applies a theme at boot. Mermaid reads its colours from the tokens.
  applyTheme('dark');
  const append = new URLSearchParams(window.location.search).has('long')
    ? holdLongConversation()
    : () => undefined;
  createRoot(document.getElementById('root')!).render(
    <ChatFixture initial={chatSession} append={append} />,
  );
  return { session: chatSession.id };
}
