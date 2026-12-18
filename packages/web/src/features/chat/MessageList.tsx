import { useContext, useState } from 'react';
import type { ChatItem, ChatTurn } from './state/turns';
import { ChatOpenStateContext } from './ChatDisclosure';
import { ChatOpenState } from './open-state';
import { LazyAssistantText } from './lazy-assistant-text';
import { isMarkerTurn } from './marker-view';
import { MarkerTurn } from './Markers';
import { CHAT_PANE_TEXT, messageSegments, type MessageSegment } from './presentation';
import { SecondaryItem } from './SecondaryItem';
import { Thinking } from './Thinking';
import { ChatTerminalContext } from './terminal-context';

/**
 * The conversation as turns (chat-mode C9, roadmap 3.7). The owner's messages
 * are soft right-aligned blocks, Claude's prose has no bubble or border, and
 * everything that is not prose is a closed disclosure or one line of
 * secondary text (C13). Switches, account moves, resumes and compactions show
 * as markers (C12). Every item the turns hold is shown, so nothing in the
 * transcript disappears without a trace. `onShowTerminal`, where the pane can
 * switch to its terminal, backs the Show in terminal action of records the
 * chat cannot show.
 */
export function MessageList({
  turns,
  onShowTerminal,
}: {
  turns: readonly ChatTurn[];
  onShowTerminal?: () => void;
}) {
  // Lines the owner opened, kept for lines React mounts again (C13 review).
  const [openState] = useState(() => new ChatOpenState());
  return (
    <ChatOpenStateContext.Provider value={openState}>
      <TurnList turns={turns} onShowTerminal={onShowTerminal} />
    </ChatOpenStateContext.Provider>
  );
}

/**
 * The turns themselves, without a store of their own: a subagent's
 * conversation (C18) renders through this inside its call, so its lines keep
 * their open state in the same store as the session's.
 */
export function TurnList({
  turns,
  onShowTerminal,
}: {
  turns: readonly ChatTurn[];
  onShowTerminal?: () => void;
}) {
  return (
    <>
      {turns.map((turn) =>
        isMarkerTurn(turn) ? (
          <MarkerTurn key={turn.id} turn={turn} />
        ) : turn.role === 'divider' ? (
          <div
            key={turn.id}
            data-chat-turn={turn.id}
            data-chat-turn-role="divider"
            className="chat-turn flex flex-col items-center gap-1 py-2 text-center text-xs"
          >
            {turn.items.map((item) => (
              <Item key={item.id} item={item} onShowTerminal={onShowTerminal} />
            ))}
          </div>
        ) : (
          <article
            key={turn.id}
            aria-label={turn.role === 'user' ? 'You' : 'Claude'}
            data-chat-turn={turn.id}
            data-chat-turn-role={turn.role}
            className={
              turn.role === 'user'
                ? 'chat-turn flex flex-col items-end gap-2'
                : 'chat-turn flex flex-col items-stretch gap-3'
            }
          >
            {turn.items.map((item) => (
              <Item key={item.id} item={item} onShowTerminal={onShowTerminal} />
            ))}
          </article>
        ),
      )}
    </>
  );
}

function Item({ item, onShowTerminal }: { item: ChatItem; onShowTerminal?: () => void }) {
  if (item.kind !== 'message') return <SecondaryItem item={item} onShowTerminal={onShowTerminal} />;
  const segments = messageSegments(item.parts);
  if (item.role === 'user')
    return (
      <div
        data-chat-item={item.id}
        data-chat-item-kind="user"
        className="chat-user-text max-w-[85%] rounded-2xl bg-elevated px-4 py-2 text-fg"
      >
        {segments.map((segment, index) =>
          segment.kind === 'text' ? (
            <span key={index}>
              {index > 0 ? '\n\n' : null}
              {segment.text}
              {segment.cut ? <CutNote /> : null}
            </span>
          ) : (
            <Segment key={index} segment={segment} thinkingMs={null} />
          ),
        )}
      </div>
    );
  return (
    <div data-chat-item={item.id} data-chat-item-kind="assistant" className="flex flex-col gap-2">
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          <div key={index}>
            <LazyAssistantText source={segment.text} />
            {segment.cut ? <CutNote /> : null}
          </div>
        ) : (
          <Segment key={index} segment={segment} thinkingMs={item.thinking_ms} />
        ),
      )}
    </div>
  );
}

function Segment({
  segment,
  thinkingMs,
}: {
  segment: Exclude<MessageSegment, { kind: 'text' }>;
  thinkingMs: number | null;
}) {
  if (segment.kind === 'thinking')
    return <Thinking text={segment.text} cut={segment.cut} thinkingMs={thinkingMs} />;
  return (
    <p data-chat-segment="image" className="chat-secondary block text-xs">
      {segment.media_type ? `Image (${segment.media_type})` : 'Image'}
    </p>
  );
}

function CutNote() {
  const terminal = useContext(ChatTerminalContext);
  return (
    <span className="chat-secondary mt-1 block text-xs">
      {terminal ? CHAT_PANE_TEXT.cut : CHAT_PANE_TEXT.cutHere}
    </span>
  );
}
