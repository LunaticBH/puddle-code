import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { acquireChatStore, fetchTranscriptPage, releaseChatStore } from './queries';
import { ChatDisclosure } from './ChatDisclosure';
import { TurnList } from './MessageList';
import { subagentOpenKey } from './open-state';
import { EMPTY_CHAT_SNAPSHOT, type ChatStore } from './state/chat-store';
import { buildTurns, type ChatTool } from './state/turns';
import { SUBAGENT_TEXT, subagentNotice, subagentShown, subagentStoreKey } from './subagent';

/**
 * Where subagent conversations may open (chat-mode C18): the session, whether
 * its host pages them (fork 59), a value that changes when the session's own
 * conversation moved on, and whether this is already inside a subagent.
 * Without a provider no call offers its subagent. `onlyLine`, in a view with
 * no session (memory and history M10b), is the one line every subagent call
 * shows instead: nothing opens and the host is asked nothing.
 */
export interface ChatSubagentScope {
  sessionId: string;
  supported: boolean;
  version: string | null;
  nested: boolean;
  onShowTerminal?: () => void;
  onlyLine?: string;
}

export const ChatSubagentContext = createContext<ChatSubagentScope | null>(null);

/**
 * A subagent's own conversation under its call's result: one closed line
 * that opens to the subagent's turns. Nothing is asked of the host until that
 * line opens, as the details render only while open. A call still running,
 * or a host before fork 59, says so in one quiet line.
 */
export function SubagentGroup({ tool }: { tool: ChatTool }) {
  const scope = useContext(ChatSubagentContext);
  if (scope === null) return null;
  const offer = subagentShown(tool, scope);
  if (offer === 'none') return null;
  if (offer === 'fixed')
    return (
      <p data-chat-subagent-offer="conversation" className="text-fg-muted">
        {scope.onlyLine}
      </p>
    );
  if (offer !== 'open' || tool.agent_id === null)
    return (
      <p data-chat-subagent-offer={offer} className="text-fg-muted">
        {SUBAGENT_TEXT[offer === 'open' ? 'missing' : offer]}
      </p>
    );
  return (
    <ChatDisclosure
      data-chat-subagent-line={tool.agent_id}
      summary={SUBAGENT_TEXT.summary}
      openKey={subagentOpenKey(tool.agent_id)}
    >
      <SubagentConversation scope={scope} agent={tool.agent_id} />
    </ChatDisclosure>
  );
}

const noSubscription = () => () => undefined;
const emptySnapshot = () => EMPTY_CHAT_SNAPSHOT;

function SubagentConversation({ scope, agent }: { scope: ChatSubagentScope; agent: string }) {
  const { sessionId, version } = scope;
  const key = subagentStoreKey(sessionId, agent);
  const [store, setStore] = useState<ChatStore | null>(null);
  useEffect(() => {
    // Two panes showing the same call share one store and one request.
    const held = acquireChatStore(key, (query, signal) =>
      fetchTranscriptPage(sessionId, query, signal, agent),
    );
    setStore(held);
    void held.ensureLoaded();
    return () => {
      setStore(null);
      releaseChatStore(key);
    };
  }, [key, sessionId, agent]);

  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noSubscription,
    store?.getSnapshot ?? emptySnapshot,
  );

  // A subagent writes no hints of its own. When the session's conversation
  // moves on, its subagent may have too, so one pull follows. Nothing polls.
  const seen = useRef(version);
  useEffect(() => {
    if (store === null || seen.current === version) return;
    seen.current = version;
    void store.pullNewer();
  }, [store, version]);

  const turns = useMemo(() => buildTurns(snapshot.entries), [snapshot.entries]);
  const inner = useMemo(() => ({ ...scope, nested: true }), [scope]);
  const notice = subagentNotice(snapshot);
  return (
    <section
      data-chat-subagent={agent}
      data-chat-subagent-status={snapshot.status}
      aria-label={SUBAGENT_TEXT.summary}
      className="flex min-w-0 flex-col gap-4 py-1 text-sm text-fg"
    >
      {notice !== null ? (
        <p data-chat-subagent-notice className="text-xs text-fg-muted">
          {notice}
        </p>
      ) : (
        <>
          {snapshot.older !== null ? (
            <button
              type="button"
              data-chat-subagent-earlier
              disabled={snapshot.loadingOlder}
              onClick={() => void store?.loadOlder()}
              className="chat-secondary cursor-pointer self-start rounded-md py-1 text-xs disabled:cursor-default"
            >
              {snapshot.loadingOlder ? SUBAGENT_TEXT.loadingEarlier : SUBAGENT_TEXT.earlier}
            </button>
          ) : null}
          <ChatSubagentContext.Provider value={inner}>
            <TurnList turns={turns} onShowTerminal={scope.onShowTerminal} />
          </ChatSubagentContext.Provider>
          {snapshot.status === 'ready' && !snapshot.atEnd ? (
            <button
              type="button"
              data-chat-subagent-newer
              onClick={() => void store?.showNewer()}
              className="chat-secondary cursor-pointer self-start rounded-md py-1 text-xs"
            >
              {SUBAGENT_TEXT.newer}
            </button>
          ) : null}
          {snapshot.error !== null ? (
            <p data-chat-subagent-error className="text-xs text-fg-muted">
              {snapshot.error}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
