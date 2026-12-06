import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { Session } from '@puddle/shared';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { tokenStore } from '../../src/lib/transport/auth';
import { applyTheme } from '../../src/lib/appearance/theme';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatSession } from '../../src/dev/preview/data';
import { ChatPane } from '../../src/features/chat/ChatPane';
import '../../src/styles/app.css';

/**
 * The chat pane against the preview's synthetic transcript (chat-mode C8, C9):
 * the real `ChatPane`, its store and its rendering, inside a box the size of a
 * pane. Synthetic data only, no daemon and no socket.
 */
function ChatFixture({ initial }: { initial: Session }) {
  const [session, setSession] = useState(initial);
  // Exposed for scripts: a status change is the store's hint until C11.
  Object.assign(window, {
    chatFixture: {
      hint: () =>
        setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() })),
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatPane session={session} readOnly={false} />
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
  // The app applies a theme at boot. Mermaid reads its colours from the tokens.
  applyTheme('dark');
  createRoot(document.getElementById('root')!).render(<ChatFixture initial={chatSession} />);
  return { session: chatSession.id };
}
