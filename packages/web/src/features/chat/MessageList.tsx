import type { ChatItem, ChatTurn } from './state/turns';
import { LazyAssistantText } from './lazy-assistant-text';
import { isMarkerTurn } from './marker-view';
import { MarkerTurn } from './Markers';
import {
  CHAT_PANE_TEXT,
  messageSegments,
  secondaryLine,
  type MessageSegment,
} from './presentation';

/**
 * The conversation as turns (chat-mode C9, roadmap 3.7). The owner's messages
 * are soft right-aligned blocks, Claude's prose has no bubble or border, and
 * everything that is not prose is one line of secondary text until C13 gives
 * it a disclosure. Switches, account moves, resumes and compactions show as
 * markers (C12). Every item the turns hold is shown, so nothing in the
 * transcript disappears without a trace.
 */
export function MessageList({ turns }: { turns: readonly ChatTurn[] }) {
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
            className="flex flex-col items-center gap-1 py-2 text-center text-xs"
          >
            {turn.items.map((item) => (
              <Secondary key={item.id} item={item} />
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
                ? 'flex flex-col items-end gap-2'
                : 'flex flex-col items-stretch gap-3'
            }
          >
            {turn.items.map((item) => (
              <Item key={item.id} item={item} />
            ))}
          </article>
        ),
      )}
    </>
  );
}

function Item({ item }: { item: ChatItem }) {
  if (item.kind !== 'message') return <Secondary item={item} />;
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
            <SegmentLine key={index} segment={segment} thinkingMs={null} />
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
          <SegmentLine key={index} segment={segment} thinkingMs={item.thinking_ms} />
        ),
      )}
    </div>
  );
}

function SegmentLine({
  segment,
  thinkingMs,
}: {
  segment: Exclude<MessageSegment, { kind: 'text' }>;
  thinkingMs: number | null;
}) {
  const text =
    segment.kind === 'image'
      ? segment.media_type
        ? `Image (${segment.media_type})`
        : 'Image'
      : thinkingMs !== null && thinkingMs > 0
        ? `Thought for ${(thinkingMs / 1000).toFixed(1)} s`
        : 'Thinking';
  return (
    <p data-chat-segment={segment.kind} className="chat-secondary block text-xs">
      {text}
    </p>
  );
}

function Secondary({ item }: { item: ChatItem }) {
  return (
    <p
      data-chat-item={item.id}
      data-chat-item-kind={item.kind}
      className="chat-secondary max-w-full truncate text-xs"
      title={secondaryLine(item)}
    >
      {secondaryLine(item)}
    </p>
  );
}

function CutNote() {
  return <span className="chat-secondary mt-1 block text-xs">{CHAT_PANE_TEXT.cut}</span>;
}
