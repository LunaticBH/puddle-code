import { useMemo, type RefObject } from 'react';
import { toast } from 'sonner';
import { textAction } from '../../../components/ui/recipes';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/ui/tooltip';
import type { ChatReaderHandle } from '../../chat/ChatReader';
import type { ChatTurn } from '../../chat/state/turns';
import { canCopy, linkToCopy, type CopyIds } from './copy';
import { PAST_CHAT_LINK_LINES as L } from './messages';

/** Copies `link`. Every failure, a missing clipboard included, is one toast. */
async function copy(link: string) {
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    toast.error(L.copyFailed);
    return;
  }
  toast(L.copied);
}

/**
 * Copy link in the conversation view's header (memory and history M10c): the
 * link to the message nearest the reading place, read from the reader only on
 * click. It is offered only for messages the history index can find, so a
 * copied link never resolves as moved by design. With none in the window it
 * stays focusable and says why in its tooltip.
 */
export function CopyLink({
  turns,
  reader,
  ids,
}: {
  turns: readonly ChatTurn[];
  reader: RefObject<ChatReaderHandle | null>;
  /** Passed whole: `ref` is not a prop name a component can take. */
  ids: CopyIds;
}) {
  const { profile, agent, ref } = ids;
  const enabled = useMemo(
    () => canCopy(turns, { profile, agent, ref }),
    [turns, profile, agent, ref],
  );
  if (!enabled)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-conversation-copy-link=""
            aria-disabled="true"
            className="cursor-not-allowed rounded-[var(--ui-menu-radius)] px-1 py-0.5 text-xs text-fg-muted"
          >
            {L.copyLink}
          </button>
        </TooltipTrigger>
        <TooltipContent>{L.nothingToCopy}</TooltipContent>
      </Tooltip>
    );
  return (
    <button
      type="button"
      data-conversation-copy-link=""
      className={textAction}
      onClick={() => {
        const link = linkToCopy({
          turns,
          readingItem: reader.current?.readingItem() ?? null,
          profile,
          agent,
          ref,
        });
        if (link !== null) void copy(link);
      }}
    >
      {L.copyLink}
    </button>
  );
}
