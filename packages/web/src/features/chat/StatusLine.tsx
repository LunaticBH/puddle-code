import { cn } from '../../lib/utils';
import { activityLineText, CHAT_ACTIVITY_TEXT, type ChatActivityLine } from './activity';

/** The dot beside the line: the session status colours, never animated. */
const DOT: Record<ChatActivityLine['kind'], string> = {
  starting: 'bg-running',
  tool: 'bg-running',
  thinking: 'bg-running',
  working: 'bg-running',
  stopped: 'bg-idle',
};

/**
 * What Claude is doing, as one line of quiet text above the composer
 * (chat-mode C17, roadmap 3.9): Starting, Running <tool> with its elapsed
 * time, Thinking, or Not running. The line and its dot are static: nothing
 * animates while Claude works or idles (HUMANS.md), so reduced motion
 * changes nothing here. The elapsed time is text that counts once a second.
 */
export function StatusLine({
  line,
  approximate,
  now,
}: {
  line: ChatActivityLine;
  approximate: boolean;
  now: number;
}) {
  return (
    <p
      data-chat-status-line={line.kind}
      className="flex min-w-0 items-center gap-2 text-xs text-fg-muted"
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[line.kind])} />
      <span className="min-w-0 truncate">{activityLineText(line, now)}</span>
      {approximate ? (
        <span data-chat-status-approximate title={CHAT_ACTIVITY_TEXT.approximateTitle}>
          ({CHAT_ACTIVITY_TEXT.approximate})
        </span>
      ) : null}
    </p>
  );
}
