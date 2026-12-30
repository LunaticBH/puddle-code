import { useContext } from 'react';
import { cn } from '../../lib/utils';
import type { ChatItem } from './state/turns';
import { ActivityGroup } from './ActivityGroup';
import { ChatDisclosure, CutLine, DetailText } from './ChatDisclosure';
import { UnknownEntry } from './UnknownEntry';
import { commandDetails, errorDetails, noticeDetails } from './item-details';
import { secondaryLine } from './presentation';
import { ChatTerminalContext } from './terminal-context';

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
  const terminal = useContext(ChatTerminalContext);
  switch (item.kind) {
    case 'activity':
      return <ActivityGroup item={item} />;
    case 'unknown':
    case 'oversized':
      return <UnknownEntry item={item} onShowTerminal={onShowTerminal} />;
    case 'command': {
      const details = commandDetails(item);
      if (!details) break;
      const line = secondaryLine(item, terminal);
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
      const line = secondaryLine(item, terminal);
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
      return (
        <ChatDisclosure
          data-chat-item={item.id}
          data-chat-item-kind="notice"
          summary={secondaryLine(item, terminal)}
          wrap
        >
          <DetailText text={text} />
        </ChatDisclosure>
      );
    }
  }
  return <SecondaryLine item={item} />;
}

/**
 * One line of muted text for an item with nothing more to show, cut with its
 * whole text in the tooltip. A notice's line wraps instead: its end can say
 * how a task ended, and touch cannot reach a tooltip (K17 review). A recap
 * wraps too, so its whole text reads in place (R4).
 */
export function SecondaryLine({ item }: { item: ChatItem }) {
  const terminal = useContext(ChatTerminalContext);
  const line = secondaryLine(item, terminal);
  const wraps = item.kind === 'notice' || item.kind === 'recap';
  return (
    <p
      data-chat-item={item.id}
      data-chat-item-kind={item.kind}
      className={cn(
        'chat-secondary max-w-full text-xs',
        wraps ? '[overflow-wrap:anywhere]' : 'truncate',
      )}
      title={wraps ? undefined : line}
    >
      {line}
    </p>
  );
}
