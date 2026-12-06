import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import {
  transcriptPageSchema,
  type Session,
  type TranscriptEntry,
  type TranscriptEvent,
  type WsClientMessage,
  type WsServerMessage,
} from '@puddle/shared';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { wsManager } from '../../src/lib/transport/ws';
import type { ChatPageQuery } from '../../src/features/chat/state/chat-store';
import { tokenStore } from '../../src/lib/transport/auth';
import { applyTheme } from '../../src/lib/appearance/theme';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatSession } from '../../src/dev/preview/data';
import { chatEntry, fixtureAt, previewTranscriptReply } from '../../src/dev/preview/chat';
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
 * With `?live` as well, a recording fixture socket carries the transcript's WS
 * hints (C11) to the real WebSocket manager. With `?markers` it reads a short
 * conversation with every kind of marker (C12), and `mark` records one more.
 */
function ChatFixture({
  initial,
  conversation,
  live,
}: {
  initial: Session;
  conversation: LongConversation;
  live: LiveSocket | null;
}) {
  const [session, setSession] = useState(initial);
  const hint = () =>
    setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() }));
  // Exposed for scripts. Without `?live` a status change is the store's hint,
  // as on a host before 28.47. With it the fixture socket sends the
  // transcript's own WS hints, through the real WebSocket manager.
  const changed = () => {
    if (live) live.send({ t: 'transcript-changed', session: session.id });
    else hint();
  };
  Object.assign(window, {
    chatFixture: {
      hint,
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      /** Appends `count` synthetic entries to the long conversation, then hints. */
      append: (count: number) => {
        conversation.append(count);
        changed();
      },
      /** Appends without a hint, as while the socket is down. */
      appendQuietly: (count: number) => conversation.append(count),
      /** Replaces the conversation, then sends `transcript-reset`. */
      replace: (count: number) => {
        conversation.replace(count);
        live?.send({ t: 'transcript-reset', session: session.id, reason: 'replaced' });
      },
      /** Page requests so far, oldest first. */
      requests: () => conversation.requests.map((query) => ({ ...query })),
      /** Client messages so far, oldest first. */
      sent: () => live?.sent.map((message) => ({ ...message })) ?? [],
      /** The gateway's close when a runtime terminal changes (1012), as on every resume. */
      drop: () => live?.drop(),
      sockets: () => live?.count() ?? 0,
      /** From now on the fixture daemon refuses subscriptions as busy. */
      refuse: () => {
        if (live) live.refuse = true;
      },
      /**
       * Records a `/clear` switch after the last line, with no new line, then
       * hints, as the daemon does for a followed session (C12).
       */
      mark: () => {
        conversation.mark?.();
        changed();
      },
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatPane session={session} readOnly={false} hints={live ? wsManager : null} />
    </main>
  );
}

interface LongConversation {
  append(count: number): void;
  replace(count: number): void;
  /** Records a placement event after the last line (the markers conversation only). */
  mark?(): void;
  requests: ChatPageQuery[];
}

interface LiveSocket {
  sent: WsClientMessage[];
  /** Refuse subscriptions as a host following 64 sessions does. */
  refuse: boolean;
  send(message: WsServerMessage): void;
  drop(): void;
  count(): number;
}

/**
 * A recording fixture socket for the real `wsManager`: it authenticates at
 * once, records every client message and lets the script send server hints.
 */
function liveSocket(): { live: LiveSocket; socket: () => FrontendSocket } {
  const sockets: EventTarget[] = [];
  const live: LiveSocket = {
    sent: [],
    refuse: false,
    send: (message) =>
      sockets.at(-1)?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
    drop: () =>
      sockets.at(-1)?.dispatchEvent(new CloseEvent('close', { code: 1012, reason: 'restart' })),
    count: () => sockets.length,
  };
  const socket = () => {
    const events = new EventTarget();
    sockets.push(events);
    const reply = (message: WsServerMessage) =>
      queueMicrotask(() =>
        events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
      );
    const frontend: FrontendSocket = {
      readyState: WebSocket.OPEN,
      send: (data) => {
        const message = JSON.parse(data) as WsClientMessage;
        live.sent.push(message);
        // The daemon answers each subscription once (28.47).
        if (message.t !== 'subscribe-transcript') return;
        const { session } = message;
        reply(
          live.refuse
            ? { t: 'transcript-unavailable', session, reason: 'busy' }
            : { t: 'transcript-subscribed', session },
        );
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
    return frontend;
  };
  return { live, socket };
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

/** A reply of a conversation that replaced the long one, ids `r<line>`. */
function replacedEntry(line: number): TranscriptEntry {
  return line % 2 === 0
    ? chatEntry.user(`rq${line}`, line, `Replaced question ${line}`)
    : chatEntry.assistant(`ra${line}`, line, `Replaced answer ${line}.`, `msg-ra${line}`);
}

/** Holds the session's chat store over the long conversation before the pane mounts. */
function holdLongConversation(): LongConversation {
  const entries = Array.from({ length: 700 }, (_, line) => longEntry(line));
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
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
  return {
    requests,
    append: (count) => {
      const replaced = entries[0]?.id.startsWith('r') ?? false;
      for (let index = 0; index < count; index += 1)
        entries.push(replaced ? replacedEntry(entries.length) : longEntry(entries.length));
    },
    replace: (count) => {
      const fresh = Array.from({ length: count }, (_, line) => replacedEntry(line));
      entries.splice(0, entries.length, ...fresh);
    },
  };
}

/**
 * A short conversation with every kind of marker (C12): resumed from an
 * earlier conversation, compacted, moved to another account and resumed, with
 * a conflict copy kept beside it. `mark` records a `/clear` after the last line.
 */
function holdMarkerConversation(): LongConversation {
  const entries: TranscriptEntry[] = [];
  for (let line = 0; line < 10; line += 1) {
    if (line === 4) entries.push(chatEntry.marker('mk-compact', line, 'compaction'));
    else if (line === 5)
      entries.push(chatEntry.marker('mk-summary', line, 'compact_summary', 'Synthetic summary'));
    else if (line % 2 === 0) entries.push(chatEntry.user(`mq${line}`, line, `Question ${line}`));
    else entries.push(chatEntry.assistant(`ma${line}`, line, `Answer ${line}.`, `msg-ma${line}`));
  }
  const events: TranscriptEvent[] = [
    { id: 1, at: fixtureAt(-1), marker: 'switched_from', cause: 'resume' },
    { id: 2, at: fixtureAt(5.5), marker: 'account_switch', from: 'Work', to: 'Home' },
    { id: 3, at: fixtureAt(7.5), marker: 'resumed' },
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search, events);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    const newest = query.before === undefined && query.after === undefined;
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
      conflict_copies: newest ? ['work'] : [],
    });
  });
  return {
    requests,
    append: () => undefined,
    replace: () => undefined,
    mark: () =>
      events.push({
        id: events.length + 1,
        at: fixtureAt(entries.length + 0.5),
        marker: 'switched_to',
        cause: 'clear',
      }),
  };
}

const noConversation: LongConversation = {
  requests: [],
  append: () => undefined,
  replace: () => undefined,
};

export function mountChatFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const search = new URLSearchParams(window.location.search);
  const live = search.has('live') ? liveSocket() : null;
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method !== 'GET') throw new Error(`Chat fixture sends no ${method}`);
      return previewRequest(method, path, body);
    },
    socket:
      live?.socket ??
      (() => {
        throw new Error('Chat fixture has no socket');
      }),
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  // The app applies a theme at boot. Mermaid reads its colours from the tokens.
  applyTheme('dark');
  const conversation = search.has('long')
    ? holdLongConversation()
    : search.has('markers')
      ? holdMarkerConversation()
      : noConversation;
  createRoot(document.getElementById('root')!).render(
    <ChatFixture initial={chatSession} conversation={conversation} live={live?.live ?? null} />,
  );
  return { session: chatSession.id };
}
