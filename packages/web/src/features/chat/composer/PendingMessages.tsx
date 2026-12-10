import { cn } from '../../../lib/utils';
import { textAction } from '../../../components/ui/recipes';
import { pendingState, type PendingState } from './pending';
import type { ChatComposerState } from './use-chat-composer';

export const PENDING_TEXT: Record<PendingState, string> = {
  sending: 'Sending',
  queued: 'Queued',
  overdue: 'Not seen in the conversation yet. Check the terminal.',
  moved: 'Not delivered before the move. Send again?',
};

/**
 * Messages sent from the chat that the transcript does not hold yet
 * (chat-mode C16b, roadmap 3.8): the owner's own bubble, quieter until
 * Claude has it. One not seen in time offers "Put back in the composer",
 * which returns its text to the field. Nothing here sends.
 */
export function PendingMessages({ composer }: { composer: ChatComposerState }) {
  const { pending, now } = composer.pending;
  if (pending.length === 0) return null;
  return (
    <div data-chat-pending className="flex flex-col items-end gap-2">
      {pending.map((message) => {
        const state = pendingState(message, now);
        return (
          <div
            key={message.id}
            data-chat-pending-item={message.id}
            data-chat-pending-state={state}
            className="flex max-w-[85%] flex-col items-end gap-1"
          >
            <div className="chat-user-text rounded-2xl bg-elevated/60 px-4 py-2 text-fg-secondary">
              {message.text}
            </div>
            <p className="flex flex-wrap items-center justify-end gap-x-3 text-xs text-fg-muted">
              <span>{PENDING_TEXT[state]}</span>
              {state === 'overdue' || state === 'moved' ? (
                <button
                  type="button"
                  data-chat-put-back
                  className={cn(textAction, 'pointer-coarse:min-h-8')}
                  onClick={() => composer.putBack(message.id)}
                >
                  Put back in the composer
                </button>
              ) : null}
            </p>
          </div>
        );
      })}
    </div>
  );
}
