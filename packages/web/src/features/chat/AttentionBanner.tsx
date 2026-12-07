import { SquareTerminal } from 'lucide-react';
import { cn } from '../../lib/utils';
import { textAction } from '../../components/ui/recipes';
import { attentionText, type ChatAttention } from './activity';

/**
 * Something in the terminal needs the owner (chat-mode C17, roadmap 3.9): a
 * launch that has not settled, a screen the guard cannot place, a probable
 * permission dialog or a known prompt. A small island above the composer,
 * with Show terminal where the pane offers it. Send stays blocked meanwhile.
 */
export function AttentionBanner({
  attention,
  onShowTerminal,
}: {
  attention: ChatAttention;
  onShowTerminal?: () => void;
}) {
  return (
    <div
      data-chat-attention={attention}
      className="island-outline flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-elevated/85 px-3 py-2 text-xs text-fg"
    >
      <SquareTerminal aria-hidden="true" className="size-3.5 shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1">{attentionText(attention)}</span>
      {/* Name the action only where the pane really offers it. */}
      {onShowTerminal ? (
        <button
          type="button"
          data-chat-attention-action
          className={cn(textAction, 'pointer-coarse:min-h-8')}
          onClick={onShowTerminal}
        >
          Show terminal
        </button>
      ) : null}
    </div>
  );
}
