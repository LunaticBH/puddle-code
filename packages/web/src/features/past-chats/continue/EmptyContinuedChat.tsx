import type { Session } from '@puddle/shared';
import type { ChatStoreSnapshot } from '../../chat/state/chat-store';
import { usePastChatsOffered } from '../archive/use-availability';
import { emptyChatVariant } from './empty-chat';
import { EmptyContinuedChatLine } from './EmptyContinuedChatLine';
import { useProjectContinued } from './queries';

/**
 * The chat pane's line in an empty settled chat of a continued project
 * (memory and history M17b, contract C12, W1 and W5). Derived from the
 * session row, the chat store's snapshot and one continued read, which is
 * asked only once every other condition holds. It holds no state of its own,
 * so every window shows the same line, also after a reload. A failed or
 * refused read shows nothing.
 */
export function EmptyContinuedChat({
  session,
  snapshot,
  readOnly,
}: {
  session: Session;
  snapshot: ChatStoreSnapshot;
  readOnly: boolean;
}) {
  const offered = usePastChatsOffered();
  const variant = emptyChatVariant(session, snapshot, readOnly);
  const read = useProjectContinued(session.project_id, offered.continue && variant !== null);
  if (variant === null || !offered.continue || !read.isSuccess) return null;
  if (read.data.continued === null) return null;
  return <EmptyContinuedChatLine variant={variant} />;
}
