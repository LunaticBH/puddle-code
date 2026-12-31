import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import type {
  HistoryArchiveHeader,
  HistoryArchiveMessage,
  HistoryArchivePage,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import { wsManager } from '../../../lib/transport/ws';
import { anchorShift, pickAnchors, type ChatAnchor } from '../../chat/scroll-anchor';
import { markRevealed } from '../../chat/reveal/mark';
import { reducedMotion } from '../../../lib/appearance/motion';
import { useCurrentProfileId } from '../../profile/profile-store';
import { useDocumentTitle } from '../../shell/title/document-title';
import { ContinueAction } from '../continue/ContinueAction';
import { ArchivedPart } from './ArchivedPart';
import { ChatTable } from './ChatTable';
import { archiveErrorSentence, formatDate } from './archive-text';
import {
  emptyWindow,
  messagesIn,
  nextQuery,
  pastEnd,
  previousQuery,
  withPage,
  withRest,
  type MessageWindow,
} from './message-window';
import { PartChangedError, type RangeFetch } from './ranges';
import { readPage, readRange, type PageQuery } from './requests';
import { usePastChatsOffered } from './use-availability';
import '../../chat/chat.css';

/** The router state that opens the viewer at a message, read once and cleared. */
export interface ArchiveReveal {
  archiveReveal: number;
}

function revealOf(state: unknown): number | null {
  const value = (state as Partial<ArchiveReveal> | null)?.archiveReveal;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

const changed = (error: unknown) =>
  error instanceof ApiError && error.code === 'history_archive_changed';

/**
 * One archived chat, read-only (application 28.88, memory and history M7):
 * its header, its table of links and artifacts, and its messages a page at a
 * time with at most 600 in the page. Opens at message 1, or at the message a
 * one-shot router state names.
 */
export function ArchivedChat() {
  const profileId = useCurrentProfileId();
  const { uuid } = useParams();
  const offered = usePastChatsOffered();
  if (!profileId || !uuid) return null;
  if (!offered.archive) {
    return (
      <p className="mx-auto mt-16 max-w-md text-center text-sm text-fg-muted">
        The Claude app archive is not available on this connection.
      </p>
    );
  }
  return (
    <ChatView
      key={`${profileId}:${uuid}`}
      profileId={profileId}
      uuid={uuid}
      canImport={offered.import}
    />
  );
}

type Edge = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; error: unknown };

function ChatView({
  profileId,
  uuid,
  canImport,
}: {
  profileId: string;
  uuid: string;
  canImport: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [header, setHeader] = useState<HistoryArchiveHeader | null>(null);
  useDocumentTitle('page', header?.title || 'Claude app chat');
  const [held, setHeld] = useState<MessageWindow>(emptyWindow);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [failure, setFailure] = useState<unknown>(null);
  const [reloaded, setReloaded] = useState(false);
  /** A reveal past the chat's end: the number asked for, said once. */
  const [beyond, setBeyond] = useState<number | null>(null);
  /** Where the last open asked to start, kept for Retry after the reveal state is cleared. */
  const opening = useRef<number | null>(null);
  const [after, setAfter] = useState<Edge>({ kind: 'idle' });
  const [before, setBefore] = useState<Edge>({ kind: 'idle' });
  const [rests, setRests] = useState<Record<number, Edge>>({});
  const scroller = useRef<HTMLDivElement | null>(null);
  const anchors = useRef<ChatAnchor[] | null>(null);
  const aborts = useRef(new Set<AbortController>());
  const generation = useRef(0);
  /** Bumped by every open, so parts start afresh from the page just read. */
  const [epoch, setEpoch] = useState(0);
  /**
   * An import changed the archive since this chat was read: offsets in the
   * held page may now point into another version of the chat file.
   */
  const [stale, setStale] = useState(false);
  const staleRef = useRef(false);

  useEffect(
    () => () => {
      for (const controller of aborts.current) controller.abort();
    },
    [],
  );

  // Only while this chat is open, and nothing polls.
  useEffect(
    () =>
      wsManager.onHistory((event) => {
        if (event.t !== 'history-changed' || event.profile_id !== profileId) return;
        staleRef.current = true;
        setStale(true);
      }),
    [profileId],
  );

  /** One page read, aborted on unmount. */
  const read = useCallback(
    async (query: PageQuery) => {
      const controller = new AbortController();
      aborts.current.add(controller);
      try {
        return await readPage(profileId, uuid, query, controller.signal);
      } finally {
        aborts.current.delete(controller);
      }
    },
    [profileId, uuid],
  );

  // A Show all or download in progress stops at its next range once the
  // archive changed, and a range answered after the change is not joined.
  const fetchRange: RangeFetch = useCallback(
    async (range, signal) => {
      if (staleRef.current) throw new PartChangedError();
      const reply = await readRange(profileId, uuid, range, signal);
      if (staleRef.current) throw new PartChangedError();
      return reply;
    },
    [profileId, uuid],
  );

  /** Where the reader is, kept across a change of the held messages. */
  const keepPlace = () => {
    const element = scroller.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const boxes = Array.from(element.querySelectorAll<HTMLElement>('[data-archive-message]')).map(
      (node) => {
        const box = node.getBoundingClientRect();
        return { id: node.dataset.archiveMessage!, top: box.top - top, bottom: box.bottom - top };
      },
    );
    anchors.current = pickAnchors(boxes, element.clientHeight);
  };

  useLayoutEffect(() => {
    const element = scroller.current;
    const held = anchors.current;
    anchors.current = null;
    if (!element || !held) return;
    const top = element.getBoundingClientRect().top;
    const shift = anchorShift(held, (id) => {
      const node = element.querySelector<HTMLElement>(`[data-archive-message="${id}"]`);
      return node ? node.getBoundingClientRect().top - top : null;
    });
    if (shift !== 0) element.scrollTop += shift;
  }, [held]);

  // A reveal puts its message at the top once it is in the page. The message
  // the router state named is highlighted as a chat reveal's is (M10a), once.
  const revealing = useRef<number | null>(null);
  const named = useRef<number | null>(null);
  const clearMark = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const number = revealing.current;
    if (number === null) return;
    revealing.current = null;
    clearMark.current?.();
    clearMark.current = null;
    const node = scroller.current?.querySelector(`[data-archive-message="${number}"]`);
    node?.scrollIntoView({ block: 'start' });
    if (node && number === named.current && scroller.current)
      clearMark.current = markRevealed(node, scroller.current, { reduced: reducedMotion() });
    named.current = null;
  }, [held]);
  useEffect(() => () => clearMark.current?.(), []);

  /** Opens the chat at a message (or 1), replacing what is held. */
  const open = useCallback(
    (from: number | null, again: boolean) => {
      const mine = ++generation.current;
      opening.current = from;
      // A change that arrives while this read runs marks it stale again.
      staleRef.current = false;
      setStale(false);
      setStatus('loading');
      setBeyond(null);
      const shown = (page: HistoryArchivePage, at: number | null) => {
        setHeader(page.chat);
        setHeld(withPage(emptyWindow(), page, 'after'));
        setAfter({ kind: 'idle' });
        setBefore({ kind: 'idle' });
        setRests({});
        setEpoch((current) => current + 1);
        setStatus('ready');
        if (scroller.current) scroller.current.scrollTop = 0;
        revealing.current = at;
      };
      read(from === null ? {} : { from })
        .then(async (page) => {
          if (mine !== generation.current) return;
          // A number past the end (the chat was imported again, shorter):
          // open at its last page and say so, never "no messages".
          const last = from !== null ? pastEnd(page) : null;
          if (!last) {
            shown(page, from);
            return;
          }
          const end = await read(last);
          if (mine !== generation.current) return;
          setBeyond(from);
          shown(end, null);
          // The last page sits at the bottom, where the chat ends.
          revealing.current = end.last;
        })
        .catch((error: unknown) => {
          if (mine !== generation.current) return;
          // The chat changed under the read: read it once more, then say so.
          if (changed(error) && !again) {
            setReloaded(true);
            open(from, true);
            return;
          }
          setFailure(error);
          setStatus('failed');
        });
    },
    [read],
  );

  // The reveal travels in router state, never the address: read it once and
  // clear it, so a reload or Back opens where the address says.
  const reveal = revealOf(location.state);
  const clearing = useRef(false);
  useEffect(() => {
    // The location this view made by clearing the reveal shows the same messages.
    if (clearing.current) {
      clearing.current = false;
      return;
    }
    named.current = reveal;
    open(reveal, false);
    if (reveal !== null) {
      clearing.current = true;
      void navigate(location.pathname, { replace: true, state: null });
    }
    // Only a new location (a link to a message in this chat) reopens.
  }, [location.key]);

  const edge = (side: 'after' | 'before') => {
    const query = side === 'after' ? nextQuery(held) : previousQuery(held);
    const state = side === 'after' ? after : before;
    const set = side === 'after' ? setAfter : setBefore;
    if (!query || state.kind === 'loading' || status !== 'ready') return;
    const mine = generation.current;
    set({ kind: 'loading' });
    read(query).then(
      (page) => {
        if (mine !== generation.current) return;
        keepPlace();
        setHeld((current) => withPage(current, page, side));
        set({ kind: 'idle' });
      },
      (error: unknown) => {
        if (mine !== generation.current) return;
        if (changed(error)) {
          // Read again from the first held message, once.
          setReloaded(true);
          named.current = null;
          open(messagesIn(held)[0]?.number ?? null, true);
          return;
        }
        set({ kind: 'failed', error });
      },
    );
  };

  const showRest = (message: HistoryArchiveMessage) => {
    if (!message.rest) return;
    const number = message.number;
    const mine = generation.current;
    setRests((current) => ({ ...current, [number]: { kind: 'loading' } }));
    read({ from: number, part: message.rest.part }).then(
      (page) => {
        if (mine !== generation.current) return;
        setHeld((current) => withRest(current, number, page));
        setRests((current) => ({ ...current, [number]: { kind: 'idle' } }));
      },
      (error: unknown) => {
        if (mine !== generation.current) return;
        setRests((current) => ({ ...current, [number]: { kind: 'failed', error } }));
      },
    );
  };

  // Page as the scroll nears either end of the held messages. Checked on
  // scroll and after each change, never on a timer.
  const check = () => {
    const element = scroller.current;
    if (!element || status !== 'ready') return;
    const margin = element.clientHeight;
    if (element.scrollTop + element.clientHeight > element.scrollHeight - margin) edge('after');
    else if (element.scrollTop < margin) edge('before');
  };
  useLayoutEffect(() => {
    if (after.kind === 'idle' && before.kind === 'idle') check();
  });

  const revealMessage = (number: number) => {
    const node = scroller.current?.querySelector(`[data-archive-message="${number}"]`);
    if (node) node.scrollIntoView({ block: 'start' });
    else
      void navigate(location.pathname, {
        state: { archiveReveal: number } satisfies ArchiveReveal,
      });
  };

  const messages = messagesIn(held);
  /** Reads the chat again from its first held message. */
  const reload = () => {
    named.current = null;
    open(messages[0]?.number ?? opening.current, false);
  };

  return (
    <div data-archive-chat={uuid} className="flex h-full flex-col">
      <div
        ref={scroller}
        onScroll={check}
        data-archive-chat-scroller=""
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-6">
          <Link
            to="/archive"
            className="flex w-fit items-center gap-1 text-xs text-fg-muted transition-colors hover:text-fg"
          >
            <ArrowLeft className="size-3.5" />
            Claude app chats
          </Link>
          {header && <Header header={header} profileId={profileId} uuid={uuid} />}
          {header && (
            <ChatTable
              profileId={profileId}
              header={header}
              canImport={canImport}
              onMessage={revealMessage}
            />
          )}
          {stale && status === 'ready' && (
            <p data-archive-stale="" className="text-xs text-fg-muted">
              An import changed the archive since this chat was read, so it may differ now.{' '}
              <button type="button" className="text-fg underline" onClick={reload}>
                Reload
              </button>
            </p>
          )}
          {reloaded && (
            <p data-archive-reloaded="" className="text-xs text-fg-muted">
              The chat changed while it was read, so Puddle read it again.
            </p>
          )}
          {status === 'loading' && !header && (
            <p className="text-sm text-fg-muted">Reading the chat</p>
          )}
          {status === 'failed' && (
            <p data-archive-error="" className="text-sm text-fg-secondary">
              {archiveErrorSentence(failure)}{' '}
              <button
                type="button"
                data-archive-retry=""
                className="text-fg underline"
                // The open that failed, at the message it asked for: the
                // reveal's router state is already cleared.
                onClick={() => open(opening.current, false)}
              >
                Retry
              </button>
            </p>
          )}
          {status === 'ready' && (
            <>
              <EdgeLine
                edge={before}
                more={previousQuery(held) !== null}
                label={`Earlier messages`}
                onLoad={() => edge('before')}
              />
              {header && messages.length === 0 && held.total === 0 && (
                <p className="text-sm text-fg-muted">This chat has no messages.</p>
              )}
              <ol key={epoch} data-archive-messages="" className="flex flex-col gap-5">
                {messages.map((message) => (
                  <Message
                    key={message.number}
                    message={message}
                    fetch={fetchRange}
                    rest={rests[message.number] ?? { kind: 'idle' }}
                    onRest={() => showRest(message)}
                    onReload={reload}
                  />
                ))}
              </ol>
              {/* Below the list, where a reveal past the end leaves the reader. */}
              {beyond !== null && header && (
                <p data-archive-beyond="" className="text-xs text-fg-muted">
                  Message {beyond.toLocaleString('en-GB')} is past the end of this chat, which has{' '}
                  {held.total.toLocaleString('en-GB')} {held.total === 1 ? 'message' : 'messages'}.
                  It opens at its last message.
                </p>
              )}
              <EdgeLine
                edge={after}
                more={nextQuery(held) !== null}
                label="Later messages"
                onLoad={() => edge('after')}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function EdgeLine({
  edge,
  more,
  label,
  onLoad,
}: {
  edge: Edge;
  more: boolean;
  label: string;
  onLoad: () => void;
}) {
  if (!more && edge.kind !== 'failed') return null;
  return (
    <p className="text-xs text-fg-muted">
      {edge.kind === 'loading' && 'Reading'}
      {edge.kind === 'idle' && (
        <button type="button" className="hover:text-fg" onClick={onLoad}>
          {label}
        </button>
      )}
      {edge.kind === 'failed' && (
        <>
          {archiveErrorSentence(edge.error)}{' '}
          <button type="button" className="text-fg underline" onClick={onLoad}>
            Retry
          </button>
        </>
      )}
    </p>
  );
}

function Header({
  header,
  profileId,
  uuid,
}: {
  header: HistoryArchiveHeader;
  profileId: string;
  uuid: string;
}) {
  const details = [
    header.created ? `Started ${formatDate(header.created)}` : null,
    header.updated ? `updated ${formatDate(header.updated)}` : null,
    `${header.messages.toLocaleString('en-GB')} ${header.messages === 1 ? 'message' : 'messages'}`,
    header.artifacts > 0
      ? `${header.artifacts.toLocaleString('en-GB')} ${header.artifacts === 1 ? 'artifact' : 'artifacts'}`
      : null,
    header.account,
  ].filter((part): part is string => part !== null);
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-lg font-semibold text-fg [overflow-wrap:anywhere]">
        {header.title || 'Untitled chat'}
      </h1>
      {header.title_cut && (
        <p data-archive-title-cut="" className="text-2xs text-fg-muted">
          The title is cut at 1,000 characters.
        </p>
      )}
      <div className="flex flex-wrap items-baseline gap-x-3 text-xs text-fg-muted">
        <p>{details.join(' · ')}</p>
        <ContinueAction header={header} profileId={profileId} uuid={uuid} />
      </div>
    </div>
  );
}

function Message({
  message,
  fetch,
  rest,
  onRest,
  onReload,
}: {
  message: HistoryArchiveMessage;
  fetch: RangeFetch;
  rest: Edge;
  onRest: () => void;
  onReload: () => void;
}) {
  const sender =
    message.sender === 'human' ? 'You' : message.sender === 'assistant' ? 'Claude' : message.sender;
  return (
    <li data-archive-message={message.number} className="flex min-w-0 flex-col gap-1.5">
      <p className="text-2xs text-fg-muted">
        <span className="text-fg-secondary">{sender ?? 'Unknown sender'}</span>
        {message.time ? ` · ${formatDate(message.time)}` : ''}
        {` · ${message.number.toLocaleString('en-GB')}`}
      </p>
      {message.parts.map((part, index) => (
        <ArchivedPart
          key={`${index}:${part.offset}`}
          part={part}
          fetch={fetch}
          onReload={onReload}
        />
      ))}
      {message.rest && (
        <p className="text-2xs text-fg-muted">
          {rest.kind === 'loading' ? (
            'Reading'
          ) : rest.kind === 'failed' ? (
            <>
              {archiveErrorSentence(rest.error)}{' '}
              <button type="button" className="text-fg underline" onClick={onRest}>
                Retry
              </button>
            </>
          ) : (
            <button
              type="button"
              data-archive-message-rest=""
              className="text-fg-secondary underline-offset-2 hover:text-fg hover:underline"
              onClick={onRest}
            >
              Show more of this message
            </button>
          )}
        </p>
      )}
    </li>
  );
}
