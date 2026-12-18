import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Disclosure } from '../../components/ui/disclosure';
import { cn } from '../../lib/utils';
import type { ChatOpenState } from './open-state';
import { TOOL_TEXT } from './tool-summary';
import { ChatTerminalContext } from './terminal-context';

/** The message list's open state, for lines that React may mount again (`open-state.ts`). */
export const ChatOpenStateContext = createContext<ChatOpenState | null>(null);

/**
 * One of the chat's secondary items with its details behind the shared
 * `Disclosure` (chat-mode C13, roadmap 3.7): closed by default, opened with a
 * click, Enter or Space on its line. The line is muted text that brightens on
 * hover, with no border or fill (HUMANS.md). The details render only while it
 * is open, so a long conversation holds no hidden tool output in its DOM and
 * Markdown inside loads only when asked for.
 *
 * A line with an `openKey` keeps its open state and focus in the message
 * list's store, so it comes back as the owner left it when React mounts it
 * again, as when a second call joins a lone one. `openMembers` opens a group
 * never toggled when one of its lines is open.
 */
export function ChatDisclosure({
  summary,
  title,
  className,
  summaryClassName,
  openKey,
  openMembers,
  wrap = false,
  children,
  ...data
}: {
  summary: ReactNode;
  /** The tooltip of the line, for text it shortens. */
  title?: string;
  /**
   * Wraps the line instead of cutting it, for a line whose end matters, such
   * as a notice that ends with how its task ended (K17 review).
   */
  wrap?: boolean;
  className?: string;
  summaryClassName?: string;
  openKey?: string;
  openMembers?: readonly string[];
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const store = useContext(ChatOpenStateContext);
  const [open, setOpen] = useState(() =>
    openKey !== undefined && store ? store.isOpen(openKey, openMembers) : false,
  );
  const ref = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (openKey === undefined || !store) return;
    const node = ref.current;
    if (store.takeFocus(openKey))
      node?.querySelector<HTMLElement>(':scope > summary')?.focus({ preventScroll: true });
    // Runs before React removes the node, so the focus is still inside it.
    return () => {
      if (node?.contains(document.activeElement)) store.leaveFocused(openKey);
    };
  }, [openKey, store]);
  return (
    <Disclosure
      {...data}
      ref={ref}
      open={open}
      data-chat-disclosure=""
      onToggle={(event) => {
        const next = event.currentTarget.open;
        setOpen(next);
        if (openKey !== undefined) store?.set(openKey, next);
      }}
      className={cn('min-w-0 max-w-full text-xs', className)}
      // As wide as its line, so the focus ring hugs the text.
      summaryClassName={cn(
        'w-fit max-w-full rounded-sm text-fg-muted hover:text-fg-secondary',
        // A wrapped line keeps the chevron beside its first line.
        wrap && 'items-start [&>svg]:mt-px',
        summaryClassName,
      )}
      summary={
        <span
          className={cn('min-w-0', wrap ? '[overflow-wrap:anywhere]' : 'truncate')}
          title={title}
        >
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
  const terminal = useContext(ChatTerminalContext);
  return (
    <p data-chat-cut="" className="text-fg-muted">
      {terminal ? TOOL_TEXT.cut : TOOL_TEXT.cutHere}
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
