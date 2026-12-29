import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { PeerChat, Session } from '@puddle/shared';
import { Disclosure } from '../../components/ui/disclosure';
import { usePassiveSessionsSelect, useSessionAction } from '../../lib/queries/queries';
import { toastError } from '../../lib/transport/errors';
import { SessionGlyph } from '../status/SessionGlyph';
import { sessionPeersKey, sessionPeersQuery, stopSessionPeers } from '../peers/peer-api';
import { PEER_CHATS_COPY, peerChildren } from '../peers/peer-view';

const LIVE = new Set<PeerChat['status']>(['starting', 'running', 'waiting_input']);

/**
 * "Chats this chat started (n)" (peer agents X22, roadmap 3.15): a closed
 * disclosure at the top of a caller's chat view, in the `SubagentGroup`
 * pattern. It shows only when the session list the window already holds
 * names a chat this one started, and `n` counts those. The list itself is
 * read from `GET /api/sessions/:id/peers` only while it is open, and read
 * again only when a pushed status of one of its chats changes. Nothing polls.
 */
export function PeerChats({ sessionId, readOnly }: { sessionId: string; readOnly: boolean }) {
  const select = useCallback(
    (sessions: Session[]) => peerChildren(sessions, sessionId),
    [sessionId],
  );
  const children = usePassiveSessionsSelect(select).data ?? [];
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const list = useQuery(sessionPeersQuery(sessionId, open));
  // A pushed status change of a listed chat makes the list stale. An open list
  // reads again at once, a closed one when it next opens.
  const signature = children
    .map((s) => `${s.id}:${s.status}:${s.peer?.owner_took_over === true ? 1 : 0}`)
    .join(',');
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    void qc.invalidateQueries({ queryKey: sessionPeersKey(sessionId) });
  }, [qc, sessionId, signature]);
  const [stopping, setStopping] = useState(false);
  if (children.length === 0) return null;

  const projectOf = new Map(children.map((s) => [s.id, s.project_id]));
  const chats = list.data?.chats ?? [];
  const anyLive = chats.some((chat) => LIVE.has(chat.status));
  const stopAll = () => {
    setStopping(true);
    stopSessionPeers(sessionId)
      .then(() => qc.invalidateQueries({ queryKey: ['sessions'] }))
      .catch(toastError)
      .finally(() => setStopping(false));
  };

  return (
    <Disclosure
      data-peer-chats={sessionId}
      className="chat-quiet py-1 text-xs"
      summaryClassName="chat-secondary"
      summary={PEER_CHATS_COPY.summary(children.length)}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {/* In the page while closed, so it shows in the frame the line opens. The read
          starts with the open state. */}
      <div data-peer-chats-list="" className="flex max-h-64 flex-col gap-0.5 overflow-y-auto py-1">
        {list.isError ? (
          <p className="text-fg-muted">{PEER_CHATS_COPY.failed}</p>
        ) : list.data === undefined ? (
          <p className="text-fg-muted">{PEER_CHATS_COPY.loading}</p>
        ) : chats.length === 0 ? (
          <p className="text-fg-muted">{PEER_CHATS_COPY.none}</p>
        ) : (
          chats.map((chat) => (
            <PeerChatRow
              key={chat.chat_id}
              chat={chat}
              projectId={projectOf.get(chat.chat_id) ?? null}
              readOnly={readOnly}
            />
          ))
        )}
        {list.data?.more ? <p className="text-fg-muted">{PEER_CHATS_COPY.more}</p> : null}
        {!readOnly && anyLive ? (
          <button
            type="button"
            data-peer-chats-stop-all=""
            disabled={stopping}
            onClick={stopAll}
            className="self-start rounded-sm px-1 py-0.5 text-fg-secondary transition-colors hover:bg-elevated hover:text-fg disabled:opacity-50"
          >
            {PEER_CHATS_COPY.stopAll}
          </button>
        ) : null}
      </div>
    </Disclosure>
  );
}

/** One chat this chat started: glyph, title, account, model and effort, status and Stop. */
function PeerChatRow({
  chat,
  projectId,
  readOnly,
}: {
  chat: PeerChat;
  projectId: string | null;
  readOnly: boolean;
}) {
  const kill = useSessionAction('kill');
  const title = chat.title ?? 'A chat';
  const choice = [chat.model, chat.effort].filter((part) => part !== null).join(' · ');
  const notes = [
    chat.owner_took_over ? PEER_CHATS_COPY.takenOver : null,
    chat.unsent_prompt ? PEER_CHATS_COPY.unsent : null,
  ].filter((part) => part !== null);
  const details = [
    chat.account,
    choice === '' ? null : choice,
    chat.status.replace('_', ' '),
    ...notes,
  ]
    .filter((part) => part !== null)
    .join(' · ');
  return (
    <div
      data-peer-chat={chat.chat_id}
      className="group flex items-center gap-2 rounded-sm px-1 py-0.5 transition-colors hover:bg-elevated"
    >
      <SessionGlyph status={chat.status} agentType={chat.provider} />
      <span className="min-w-0 flex-1 truncate">
        {projectId === null ? (
          <span className="text-fg">{title}</span>
        ) : (
          <Link
            to={`/project/${projectId}/session/${chat.chat_id}`}
            className="text-fg hover:underline"
          >
            {title}
          </Link>
        )}
        <span className="text-fg-muted"> · {details}</span>
      </span>
      {!readOnly && LIVE.has(chat.status) ? (
        <button
          type="button"
          data-peer-chat-stop=""
          disabled={kill.isPending}
          onClick={() => kill.mutate(chat.chat_id, { onError: toastError })}
          className="shrink-0 rounded-sm px-1 text-fg-secondary transition-colors hover:bg-surface hover:text-fg disabled:opacity-50"
        >
          {PEER_CHATS_COPY.stop}
        </button>
      ) : null}
    </div>
  );
}
