import { useContext } from 'react';
import { ChatDisclosure } from './ChatDisclosure';
import { LazyAssistantText } from './lazy-assistant-text';
import { CHAT_PANE_TEXT } from './presentation';
import { ChatTerminalContext } from './terminal-context';

/** What the closed thinking line says: how long Claude thought, when the transcript says. */
export function thinkingLine(thinkingMs: number | null): string {
  return thinkingMs !== null && thinkingMs > 0
    ? `Thought for ${(thinkingMs / 1000).toFixed(1)} s`
    : 'Thinking';
}

/**
 * A thinking block (chat-mode C13, roadmap 3.1 choice 15): shown and closed,
 * like tool activity. It opens to the thinking text, rendered as Claude's
 * prose through the same lazy boundary, so maths loads KaTeX's stylesheet as
 * the reply does. A block that holds only a signature (no text) is one line
 * that says so. Whether the CLI writes thinking text at all is fact R1.
 */
export function Thinking({
  text,
  cut,
  thinkingMs,
}: {
  text: string | null;
  cut: boolean;
  thinkingMs: number | null;
}) {
  const line = thinkingLine(thinkingMs);
  const terminal = useContext(ChatTerminalContext);
  if (text === null || text.trim() === '')
    return (
      <p data-chat-segment="thinking" className="chat-secondary text-xs">
        {line}. No thinking text was recorded.
      </p>
    );
  return (
    <ChatDisclosure data-chat-segment="thinking" summary={line} className="chat-quiet">
      <div className="text-sm">
        <LazyAssistantText source={text} />
      </div>
      {cut ? (
        <p className="text-fg-muted">{terminal ? CHAT_PANE_TEXT.cut : CHAT_PANE_TEXT.cutHere}</p>
      ) : null}
    </ChatDisclosure>
  );
}
