import type { ChatItem } from './state/turns';
import { ActivityGroup } from './ActivityGroup';
import { ChatDisclosure, CutLine, DetailText } from './ChatDisclosure';
import { UnknownEntry } from './UnknownEntry';
import { commandDetails, errorDetails, noticeDetails } from './item-details';
import { secondaryLine } from './presentation';

/**
 * Everything in a turn that is not prose (chat-mode C13, roadmap 3.7): tool
 * activity, commands, errors, notices and records the chat cannot show, each
 * a closed disclosure when it has more to show, otherwise one line of muted
 * text. An interruption stays a plain line in Claude's turn. Nothing is
 * dropped: every item the turns hold renders here or as prose.
 */
export function SecondaryItem({
  item,
  onShowTerminal,
}: {
  item: Exclude<ChatItem, { kind: 'message' }>;
  onShowTerminal?: () => void;
}) {
  switch (item.kind) {
    case 'activity':
      return <ActivityGroup item={item} />;
    case 'unknown':
    case 'oversized':
      return <UnknownEntry item={item} onShowTerminal={onShowTerminal} />;
    case 'command': {
      const details = commandDetails(item);
      if (!details) break;
      const line = secondaryLine(item);
      return (
        <ChatDisclosure
          data-chat-item={item.id}
          data-chat-item-kind="command"
          summary={line}
          title={line}
        >
          {details.args ? <DetailText label="Arguments" text={details.args} /> : null}
          {details.output ? <DetailText label="Output" text={details.output} /> : null}
          {details.outputCut ? <CutLine /> : null}
        </ChatDisclosure>
      );
    }
    case 'error': {
      const line = secondaryLine(item);
      const lines = errorDetails(item.entry, line);
      if (lines.length === 0) break;
      return (
        <ChatDisclosure
          data-chat-item={item.id}
          data-chat-item-kind="error"
          summary={line}
          title={line}
        >
          <DetailText text={lines.join('\n')} />
        </ChatDisclosure>
      );
    }
    case 'notice': {
      const text = noticeDetails(item.entry);
      if (text === null) break;
      const line = secondaryLine(item);
      return (
        <ChatDisclosure
          data-chat-item={item.id}
          data-chat-item-kind="notice"
          summary={line}
          title={line}
        >
          <DetailText text={text} />
        </ChatDisclosure>
      );
    }
  }
  return <SecondaryLine item={item} />;
}

/** One line of muted text for an item with nothing more to show. */
export function SecondaryLine({ item }: { item: ChatItem }) {
  const line = secondaryLine(item);
  return (
    <p
      data-chat-item={item.id}
      data-chat-item-kind={item.kind}
      className="chat-secondary max-w-full truncate text-xs"
      title={line}
    >
      {line}
    </p>
  );
}
