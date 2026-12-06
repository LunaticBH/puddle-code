import { createRoot } from 'react-dom/client';
import { useMemo, useState } from 'react';
import type { Session } from '@puddle/shared';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatSession } from '../../src/dev/preview/data';
import { useChatTranscript } from '../../src/features/chat/queries';
import { buildTurns } from '../../src/features/chat/state/turns';
import '../../src/styles/app.css';

/**
 * The chat store and turns against the preview's synthetic transcript
 * (chat-mode C8). Until the chat renders (C9) this page lists turns and items
 * by kind with data attributes a browser script can read. Synthetic data only,
 * no daemon and no socket.
 */
function ChatFixture({ initial }: { initial: Session }) {
  const [session, setSession] = useState(initial);
  const { snapshot, store } = useChatTranscript(session);
  const turns = useMemo(
    () => buildTurns(snapshot.entries, snapshot.events),
    [snapshot.entries, snapshot.events],
  );
  // Exposed for scripts: a status change is the store's hint until C11.
  Object.assign(window, {
    chatFixture: {
      snapshot,
      hint: () =>
        setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() })),
      older: () => store?.loadOlder(),
    },
  });
  return (
    <main
      data-chat-status={snapshot.status}
      data-chat-entries={snapshot.entries.length}
      className="mx-auto max-w-[46rem] p-6 text-sm text-fg"
    >
      {snapshot.error ? <p data-chat-error>{snapshot.error}</p> : null}
      <ol>
        {turns.map((turn) => (
          <li key={turn.id} data-turn={turn.id} data-turn-role={turn.role} className="py-2">
            <ul>
              {turn.items.map((item) => (
                <li key={item.id} data-item={item.id} data-item-kind={item.kind}>
                  {item.kind}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </main>
  );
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
  createRoot(document.getElementById('root')!).render(<ChatFixture initial={chatSession} />);
  return { session: chatSession.id };
}
