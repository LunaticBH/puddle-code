import { useContext } from 'react';
import type { ChatItem } from './state/turns';
import { ChatDisclosure } from './ChatDisclosure';
import { unknownDetails } from './item-details';
import { secondaryLine } from './presentation';
import { ChatTerminalContext } from './terminal-context';

/**
 * Records the chat cannot show (chat-mode C13, roadmap 3.7): unknown records
 * of one type within a turn as one closed line with a count, and a line too
 * large to read. Opened, it names the type and size, never the content, and
 * offers Show in terminal where the pane can switch to the terminal.
 */
export function UnknownEntry({
  item,
  onShowTerminal,
}: {
  item: Extract<ChatItem, { kind: 'unknown' | 'oversized' }>;
  onShowTerminal?: () => void;
}) {
  const line = secondaryLine(item, useContext(ChatTerminalContext));
  return (
    <ChatDisclosure
      data-chat-item={item.id}
      data-chat-item-kind={item.kind}
      summary={line}
      title={line}
    >
      <p className="text-fg-muted">{unknownDetails(item)}</p>
      {onShowTerminal ? (
        <button
          type="button"
          data-chat-show-terminal=""
          onClick={onShowTerminal}
          className="cursor-pointer self-start rounded-md px-1.5 py-0.5 text-fg-secondary transition-colors hover:bg-elevated hover:text-fg"
        >
          Show in terminal
        </button>
      ) : null}
    </ChatDisclosure>
  );
}
