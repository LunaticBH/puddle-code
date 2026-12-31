import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import type { Session } from '@puddle/shared';
import { textAction } from '../../../components/ui/recipes';
import {
  fetchAllSessions,
  fetchProfileProjects,
  useAgents,
  useDaemonVersion,
} from '../../../lib/queries/queries';
import { cn } from '../../../lib/utils';
import { CHAT_READER_RETRY, ChatReader, type ChatReaderHandle } from '../../chat/ChatReader';
import type { ChatSubagentScope } from '../../chat/SubagentGroup';
import { EMPTY_CHAT_SNAPSHOT, type ChatStore } from '../../chat/state/chat-store';
import { buildTurns } from '../../chat/state/turns';
import { useCurrentProfileId } from '../../profile/profile-store';
import { useDocumentTitle } from '../../shell/title/document-title';
import { navigateProjectRoute } from '../../windows/navigation/project-actions';
import { desktopWindowContext } from '../../windows/window-context';
import { usePastChatsOffered } from '../archive/use-availability';
import { backTarget } from './back';
import { CONVERSATION_LINES, conversationWording, type ConversationState } from './messages';
import { CopyLink } from '../links/CopyLink';
import { PastChatLinksProvider } from '../links/provider';
import { conversationPath, readConversationReveal, validConversation } from './path';
import { conversationPlacement } from './placement';
import { conversationFetcher, createConversationStore, type ConversationFailure } from './store';
import '../../chat/chat.css';

const L = CONVERSATION_LINES;

/** The reveal's lines of this view, which never say "This chat". */
const REVEAL_LINES = Object.freeze({
  changed: L.revealChanged,
  busy: L.revealBusy,
  failed: L.revealFailed,
});

/** A subagent call shows one fixed line: this view opens no subagent conversation. */
const SUBAGENT_SCOPE: ChatSubagentScope = Object.freeze({
  sessionId: '',
  supported: false,
  version: null,
  nested: false,
  onlyLine: L.subagent,
});

const noSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY_CHAT_SNAPSHOT;

interface HeldStore {
  identity: string;
  store: ChatStore;
  lastFailure: () => ConversationFailure | null;
}

/**
 * A past conversation read through the history route, by its agent and ref
 * (memory and history M10b): read only, with no composer, no session control
 * and no saved reading place. It opens at the message router state names,
 * else at the newest page.
 */
