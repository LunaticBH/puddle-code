import { EMPTY_CONTINUED_LINES, type EmptyContinuedVariant } from './empty-chat';

/**
 * The line in an empty continued chat, or on an empty continued project's
 * home (memory and history M17b). Plain muted text, as the empty notice above
 * it is: no surface, no icon, no motion and no control. A polite status, so
 * it is announced once when it appears and never takes the focus.
 */
export function EmptyContinuedChatLine({ variant }: { variant: EmptyContinuedVariant }) {
  return (
    <p
      role="status"
      data-continued-chat-line={variant}
      className={
        variant === 'home'
          ? 'text-sm text-fg-muted'
          : 'self-center max-w-sm text-center text-sm text-fg-muted'
      }
    >
      {EMPTY_CONTINUED_LINES[variant]}
    </p>
  );
}
