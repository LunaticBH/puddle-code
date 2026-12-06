import type { Session } from '@puddle/shared';

/**
 * The chat view of an agent session tab (chat-mode, SPEC §8). The real
 * terminal keeps running behind it, warm in the keep-alive parking area, and
 * the tab's Chat and Terminal toggle switches between the two.
 *
 * This is the shell only: the conversation itself arrives with the chat
 * store (C8) and its rendering (C9). It sits in the pane's own island on the
 * default background, a centred column with no box of its own (HUMANS.md).
 */
export function ChatPane({ session, readOnly }: { session: Session; readOnly: boolean }) {
  return (
    <div
      // Focus target when the toggle switches here; not in the tab order.
      tabIndex={-1}
      data-chat-pane={session.id}
      data-chat-read-only={readOnly || undefined}
      // Human input here counts as watching this session (notification focus).
      data-notification-session={session.id}
      className="absolute inset-0 overflow-y-auto outline-none"
    >
      <div className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col px-6">
        <div
          role="log"
          aria-live="off"
          aria-label="Conversation"
          className="flex flex-1 items-center justify-center py-10"
        >
          <p className="max-w-sm text-center text-sm text-fg-muted">
            The conversation is not shown here yet. The terminal holds all of it.
          </p>
        </div>
      </div>
    </div>
  );
}
