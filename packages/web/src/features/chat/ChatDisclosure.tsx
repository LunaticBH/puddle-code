import { useState, type ReactNode } from 'react';
import { Disclosure } from '../../components/ui/disclosure';
import { cn } from '../../lib/utils';
import { TOOL_TEXT } from './tool-summary';

/**
 * One of the chat's secondary items with its details behind the shared
 * `Disclosure` (chat-mode C13, roadmap 3.7): closed by default, opened with a
 * click, Enter or Space on its line. The line is muted text that brightens on
 * hover, with no border or fill (HUMANS.md). The details render only while it
 * is open, so a long conversation holds no hidden tool output in its DOM and
 * Markdown inside loads only when asked for.
 */
export function ChatDisclosure({
  summary,
  title,
  className,
  summaryClassName,
  children,
  ...data
}: {
  summary: ReactNode;
  /** The tooltip of the line, for text it shortens. */
  title?: string;
  className?: string;
  summaryClassName?: string;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      {...data}
      data-chat-disclosure=""
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className={cn('min-w-0 max-w-full text-xs', className)}
      // As wide as its line, so the focus ring hugs the text.
      summaryClassName={cn(
        'w-fit max-w-full rounded-sm text-fg-muted hover:text-fg-secondary',
        summaryClassName,
      )}
      summary={
        <span className="min-w-0 truncate" title={title}>
          {summary}
        </span>
      }
    >
      {open ? (
        <div className="mt-1.5 flex min-w-0 flex-col gap-2 pl-[1.125rem]">{children}</div>
      ) : null}
    </Disclosure>
  );
}

/** Says the details above are only the part the daemon kept. */
export function CutLine() {
  return (
    <p data-chat-cut="" className="text-fg-muted">
      {TOOL_TEXT.cut}
    </p>
  );
}

/** Text the daemon kept from a tool, a command or an error, as a quiet monospace block. */
export function DetailText({ label, text }: { label?: string; text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {label ? <span className="text-fg-muted">{label}</span> : null}
      <pre className="chat-detail-text">{text}</pre>
    </div>
  );
}