export function ConversationView() {
  const params = useParams();
  const agent = params.agent ?? '';
  const ref = params.ref ?? '';
  const profileId = useCurrentProfileId();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const offered = usePastChatsOffered();
  const version = useDaemonVersion();
  const agents = useAgents({ cached: true });
  useDocumentTitle('page', 'Conversation');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const readerRef = useRef<ChatReaderHandle | null>(null);

  const valid = validConversation(agent, ref);
  const open = valid && offered.links && profileId !== null && profileId !== undefined;
  const identity = `${profileId}:${agent}:${ref}`;

  // The view's own store, made after the first commit so the root's ref is
  // attached before ChatReader mounts, and disposed with its identity.
  const [held, setHeld] = useState<HeldStore | null>(null);
  useEffect(() => {
    if (!open || !profileId) return;
    const fetcher = conversationFetcher(profileId, agent, ref);
    const store = createConversationStore(fetcher.fetchPage);
    setHeld({ identity, store, lastFailure: fetcher.lastFailure });
    return () => store.dispose();
  }, [open, profileId, agent, ref, identity]);
  const current = open && held?.identity === identity ? held : null;
  const store = current?.store ?? null;

  const snapshot = useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? store.getSnapshot : emptySnapshot,
  );
  const turns = useMemo(
    () => buildTurns(snapshot.entries, snapshot.events),
    [snapshot.entries, snapshot.events],
  );

  // Opening: the reveal router state names, once per location, else the newest page.
  const [own, setOwn] = useState<{ store: ChatStore; id: number; cursor: string } | null>(null);
  const clearing = useRef(false);
  const consumed = useRef(new Set<string>());
  useEffect(() => {
    if (!store) return;
    // The location this view made by clearing its reveal shows the same messages.
    if (clearing.current) {
      clearing.current = false;
      consumed.current.add(location.key);
      return;
    }
    const cursor = consumed.current.has(location.key)
      ? null
      : readConversationReveal(location.state);
    consumed.current.add(location.key);
    if (cursor === null) {
      void store.ensureLoaded();
      return;
    }
    setOwn({ store, id: store.revealAt(cursor), cursor });
    clearing.current = true;
    void navigate(location.pathname, { replace: true, state: null });
    // Only a new location or a new store opens again.
  }, [store, location.key]);
  const ownReveal = own !== null && own.store === store ? own : null;

  // Where this conversation has a chat: read once per conversation, never kept.
  const [lists, setLists] = useState<{
    identity: string;
    sessions: Session[] | null;
    projectIds: string[] | null;
  } | null>(null);
  useEffect(() => {
    if (!open || !profileId) return;
    let active = true;
    setLists({ identity, sessions: null, projectIds: null });
    fetchAllSessions(queryClient).then(
      (sessions) => {
        if (active) setLists((was) => (was?.identity === identity ? { ...was, sessions } : was));
      },
      () => undefined,
    );
    fetchProfileProjects(queryClient, profileId).then(
      (projects) => {
        if (active)
          setLists((was) =>
            was?.identity === identity
              ? { ...was, projectIds: projects.map((project) => project.id) }
              : was,
          );
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [open, profileId, identity, queryClient]);
  const placement =
    open && lists?.identity === identity
      ? conversationPlacement({
          agent,
          ref,
          sessions: lists.sessions,
          projectIds: lists.projectIds,
        })
      : ({ kind: 'unknown' } as const);

  const state: ConversationState = !valid
    ? 'invalid'
    : offered.linksState !== 'yes'
      ? offered.linksState
      : 'ready';
  const words = conversationWording({
    state,
    snapshot,
    lastFailure: current?.lastFailure() ?? null,
  });

  const retry = () => {
    if (!store) return;
    if (
      ownReveal !== null &&
      snapshot.reveal?.id === ownReveal.id &&
      snapshot.reveal.outcome === 'busy'
    ) {
      setOwn({ store, id: store.revealAt(ownReveal.cursor), cursor: ownReveal.cursor });
      return;
    }
    void store.loadNewest();
  };

  const back = () => {
    const target = backTarget({
      idx: (window.history.state as { idx?: unknown } | null)?.idx,
      identity: desktopWindowContext()?.identity,
    });
    if (target.kind === 'history') void navigate(-1);
    else if (target.kind === 'project') navigateProjectRoute(target.route);
    else void navigate('/', { replace: true });
  };

  const copyIds = useMemo(
    () => (profileId ? { profile: profileId, agent, ref } : null),
    [profileId, agent, ref],
  );

  const name = agents.data?.find((entry) => entry.id === agent)?.display_name ?? agent;

  return (
    <div ref={rootRef} data-conversation-view className="flex h-full flex-col">
      <div
        data-conversation-header
        className="mx-auto flex w-full max-w-[46rem] flex-wrap items-center gap-x-2 gap-y-1 px-6 py-2"
      >
        <button
          type="button"
          data-conversation-back
          onClick={back}
          className={cn(textAction, 'inline-flex items-center gap-1')}
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          {L.back}
        </button>
        {valid ? (
          <>
            <span data-conversation-agent className="text-sm text-fg">
              {name}
            </span>
            <span data-conversation-read-only className="text-xs text-fg-muted">
              {L.readOnly}
            </span>
          </>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {state === 'ready' && copyIds !== null && snapshot.entries.length > 0 ? (
            <CopyLink turns={turns} reader={readerRef} ids={copyIds} />
          ) : null}
          {placement.kind === 'chat' ? (
            <button
              type="button"
              data-conversation-open-chat
              onClick={() =>
                void navigate(
                  `/project/${placement.session.project_id}/session/${placement.session.id}`,
                )
              }
              className={textAction}
            >
              {L.openChat}
            </button>
          ) : placement.kind === 'none' ? (
            <span data-conversation-no-chat className="text-xs text-fg-muted">
              {L.noChat}
            </span>
          ) : null}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {store && current ? (
          <PastChatLinksProvider home={conversationPath(agent, ref)}>
            <ChatReader
              key={current.identity}
              store={store}
              snapshot={snapshot}
              viewKey={null}
              restoring={null}
              turns={turns}
              subagentScope={SUBAGENT_SCOPE}
              paneId="conversation"
              readOnly
              paneRef={rootRef}
              ownReveal={ownReveal?.id ?? null}
              terminalNotes={false}
              wording={{
                notice: words.notice,
                error: words.error,
                retry: words.retry ? retry : undefined,
                reveal: REVEAL_LINES,
              }}
              handle={readerRef}
            />
          </PastChatLinksProvider>
        ) : (
          <div
            className={cn(
              'flex h-full items-center justify-center py-10',
              words.retry && 'flex-col gap-2',
            )}
          >
            <p data-chat-notice className="max-w-sm text-center text-sm text-fg-muted">
              {words.notice}
            </p>
            {words.retry && state === 'failed' ? (
              <button
                type="button"
                data-chat-retry
                onClick={() => void version.refetch()}
                className={cn(textAction, 'self-center')}
              >
                {CHAT_READER_RETRY}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
