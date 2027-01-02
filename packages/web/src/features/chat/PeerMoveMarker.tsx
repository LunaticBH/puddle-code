import { createContext, useContext, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight } from 'lucide-react';
import type { Account, TranscriptEvent } from '@puddle/shared';
import { ChatDisclosure } from './ChatDisclosure';
import { markerTitle, type MarkerView } from './marker-view';
import { cancelPeerMove, moveNoteQuery } from '../peers/peer-api';
import {
  MOVE_NOTE_COPY,
  moveCancelOutcome,
  moveMarkerLine,
  moveMarkerText,
  type MoveSwitchPairs,
} from '../peers/peer-view';
import { toastError } from '../../lib/transport/errors';
import { useCurrentProfileId } from '../profile/profile-store';

type MoveEvent = Extract<TranscriptEvent, { marker: 'peer_move' }>;

/**
 * What a move marker needs from its chat (peer agents X22), given by
 * `ChatPane`. `latest` maps each move to the id of its newest marker, so a
 * scheduled marker that a later one follows reads as settled. `cancel` and
 * `note` are true only on a local or SSH frontend whose host has the route.
 */
export interface PeerMarkerScope {
  sessionId: string;
  accountId: number | null;
  /** From `moveSourceFloor`: a marker at or before it names no source. */
  sourceFloor: number;
  /** From `moveSwitchPairs`: the source a done continue names from its own switch. */
  pairs: MoveSwitchPairs;
  latest: ReadonlyMap<string, number>;
  cancel: boolean;
  note: boolean;
  pullNewer: () => void;
}

export const PeerMarkerContext = createContext<PeerMarkerScope | null>(null);

/** The newest marker id of each move in the transcript's events. */
export function latestMoveMarkers(events: readonly TranscriptEvent[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const event of events)
    if (event.marker === 'peer_move' && event.id > (latest.get(event.move_id) ?? -1))
      latest.set(event.move_id, event.id);
  return latest;
}

/**
 * A move marker (fork 117): both account labels, whether a continue stops this
 * chat, and the move's state. A move that has stopped nothing yet has Cancel,
 * and its note opens below it, read only then (fork 118). The account the chat
 * moves from is not in the marker: it is the chat's own account while that has
 * not changed since the marker, read from the accounts list the window already
 * holds, never asked for here. A done continue takes both labels from its own
 * account switch, which the chat then does not draw (X54).
 */
export function PeerMoveMarker({
  itemId,
  event,
  view,
}: {
  itemId: string;
  event: MoveEvent;
  view: MarkerView;
}) {
  const scope = useContext(PeerMarkerContext);
  const qc = useQueryClient();
  const profileId = useCurrentProfileId();
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  // The chat's account is the source only while it has not changed since this
  // marker: a done continue or an account switch after it changed it. A done
  // continue names the accounts of its own switch, which is not drawn (X54).
  const accounts =
    profileId === null ? undefined : qc.getQueryData<Account[]>(['accounts', profileId]);
  const label =
    scope?.accountId != null
      ? (accounts?.find((a) => a.id === scope.accountId)?.label ?? null)
      : null;
  const {
    text,
    cancel: cancelable,
    note,
  } = scope === null
    ? { text: moveMarkerText(event, { source: null, current: true }), cancel: false, note: false }
    : moveMarkerLine(event, {
        latest: scope.latest,
        floor: scope.sourceFloor,
        label,
        pairs: scope.pairs,
        cancel: scope.cancel,
        note: scope.note,
      });

  const cancel = () => {
    if (scope === null || pending) return;
    setPending(true);
    setAnswer(null);
    cancelPeerMove(scope.sessionId, event.move_id)
      .then((reply) => {
        setAnswer(moveCancelOutcome(reply));
        scope.pullNewer();
      })
      .catch(toastError)
      .finally(() => setPending(false));
  };

  const line = (
    <span
      data-chat-marker="account"
      data-peer-move={event.status}
      title={markerTitle(view) ?? undefined}
    >
      <ArrowLeftRight aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
      {text}
    </span>
  );
  const actions =
    cancelable || answer !== null ? (
      <span className="flex items-center justify-center gap-2">
        {cancelable ? (
          <button
            type="button"
            data-peer-move-cancel=""
            disabled={pending}
            onClick={cancel}
            className="rounded-sm px-1 text-fg-secondary transition-colors hover:bg-elevated hover:text-fg disabled:opacity-50"
          >
            {MOVE_NOTE_COPY.cancel}
          </button>
        ) : null}
        {answer !== null ? (
          <span data-peer-move-answer="" className="text-fg-muted">
            {answer}
          </span>
        ) : null}
      </span>
    ) : null;

  return (
    <div
      data-chat-item={itemId}
      data-chat-item-kind="event"
      className="chat-secondary flex max-w-full flex-col items-center gap-1 text-balance [overflow-wrap:anywhere]"
    >
      {line}
      {actions}
      {scope !== null && note ? (
        <ChatDisclosure
          data-peer-move-note=""
          className="chat-quiet w-full"
          summaryClassName="mx-auto"
          summary={MOVE_NOTE_COPY.summary}
        >
          <MoveNote sessionId={scope.sessionId} moveId={event.move_id} />
        </ChatDisclosure>
      ) : null}
    </div>
  );
}

/** The note, mounted only while its disclosure is open, so it is read only then. */
function MoveNote({ sessionId, moveId }: { sessionId: string; moveId: string }) {
  const note = useQuery(moveNoteQuery(sessionId, moveId, true));
  const text = note.isError
    ? MOVE_NOTE_COPY.failed
    : note.data === undefined
      ? null
      : note.data.note === ''
        ? MOVE_NOTE_COPY.empty
        : note.data.note;
  return (
    <p
      data-peer-move-note-text=""
      className="mx-auto w-full max-w-[40rem] whitespace-pre-wrap text-left text-sm text-fg-secondary"
    >
      {text}
    </p>
  );
}

const GLYPH = 'mr-1.5 inline-block size-3.5 align-[-0.15em]';
